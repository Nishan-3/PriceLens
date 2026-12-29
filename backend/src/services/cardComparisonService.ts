import type {
  CardOfferCandidateRow,
  CardSummaryRecord,
} from "../repositories/cardRepository.js";
import { FRESHNESS_POLICY_HOURS, normalizeCardText } from "../repositories/cardRepository.js";
import type { CardOffersQuery } from "../schemas/cardQuerySchema.js";
import type { TcgOffer } from "../types/tcgListing.js";
import { compareTcgOffers, matchTcgOffers, type TcgExclusionReason, type TcgMatchReason } from "./tcgComparison.js";
import { evaluateOfferShipping, type OfferShippingBasis } from "./shippingPolicyService.js";

export type OfferEligibilityReason =
  | TcgMatchReason
  | TcgExclusionReason
  | "UNMATCHED_OFFER"
  | "STALE_OBSERVATION"
  | "MISSING_PRICE";

export interface ComparableOfferView {
  listingId: string;
  variantId: string;
  retailer: {
    id: string;
    name: string;
    slug: string;
  };
  offerKey: string;
  title: string;
  productUrl: string;
  imageUrl: string | null;
  currency: string;
  itemPriceCents: number | null;
  shippingCents: number | null;
  shippingStatus: "KNOWN" | "UNKNOWN";
  shippingBasis: OfferShippingBasis;
  deliveredPriceCents: number | null;
  estimatedShippingCents: number | null;
  estimatedDeliveredPriceCents: number | null;
  shippingPolicySourceUrl: string | null;
  shippingPolicyVerifiedAt: string | null;
  inStock: boolean | null;
  availableQuantity: number | null;
  language: string | null;
  finish: string | null;
  edition: string | null;
  isGraded: boolean;
  condition: string | null;
  gradingCompany: string | null;
  grade: string | null;
  certNumber: string | null;
  freshness: {
    observedAt: string;
    lastCheckedAt: string | null;
    lastSeenAt: string;
    ageSeconds: number;
    isFresh: boolean;
    freshnessPolicyHours: number;
  };
  eligibility: {
    eligibleForItemComparison: boolean;
    eligibleForDeliveredComparison: boolean;
    exclusionReasons: OfferEligibilityReason[];
  };
}

export interface ComparisonGroupView {
  groupKey: string;
  compatibility: {
    variantId: string;
    language: string | null;
    finish: string | null;
    edition: string | null;
    artworkVariant: string | null;
    series: string | null;
    rarity: string | null;
    isGraded: boolean;
    condition: string | null;
    gradingCompany: string | null;
    grade: string | null;
    currency: string;
  };
  comparisonBasis: "DELIVERED" | "ITEM" | "NONE";
  summary: {
    availableOfferCount: number;
    deliveredComparableCount: number;
    excludedOfferCount: number;
    retailerCount: number;
    lowestItemPriceCents: number | null;
    highestItemPriceCents: number | null;
    lowestDeliveredPriceCents: number | null;
    cheapestItemRetailer: { id: string; name: string; slug: string } | null;
    cheapestDeliveredRetailer: { id: string; name: string; slug: string } | null;
  };
  offers: ComparableOfferView[];
  deliveredOffers: ComparableOfferView[];
  excludedOffers: ComparableOfferView[];
}

export interface CardOffersComparisonResult {
  card: CardSummaryRecord;
  freshnessPolicyHours: number;
  summary: {
    totalActiveCandidates: number;
    comparableGroupCount: number;
    totalGroupCount: number;
    availableOfferCount: number;
    deliveredComparableCount: number;
    excludedOfferCount: number;
    lowestItemPriceCents: number | null;
    lowestItemCurrency: string | null;
    lowestDeliveredPriceCents: number | null;
    lowestDeliveredCurrency: string | null;
  };
  groups: ComparisonGroupView[];
}

function normAttr(value: string | null | undefined): string {
  return value ? normalizeCardText(value) : "";
}

function buildCompatibilityKey(row: CardOfferCandidateRow): string {
  return JSON.stringify([
    row.variantId,
    row.collectibleDomain,
    row.game,
    row.productCategory,
    normAttr(row.edition),
    normAttr(row.artworkVariant),
    normAttr(row.series),
    normAttr(row.rarity),
    normAttr(row.sport),
    normAttr(row.league),
    normAttr(row.playerName),
    normAttr(row.team),
    row.releaseYear ?? null,
    normAttr(row.parallelName),
    normAttr(row.serialNumbered),
    row.isRookie,
    row.isAutograph,
    row.isMemorabilia,
    row.isPromo,
    row.packCount ?? null,
    row.cardsPerPack ?? null,
    row.isGraded,
    row.isGraded ? null : row.cardCondition,
    row.isGraded ? row.gradingCompany : null,
    row.isGraded ? normAttr(row.grade) : null,
    row.currency,
  ]);
}

export function toTcgOffer(row: CardOfferCandidateRow, fallbackTitle?: string): TcgOffer {
  const condition = row.isGraded
    ? null
    : (row.cardCondition as TcgOffer["condition"]) ?? "UNKNOWN";
  return {
    retailerSlug: row.retailerSlug,
    retailerName: row.retailerName,
    offerKey: row.offerKey,
    externalProductId: null,
    externalVariantId: row.externalOfferId,
    sku: null,
    title: fallbackTitle ?? row.title,
    collectibleDomain: row.collectibleDomain,
    category: row.productCategory,
    game: row.game as TcgOffer["game"],
    cardName: row.cardName,
    setName: row.setName,
    setCode: row.setCode,
    collectorNumber: row.collectorNumber,
    language: row.language,
    finish: row.finish,
    isGraded: row.isGraded,
    condition,
    gradingCompany: (row.gradingCompany as TcgOffer["gradingCompany"]) ?? null,
    grade: row.grade,
    certNumber: row.certNumber,
    series: row.series,
    edition: row.edition,
    rarity: row.rarity,
    artworkVariant: row.artworkVariant,
    isPromo: row.isPromo,
    barcode: row.barcode,
    availableQuantity: row.availableQuantity,
    sport: row.sport,
    league: row.league,
    playerName: row.playerName,
    team: row.team,
    releaseYear: row.releaseYear,
    parallelName: row.parallelName,
    serialNumbered: row.serialNumbered,
    isRookie: row.isRookie,
    isAutograph: row.isAutograph,
    isMemorabilia: row.isMemorabilia,
    packCount: row.packCount,
    cardsPerPack: row.cardsPerPack,
    priceCents: row.priceCents ?? 0,
    currency: row.currency,
    shippingCents: row.shippingCents,
    inStock: row.inStock,
    productUrl: row.url,
    variantUrl: row.url,
    imageUrl: row.imageUrl,
    extractedAt: row.observedAt,
  };
}

export function buildCanonicalReferenceOffer(card: CardSummaryRecord, sample: CardOfferCandidateRow): TcgOffer {
  const base = toTcgOffer(sample, card.category === "SEALED" ? card.name : sample.title);
  return {
    ...base,
    collectibleDomain: card.collectibleDomain,
    game: card.game as TcgOffer["game"],
    category: card.category,
    cardName: card.category === "SINGLE" ? card.name : base.cardName,
    setCode: card.setCode ?? base.setCode,
    setName: card.setName ?? base.setName,
    collectorNumber: card.collectorNumber ?? base.collectorNumber,
  };
}

export function toOfferView(
  row: CardOfferCandidateRow,
  eligibleForItem: boolean,
  eligibleForDelivered: boolean,
  exclusionReasons: OfferEligibilityReason[],
): ComparableOfferView {
  const evaluatedShipping = evaluateOfferShipping({
    itemPriceCents: row.priceCents,
    listingShippingCents: row.shippingCents,
    currency: row.currency,
    productCategory: row.productCategory,
    isGraded: row.isGraded,
    policy: row.shippingPolicy,
  });

  return {
    listingId: row.listingId,
    variantId: row.variantId,
    retailer: {
      id: row.retailerId,
      name: row.retailerName,
      slug: row.retailerSlug,
    },
    offerKey: row.offerKey,
    title: row.title,
    productUrl: row.url,
    imageUrl: row.imageUrl,
    currency: row.currency,
    itemPriceCents: row.priceCents,
    shippingCents: row.shippingCents,
    shippingStatus: row.shippingCents === null ? "UNKNOWN" : "KNOWN",
    shippingBasis: evaluatedShipping.shippingBasis,
    deliveredPriceCents: evaluatedShipping.exactDeliveredPriceCents,
    estimatedShippingCents: evaluatedShipping.shippingCents,
    estimatedDeliveredPriceCents: evaluatedShipping.estimatedDeliveredPriceCents,
    shippingPolicySourceUrl: evaluatedShipping.policySourceUrl,
    shippingPolicyVerifiedAt: evaluatedShipping.policyVerifiedAt,
    inStock: row.inStock,
    availableQuantity: row.availableQuantity,
    language: row.language,
    finish: row.finish,
    edition: row.edition,
    isGraded: row.isGraded,
    condition: row.cardCondition,
    gradingCompany: row.gradingCompany,
    grade: row.grade,
    certNumber: row.certNumber,
    freshness: {
      observedAt: row.observedAt,
      lastCheckedAt: row.lastCheckedAt,
      lastSeenAt: row.lastSeenAt,
      ageSeconds: row.ageSeconds,
      isFresh: row.isFresh24h,
      freshnessPolicyHours: FRESHNESS_POLICY_HOURS,
    },
    eligibility: {
      eligibleForItemComparison: eligibleForItem,
      eligibleForDeliveredComparison: eligibleForDelivered,
      exclusionReasons,
    },
  };
}

export function buildCardOffersComparison(
  card: CardSummaryRecord,
  candidates: readonly CardOfferCandidateRow[],
  query: CardOffersQuery,
): CardOffersComparisonResult {
  const grouped = new Map<string, CardOfferCandidateRow[]>();
  for (const candidate of candidates) {
    const key = buildCompatibilityKey(candidate);
    const bucket = grouped.get(key) ?? [];
    bucket.push(candidate);
    grouped.set(key, bucket);
  }

  const groups: ComparisonGroupView[] = [];
  let totalAvailableOffers = 0;
  let totalDeliveredComparable = 0;
  let totalExcludedOffers = 0;
  let globalLowestItem: { cents: number; currency: string } | null = null;
  let globalLowestDelivered: { cents: number; currency: string } | null = null;

  for (const [groupKey, groupRows] of grouped.entries()) {
    const sample = groupRows[0]!;
    const targetCurrency = query.currency ?? sample.currency;
    const reference = buildCanonicalReferenceOffer(card, sample);

    const tcgCandidates = groupRows.map(r => toTcgOffer(r));
    // Reuse core TCG comparison engine for identity matching + delivered total ranking.
    const tcgResult = compareTcgOffers(reference, tcgCandidates, targetCurrency);

    const deliveredOrder = new Map<string, number>();
    tcgResult.rankedOffers.forEach((o, idx) => {
      deliveredOrder.set(`${o.retailerSlug}|${o.offerKey}`, idx);
    });

    const itemEligibleViews: ComparableOfferView[] = [];
    const deliveredEligibleViews: ComparableOfferView[] = [];
    const excludedViews: ComparableOfferView[] = [];

    for (const row of groupRows) {
      const offerObj = toTcgOffer(row);
      const match = matchTcgOffers(reference, offerObj);
      const reasons: OfferEligibilityReason[] = [];

      if (row.matchStatus !== "MATCH") {
        reasons.push("UNMATCHED_OFFER");
      }
      if (match.decision !== "MATCH") {
        for (const r of match.reasons) {
          if (!reasons.includes(r)) reasons.push(r);
        }
      }
      if (!row.isFresh24h) {
        reasons.push("STALE_OBSERVATION");
      }
      if (row.priceCents === null || row.priceCents <= 0) {
        reasons.push("MISSING_PRICE");
      }
      if (row.inStock === false || row.availableQuantity === 0) {
        reasons.push("OUT_OF_STOCK");
      } else if (row.inStock === null) {
        reasons.push("UNKNOWN_AVAILABILITY");
      }
      if (row.currency === "UNKNOWN") {
        reasons.push("UNKNOWN_CURRENCY");
      } else if (query.currency !== undefined && row.currency !== query.currency) {
        reasons.push("UNSUPPORTED_CURRENCY");
      }

      const itemEligible = reasons.length === 0;
      const deliveredReasons: OfferEligibilityReason[] = [...reasons];
      const hasDeliveredRank = deliveredOrder.has(`${row.retailerSlug}|${row.offerKey}`);
      if (row.shippingCents === null) {
        deliveredReasons.push("UNKNOWN_SHIPPING");
      } else if (
        row.priceCents !== null &&
        !Number.isSafeInteger(row.priceCents + row.shippingCents)
      ) {
        deliveredReasons.push("UNSAFE_TOTAL");
      }

      const deliveredEligible = itemEligible && hasDeliveredRank && row.shippingCents !== null;

      if (itemEligible) {
        const view = toOfferView(row, true, deliveredEligible, deliveredReasons);
        itemEligibleViews.push(view);
        if (deliveredEligible) {
          deliveredEligibleViews.push(view);
        }
      } else {
        const isUnavailableOnly =
          reasons.includes("OUT_OF_STOCK") || reasons.includes("UNKNOWN_AVAILABILITY");
        if (
          query.includeIneligible &&
          (query.includeUnavailable || !isUnavailableOnly)
        ) {
          excludedViews.push(toOfferView(row, false, false, deliveredReasons));
        }
      }
    }

    // If query.currency filtered out this entire group and includeIneligible is false, skip empty group.
    if (
      itemEligibleViews.length === 0 &&
      excludedViews.length === 0
    ) {
      continue;
    }

    itemEligibleViews.sort((a, b) => {
      const diff = (a.itemPriceCents ?? 0) - (b.itemPriceCents ?? 0);
      if (diff !== 0) return diff;
      const nameDiff = a.retailer.name.localeCompare(b.retailer.name);
      return nameDiff !== 0 ? nameDiff : a.listingId.localeCompare(b.listingId);
    });

    deliveredEligibleViews.sort((a, b) => {
      const diff = (a.deliveredPriceCents ?? 0) - (b.deliveredPriceCents ?? 0);
      if (diff !== 0) return diff;
      const itemDiff = (a.itemPriceCents ?? 0) - (b.itemPriceCents ?? 0);
      if (itemDiff !== 0) return itemDiff;
      const nameDiff = a.retailer.name.localeCompare(b.retailer.name);
      return nameDiff !== 0 ? nameDiff : a.listingId.localeCompare(b.listingId);
    });

    const allKnownShipping =
      itemEligibleViews.length > 0 &&
      deliveredEligibleViews.length === itemEligibleViews.length;

    const orderedOffers = allKnownShipping ? deliveredEligibleViews : itemEligibleViews;
    const comparisonBasis: "DELIVERED" | "ITEM" | "NONE" =
      itemEligibleViews.length === 0
        ? "NONE"
        : allKnownShipping
          ? "DELIVERED"
          : "ITEM";

    const lowestItemOffer = itemEligibleViews[0] ?? null;
    const highestItemOffer = itemEligibleViews[itemEligibleViews.length - 1] ?? null;
    const lowestDeliveredOffer = deliveredEligibleViews[0] ?? null;
    const distinctRetailers = new Set(itemEligibleViews.map(o => o.retailer.id));

    if (lowestItemOffer?.itemPriceCents != null) {
      if (
        (!query.currency || lowestItemOffer.currency === query.currency) &&
        (globalLowestItem === null || lowestItemOffer.itemPriceCents < globalLowestItem.cents)
      ) {
        globalLowestItem = {
          cents: lowestItemOffer.itemPriceCents,
          currency: lowestItemOffer.currency,
        };
      }
    }
    if (lowestDeliveredOffer?.deliveredPriceCents != null) {
      if (
        (!query.currency || lowestDeliveredOffer.currency === query.currency) &&
        (globalLowestDelivered === null ||
          lowestDeliveredOffer.deliveredPriceCents < globalLowestDelivered.cents)
      ) {
        globalLowestDelivered = {
          cents: lowestDeliveredOffer.deliveredPriceCents,
          currency: lowestDeliveredOffer.currency,
        };
      }
    }

    totalAvailableOffers += itemEligibleViews.length;
    totalDeliveredComparable += deliveredEligibleViews.length;
    totalExcludedOffers += excludedViews.length;

    groups.push({
      groupKey,
      compatibility: {
        variantId: sample.variantId,
        language: sample.language,
        finish: sample.finish,
        edition: sample.edition,
        artworkVariant: sample.artworkVariant,
        series: sample.series,
        rarity: sample.rarity,
        isGraded: sample.isGraded,
        condition: sample.isGraded ? null : sample.cardCondition,
        gradingCompany: sample.isGraded ? sample.gradingCompany : null,
        grade: sample.isGraded ? sample.grade : null,
        currency: sample.currency,
      },
      comparisonBasis,
      summary: {
        availableOfferCount: itemEligibleViews.length,
        deliveredComparableCount: deliveredEligibleViews.length,
        excludedOfferCount: excludedViews.length,
        retailerCount: distinctRetailers.size,
        lowestItemPriceCents: lowestItemOffer?.itemPriceCents ?? null,
        highestItemPriceCents: highestItemOffer?.itemPriceCents ?? null,
        lowestDeliveredPriceCents: lowestDeliveredOffer?.deliveredPriceCents ?? null,
        cheapestItemRetailer: lowestItemOffer ? { ...lowestItemOffer.retailer } : null,
        cheapestDeliveredRetailer: lowestDeliveredOffer
          ? { ...lowestDeliveredOffer.retailer }
          : null,
      },
      offers: orderedOffers,
      deliveredOffers: deliveredEligibleViews,
      excludedOffers: excludedViews,
    });
  }

  groups.sort((a, b) => {
    const countDiff = b.summary.retailerCount - a.summary.retailerCount;
    if (countDiff !== 0) return countDiff;
    const priceA = a.summary.lowestItemPriceCents ?? Number.MAX_SAFE_INTEGER;
    const priceB = b.summary.lowestItemPriceCents ?? Number.MAX_SAFE_INTEGER;
    if (priceA !== priceB) return priceA - priceB;
    return a.groupKey.localeCompare(b.groupKey);
  });

  return {
    card,
    freshnessPolicyHours: FRESHNESS_POLICY_HOURS,
    summary: {
      totalActiveCandidates: candidates.length,
      comparableGroupCount: groups.filter(g => g.summary.retailerCount >= 2).length,
      totalGroupCount: groups.length,
      availableOfferCount: totalAvailableOffers,
      deliveredComparableCount: totalDeliveredComparable,
      excludedOfferCount: totalExcludedOffers,
      lowestItemPriceCents: globalLowestItem?.cents ?? null,
      lowestItemCurrency: globalLowestItem?.currency ?? null,
      lowestDeliveredPriceCents: globalLowestDelivered?.cents ?? null,
      lowestDeliveredCurrency: globalLowestDelivered?.currency ?? null,
    },
    groups,
  };
}
