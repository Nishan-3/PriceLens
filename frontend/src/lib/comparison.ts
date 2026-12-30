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

/** Distinct stores in a group, whether their price is current or a past record. */
export function groupStores(g: OfferGroup): number {
  return new Set([...g.offers, ...g.excludedOffers].map(o => o.retailer.id)).size;
}

/** 0 in stock when last seen, 1 not known, 2 sold out. */
export const stockRank = (o: Offer): number => (o.inStock === false || o.availableQuantity === 0 ? 2 : o.inStock ? 0 : 1);

function groupRank(g: OfferGroup): number[] {
  const current = g.offers.some(isRecommendable) ? 0 : 1;
  const usd = g.compatibility.currency === "USD" ? 0 : 1;
  const graded = g.compatibility.isGraded ? 1 : 0;
  const cond = CONDITION_ORDER.indexOf(g.compatibility.condition ?? "UNKNOWN");
  const stock = Math.min(...[...g.offers, ...g.excludedOffers].map(stockRank), 2);
  return [current, usd, stock, graded, cond === -1 ? CONDITION_ORDER.length : cond, -groupStores(g)];
}

function compareRanks(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Default group: one with a current offer, then US dollars, in stock when last seen, ungraded, better condition, more stores. */
export function pickDefaultGroup(groups: OfferGroup[]): OfferGroup | null {
  if (!groups.length) return null;
  return [...groups].sort((a, b) => compareRanks(groupRank(a), groupRank(b)))[0] ?? null;
}

export function sortGroupsForPicker(groups: OfferGroup[]): OfferGroup[] {
  return [...groups].sort((a, b) => compareRanks(groupRank(a).slice(3, 5), groupRank(b).slice(3, 5)));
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

/** Everything that is not a current offer: in stock when last seen, then unconfirmed, then sold out, each cheapest first. */
export function recordedOffers(group: OfferGroup): Offer[] {
  return [...group.offers.filter(o => !isRecommendable(o)), ...group.excludedOffers]
    .filter(o => o.itemPriceCents !== null)
    .sort((a, b) => stockRank(a) - stockRank(b) || a.itemPriceCents! - b.itemPriceCents! || a.retailer.name.localeCompare(b.retailer.name));
}

/** Offers verified in the last 24 hours, in backend order. */
export function currentOffers(group: OfferGroup): Offer[] {
  return group.offers.filter(isRecommendable);
}

export interface GroupSummary {
  cents: number;
  currency: string;
  observedAt: string;
  isCurrent: boolean;
  /** What the store showed next to that price. */
  stock: "IN" | "OUT" | "UNKNOWN";
  inStockStores: number;
}

/** Headline of one group: its lowest current price, else its lowest price in stock when last seen, else its lowest past price, dated. */
export function summarizeGroup(group: OfferGroup): GroupSummary | null {
  const current = minBy(currentOffers(group), o => o.itemPriceCents);
  const offer = current ?? recordedOffers(group)[0];
  if (!offer || offer.itemPriceCents === null) return null;
  return {
    cents: offer.itemPriceCents,
    currency: offer.currency,
    observedAt: offer.freshness.observedAt,
    isCurrent: current !== null,
    stock: (["IN", "UNKNOWN", "OUT"] as const)[stockRank(offer)]!,
    inStockStores: new Set(currentOffers(group).map(o => o.retailer.id)).size,
  };
}
