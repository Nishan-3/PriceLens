import type { Cents, GroupCompatibility, Offer, OfferGroup } from "../api/types";
import { conditionLabel } from "./format";

/**
 * Comparison rules (backend/docs/FRONTEND_HANDOFF.md):
 * - Backend groups are authoritative and are never merged: every function here takes ONE group.
 * - Only fresh offers eligible for item comparison can be recommended.
 * - "Lowest delivered" only when the group's comparisonBasis is DELIVERED.
 * - "Compared across retailers" only with ≥ 2 distinct eligible, fresh retailers.
 */

/** Variant-level identity of a group (everything except condition/grade). */
export function variantKeyOf(c: GroupCompatibility): string {
  return JSON.stringify([c.variantId, c.language, c.finish, c.edition, c.artworkVariant, c.series, c.rarity, c.currency]);
}

export function variantLabel(c: GroupCompatibility): string {
  const parts = [c.language, c.finish, c.edition, c.artworkVariant, c.series].filter(
    (p): p is string => Boolean(p && p.trim()),
  );
  const label = parts.length ? parts.join(" · ") : "Standard";
  return c.currency === "USD" ? label : `${label} (${c.currency})`;
}

/** Condition or grade label for a group ("Near Mint", "PSA 10"). */
export function conditionKeyLabel(c: GroupCompatibility): string {
  if (c.isGraded) {
    const grade = [c.gradingCompany, c.grade].filter(Boolean).join(" ");
    return grade ? `${grade} (graded)` : "Graded, grade not stated";
  }
  return conditionLabel(c.condition);
}

export interface VariantOption {
  key: string;
  label: string;
  compatibility: GroupCompatibility;
  groups: OfferGroup[];
}

/** Distinct variant tuples, in backend group order, each with its condition/grade groups. */
export function variantOptions(groups: OfferGroup[]): VariantOption[] {
  const byKey = new Map<string, VariantOption>();
  for (const g of groups) {
    const key = variantKeyOf(g.compatibility);
    const existing = byKey.get(key);
    if (existing) existing.groups.push(g);
    else byKey.set(key, { key, label: variantLabel(g.compatibility), compatibility: g.compatibility, groups: [g] });
  }
  // Disambiguate identical labels (e.g. two variants that differ only by rarity or ID).
  const counts = new Map<string, number>();
  for (const o of byKey.values()) counts.set(o.label, (counts.get(o.label) ?? 0) + 1);
  for (const o of byKey.values()) {
    if ((counts.get(o.label) ?? 0) > 1) {
      o.label = `${o.label} · ${o.compatibility.rarity ?? `variant ${o.compatibility.variantId}`}`;
    }
  }
  return [...byKey.values()];
}

export function isRecommendable(o: Offer): boolean {
  return o.eligibility.eligibleForItemComparison && o.freshness.isFresh && o.itemPriceCents !== null;
}

const CONDITION_ORDER = ["NM", "LP", "MP", "HP", "DMG", "SEALED", "UNKNOWN"];

function groupRank(g: OfferGroup): number[] {
  const eligible = g.comparisonBasis === "NONE" ? 1 : 0;
  const graded = g.compatibility.isGraded ? 1 : 0;
  const cond = CONDITION_ORDER.indexOf(g.compatibility.condition ?? "UNKNOWN");
  return [eligible, graded, cond === -1 ? CONDITION_ORDER.length : cond, -g.summary.retailerCount];
}

function compareRanks(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Default group: one with a recommendation, preferring ungraded, then better condition, then more retailers. */
export function pickDefaultGroup(groups: OfferGroup[]): OfferGroup | null {
  if (!groups.length) return null;
  return [...groups].sort((a, b) => compareRanks(groupRank(a), groupRank(b)))[0] ?? null;
}

export function sortGroupsForPicker(groups: OfferGroup[]): OfferGroup[] {
  return [...groups].sort((a, b) => compareRanks(groupRank(a).slice(1, 3), groupRank(b).slice(1, 3)));
}

export interface Recommendation {
  basis: "DELIVERED" | "ITEM";
  offer: Offer;
  priceCents: number;
  currency: string;
  /** Distinct fresh, eligible retailers in the group. */
  retailerCount: number;
  isCrossRetailer: boolean;
}

/** Lowest current price in ONE group, honoring the backend's comparison basis. */
export function lowestRecommendation(group: OfferGroup): Recommendation | null {
  if (group.comparisonBasis === "NONE") return null;
  const candidates = group.offers.filter(isRecommendable);
  const retailers = new Set(candidates.map(o => o.retailer.id));
  const retailerCount = retailers.size;
  const isCrossRetailer = retailerCount >= 2 && group.summary.retailerCount >= 2;

  if (group.comparisonBasis === "DELIVERED") {
    const delivered = candidates.filter(
      o => o.eligibility.eligibleForDeliveredComparison && o.shippingBasis === "EXACT" && o.deliveredPriceCents !== null,
    );
    const best = minBy(delivered, o => o.deliveredPriceCents);
    if (best && best.deliveredPriceCents !== null) {
      return { basis: "DELIVERED", offer: best, priceCents: best.deliveredPriceCents, currency: best.currency, retailerCount, isCrossRetailer };
    }
    // Defensive: if exact totals are missing, fall back to the item basis rather than claim a delivered price.
  }
  const best = minBy(candidates, o => o.itemPriceCents);
  if (!best || best.itemPriceCents === null) return null;
  return { basis: "ITEM", offer: best, priceCents: best.itemPriceCents, currency: best.currency, retailerCount, isCrossRetailer };
}

function minBy(offers: Offer[], key: (o: Offer) => Cents): Offer | null {
  let best: Offer | null = null;
  let bestValue = Infinity;
  for (const o of offers) {
    const v = key(o);
    if (v === null) continue;
    if (v < bestValue) {
      best = o;
      bestValue = v;
    }
  }
  return best;
}

/** Listing IDs that share the recommended price on the recommended basis (ties included). */
export function lowestListingIds(group: OfferGroup, rec: Recommendation | null): Set<string> {
  if (!rec) return new Set();
  const priceOf = (o: Offer) => (rec.basis === "DELIVERED" ? o.deliveredPriceCents : o.itemPriceCents);
  return new Set(
    group.offers
      .filter(isRecommendable)
      .filter(o => rec.basis === "ITEM" || (o.eligibility.eligibleForDeliveredComparison && o.shippingBasis === "EXACT"))
      .filter(o => priceOf(o) === rec.priceCents)
      .map(o => o.listingId),
  );
}

export function isStale(o: Offer): boolean {
  return !o.freshness.isFresh || o.eligibility.exclusionReasons.includes("STALE_OBSERVATION");
}

/** Splits excluded offers into stale observations and other exclusions (out of stock, mismatch…). */
export function partitionExcluded(group: OfferGroup): { stale: Offer[]; other: Offer[] } {
  const stale: Offer[] = [];
  const other: Offer[] = [];
  for (const o of group.excludedOffers) (isStale(o) ? stale : other).push(o);
  // A stale offer that somehow appears in `offers` is moved out, never shown as current.
  for (const o of group.offers) if (isStale(o)) stale.push(o);
  return { stale, other };
}

/** Current (fresh) offers in backend order. */
export function currentOffers(group: OfferGroup): Offer[] {
  return group.offers.filter(o => !isStale(o));
}

const REASON_LABELS: Record<string, string> = {
  STALE_OBSERVATION: "Not checked in the last 24 hours",
  OUT_OF_STOCK: "Out of stock",
  UNKNOWN_AVAILABILITY: "Availability unknown",
  UNKNOWN_SHIPPING: "Shipping cost unknown",
  MISSING_PRICE: "No price listed",
  ZERO_PRICE: "No valid price",
  CURRENCY_MISMATCH: "Different currency",
  INACTIVE_RETAILER: "Retailer inactive",
  UNMATCHED: "Not confirmed as this card",
};

export function reasonLabel(code: string): string {
  if (REASON_LABELS[code]) return REASON_LABELS[code];
  if (code.endsWith("_MISMATCH")) return `${code.replace(/_MISMATCH$/, "").toLowerCase().replace(/_/g, " ")} does not match`;
  return code.toLowerCase().replace(/_/g, " ");
}
