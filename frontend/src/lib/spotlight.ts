import type { CardSummary, OfferGroup, OffersComparison } from "../api/types";
import {
  conditionKeyLabel,
  lowestRecommendation,
  sortGroupsForPicker,
  variantKeyOf,
  type Recommendation,
} from "./comparison";

export interface LadderStep {
  groupKey: string;
  label: string;
  /** Lowest current price within this one group, on that group's own basis (never merged). */
  priceCents: number;
  basis: Recommendation["basis"];
  currency: string;
  retailerCount: number;
}

export interface Spotlight {
  card: CardSummary;
  offers: OffersComparison;
  group: OfferGroup;
  rec: Recommendation;
  /** Other conditions/grades of the same printing, each priced within its own group. */
  ladder: LadderStep[];
}

/**
 * Picks the comparison group to feature for one card, or null when nothing on it is genuinely
 * comparable. A group qualifies only when the backend can rank it and at least two distinct
 * retailers have fresh, eligible, in-stock offers for that exact printing and condition/grade.
 * Among those, the group with the most such retailers wins (ties: picker order, so ungraded NM first).
 */
export function pickSpotlight(card: CardSummary, offers: OffersComparison): Spotlight | null {
  const ordered = sortGroupsForPicker(offers.groups);
  let best: { group: OfferGroup; rec: Recommendation } | null = null;
  for (const group of ordered) {
    if (group.compatibility.currency !== "USD") continue;
    const rec = lowestRecommendation(group);
    if (!rec || !rec.isCrossRetailer) continue;
    if (!best || rec.retailerCount > best.rec.retailerCount) best = { group, rec };
  }
  if (!best) return null;

  const variantKey = variantKeyOf(best.group.compatibility);
  const ladder: LadderStep[] = [];
  for (const g of ordered) {
    if (variantKeyOf(g.compatibility) !== variantKey) continue;
    // Same rule as the card page's condition picker, so both always show the same figure.
    const rec = lowestRecommendation(g);
    if (!rec) continue;
    ladder.push({
      groupKey: g.groupKey,
      label: conditionKeyLabel(g.compatibility),
      priceCents: rec.priceCents,
      basis: rec.basis,
      currency: rec.currency,
      retailerCount: rec.retailerCount,
    });
  }
  return { card, offers, group: best.group, rec: best.rec, ladder };
}

/** Short condition code for compact ladders ("NM", "PSA 10"). */
export function shortConditionLabel(group: OfferGroup["compatibility"]): string {
  if (group.isGraded) return [group.gradingCompany, group.grade].filter(Boolean).join(" ") || "Graded";
  return group.condition && group.condition !== "UNKNOWN" ? group.condition : "Other";
}
