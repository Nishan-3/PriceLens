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
  shippingMethod: string | null;
  exceptionsNote: string | null;
  sourceUrl: string | null;
  verifiedAt: string | null;
}

export interface EvaluateOfferShippingInput {
  itemPriceCents: number | null;
  listingShippingCents: number | null;
  currency: string;
  destinationCountry?: string;
  orderSubtotalCents?: number | null;
  policy: RetailerShippingPolicy | null | undefined;
}

export interface EvaluatedOfferShipping {
  shippingBasis: OfferShippingBasis;
  shippingCents: number | null;
  exactDeliveredPriceCents: number | null;
  estimatedDeliveredPriceCents: number | null;
  freeShippingApplied: boolean;
  policySourceUrl: string | null;
  policyVerifiedAt: string | null;
}

function safeAdd(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  const sum = a + b;
  return Number.isSafeInteger(sum) ? sum : null;
}

/**
 * Evaluate exact vs policy-estimated shipping without ever treating unknown shipping as zero.
 */
export function evaluateOfferShipping(input: EvaluateOfferShippingInput): EvaluatedOfferShipping {
  const destinationCountry = (input.destinationCountry ?? "US").trim().toUpperCase();

  // Exact listing-level shipping always takes precedence over retailer-level estimates.
  if (input.listingShippingCents !== null) {
    const exactTotal = safeAdd(input.itemPriceCents, input.listingShippingCents);
    return {
      shippingBasis: "EXACT",
      shippingCents: input.listingShippingCents,
      exactDeliveredPriceCents: exactTotal,
      estimatedDeliveredPriceCents: exactTotal,
      freeShippingApplied: input.listingShippingCents === 0,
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
      policySourceUrl: policy.sourceUrl,
      policyVerifiedAt: policy.verifiedAt,
    };
  }

  if (
    policy.policyStatus === "CONDITIONAL_FREE" &&
    policy.freeShippingThresholdCents !== null &&
    subtotal !== null &&
    subtotal >= policy.freeShippingThresholdCents
  ) {
    return {
      shippingBasis: "ESTIMATED",
      shippingCents: 0,
      exactDeliveredPriceCents: null,
      estimatedDeliveredPriceCents: input.itemPriceCents,
      freeShippingApplied: true,
      policySourceUrl: policy.sourceUrl,
      policyVerifiedAt: policy.verifiedAt,
    };
  }

  if (policy.flatRateCents !== null) {
    return {
      shippingBasis: "ESTIMATED",
      shippingCents: policy.flatRateCents,
      exactDeliveredPriceCents: null,
      estimatedDeliveredPriceCents: safeAdd(input.itemPriceCents, policy.flatRateCents),
      freeShippingApplied: policy.flatRateCents === 0,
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
    policySourceUrl: policy.sourceUrl,
    policyVerifiedAt: policy.verifiedAt,
  };
}
