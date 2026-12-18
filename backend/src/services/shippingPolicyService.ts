export type ShippingPolicyStatus =
  | "EXACT_FLAT"
  | "CONDITIONAL_FREE"
  | "ESTIMATED"
  | "UNKNOWN"
  | "UNSUPPORTED";

export type OfferShippingBasis =
  | "EXACT"
  | "ESTIMATED"
  | "UNKNOWN"
  | "UNSUPPORTED"
  | "MINIMUM_NOT_MET";

export interface RetailerShippingPolicy {
  retailerId: string;
  countryCode: string;
  currency: string;
  policyStatus: ShippingPolicyStatus;
  flatRateCents: number | null;
  freeShippingThresholdCents: number | null;
  minimumOrderCents: number | null;
  singlesFlatRateCents?: number | null;
  singlesFreeShippingThresholdCents?: number | null;
  shippingMethod: string | null;
  exceptionsNote: string | null;
  sourceUrl: string | null;
  verifiedAt: string | null;
}

export const SHIPPING_POLICY_MAX_AGE_DAYS = 30;

export interface EvaluateOfferShippingInput {
  itemPriceCents: number | null;
  listingShippingCents: number | null;
  currency: string;
  productCategory?: string | null;
  isGraded?: boolean;
  destinationCountry?: string;
  destinationSubregion?: string | null;
  orderSubtotalCents?: number | null;
  now?: Date;
  policy: RetailerShippingPolicy | null | undefined;
}

export interface EvaluatedOfferShipping {
  shippingBasis: OfferShippingBasis;
  shippingCents: number | null;
  exactDeliveredPriceCents: number | null;
  estimatedDeliveredPriceCents: number | null;
  freeShippingApplied: boolean;
  policyStale: boolean;
  policySourceUrl: string | null;
  policyVerifiedAt: string | null;
}

export function isShippingPolicyStale(
  policy: Pick<RetailerShippingPolicy, "verifiedAt"> | null | undefined,
  now = new Date(),
): boolean {
  if (!policy?.verifiedAt) return true;
  const verifiedMs = Date.parse(policy.verifiedAt);
  if (!Number.isFinite(verifiedMs)) return true;
  return now.getTime() - verifiedMs > SHIPPING_POLICY_MAX_AGE_DAYS * 86_400_000;
}

function safeAdd(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  const sum = a + b;
  return Number.isSafeInteger(sum) ? sum : null;
}

function parseCentsToken(token: string): number | null {
  const num = Number(token);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

function resolveCategoryShippingRates(
  policy: RetailerShippingPolicy,
  productCategory: string | null | undefined,
  isGraded: boolean,
): { flatRateCents: number | null; freeThresholdCents: number | null } {
  const isSingle = productCategory?.trim().toUpperCase() === "SINGLE";
  const note = policy.exceptionsNote ?? "";

  let flatRateCents = policy.flatRateCents;
  let freeThresholdCents = policy.freeShippingThresholdCents;

  if (isSingle) {
    let singleFlat = policy.singlesFlatRateCents ?? null;
    let pweRequired = false;
    if (singleFlat === null && note) {
      const flatMatch = note.match(/\[SINGLES_FLAT_CENTS=(\d+)\]/i)
        ?? note.match(/\bsingles\s*(?:orders\s*)?(?:under\s*\$[\d.]+\s*)?:\s*\$(\d+(?:\.\d{1,2})?)\s*(flat|pwe)/i);
      if (flatMatch) {
        singleFlat = flatMatch[0]!.startsWith("[")
          ? Number(flatMatch[1])
          : parseCentsToken(flatMatch[1]!);
        pweRequired = /pwe/i.test(flatMatch[0]!);
      }
    }
    if (singleFlat !== null && (!isGraded || !pweRequired)) {
      flatRateCents = singleFlat;
    }

    let singleFree = policy.singlesFreeShippingThresholdCents ?? null;
    if (singleFree === null && note) {
      const freeMatch = note.match(/\[SINGLES_FREE_CENTS=(\d+)\]/i)
        ?? note.match(/\bsingles\s*(?:orders\s*)?(?:>=|over)\s*\$(\d+(?:\.\d{1,2})?)\s*:\s*free/i);
      if (freeMatch) {
        singleFree = freeMatch[0]!.startsWith("[")
          ? Number(freeMatch[1])
          : (() => {
              const cents = parseCentsToken(freeMatch[1]!);
              return cents !== null && /\bover\b/i.test(freeMatch[0]!) ? cents + 1 : cents;
            })();
      }
    }
    if (singleFree !== null && (freeThresholdCents === null || singleFree < freeThresholdCents)) {
      freeThresholdCents = singleFree;
    }
  }

  return { flatRateCents, freeThresholdCents };
}

/**
 * Evaluate exact vs policy-estimated shipping without ever treating unknown shipping as zero.
 */
export function evaluateOfferShipping(input: EvaluateOfferShippingInput): EvaluatedOfferShipping {
  const destinationCountry = (input.destinationCountry ?? "US").trim().toUpperCase();
  const policyStale = isShippingPolicyStale(input.policy, input.now);

  // Exact listing-level shipping always takes precedence over retailer-level estimates.
  if (input.listingShippingCents !== null) {
    const exactTotal = safeAdd(input.itemPriceCents, input.listingShippingCents);
    return {
      shippingBasis: "EXACT",
      shippingCents: input.listingShippingCents,
      exactDeliveredPriceCents: exactTotal,
      estimatedDeliveredPriceCents: exactTotal,
      freeShippingApplied: input.listingShippingCents === 0,
      policyStale,
      policySourceUrl: input.policy?.sourceUrl ?? null,
      policyVerifiedAt: input.policy?.verifiedAt ?? null,
    };
  }

  const policy = input.policy;
  if (!policy || policy.policyStatus === "UNKNOWN") {
    return {
      shippingBasis: "UNKNOWN",
      shippingCents: null,
      exactDeliveredPriceCents: null,
      estimatedDeliveredPriceCents: null,
      freeShippingApplied: false,
      policyStale,
      policySourceUrl: policy?.sourceUrl ?? null,
      policyVerifiedAt: policy?.verifiedAt ?? null,
    };
  }

  if (
    policy.policyStatus === "UNSUPPORTED" ||
    policy.countryCode.toUpperCase() !== destinationCountry ||
    policy.currency.toUpperCase() !== input.currency.toUpperCase()
  ) {
    return {
      shippingBasis: "UNSUPPORTED",
      shippingCents: null,
      exactDeliveredPriceCents: null,
      estimatedDeliveredPriceCents: null,
      freeShippingApplied: false,
      policyStale,
      policySourceUrl: policy.sourceUrl,
      policyVerifiedAt: policy.verifiedAt,
    };
  }

  const subtotal = input.orderSubtotalCents ?? input.itemPriceCents;
  if (policy.minimumOrderCents !== null && (subtotal === null || subtotal < policy.minimumOrderCents)) {
    return {
      shippingBasis: "MINIMUM_NOT_MET",
      shippingCents: null,
      exactDeliveredPriceCents: null,
      estimatedDeliveredPriceCents: null,
      freeShippingApplied: false,
      policyStale,
      policySourceUrl: policy.sourceUrl,
      policyVerifiedAt: policy.verifiedAt,
    };
  }

  // Respect non-CONUS exclusions (AK/HI) when free-shipping policy states contiguous US only.
  const subregion = input.destinationSubregion?.trim().toUpperCase() ?? null;
  const excludesAkHi =
    (subregion === "AK" || subregion === "HI") &&
    Boolean(policy.exceptionsNote && /\b(?:contiguous|conus|excludes?\s+(?:ak|hi|alaska|hawaii))/i.test(policy.exceptionsNote));

  const { flatRateCents, freeThresholdCents } = resolveCategoryShippingRates(
    policy,
    input.productCategory,
    Boolean(input.isGraded),
  );

  if (
    !excludesAkHi &&
    policy.policyStatus === "CONDITIONAL_FREE" &&
    freeThresholdCents !== null &&
    subtotal !== null &&
    subtotal >= freeThresholdCents
  ) {
    return {
      shippingBasis: "ESTIMATED",
      shippingCents: 0,
      exactDeliveredPriceCents: null,
      estimatedDeliveredPriceCents: input.itemPriceCents,
      freeShippingApplied: true,
      policyStale,
      policySourceUrl: policy.sourceUrl,
      policyVerifiedAt: policy.verifiedAt,
    };
  }

  if (flatRateCents !== null) {
    return {
      shippingBasis: "ESTIMATED",
      shippingCents: flatRateCents,
      exactDeliveredPriceCents: null,
      estimatedDeliveredPriceCents: safeAdd(input.itemPriceCents, flatRateCents),
      freeShippingApplied: flatRateCents === 0,
      policyStale,
      policySourceUrl: policy.sourceUrl,
      policyVerifiedAt: policy.verifiedAt,
    };
  }

  return {
    shippingBasis: "UNKNOWN",
    shippingCents: null,
    exactDeliveredPriceCents: null,
    estimatedDeliveredPriceCents: null,
    freeShippingApplied: false,
    policyStale,
    policySourceUrl: policy.sourceUrl,
    policyVerifiedAt: policy.verifiedAt,
  };
}
