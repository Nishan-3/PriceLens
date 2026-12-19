import type { GroupCompatibility, HistoryObservation } from "../api/types";

export interface Point {
  t: number;
  priceCents: number;
  observation: HistoryObservation;
}

export interface Series {
  /** One series per retailer listing: no cross-listing interpolation. */
  key: string;
  retailerName: string;
  points: Point[];
}

export interface HistoryStats {
  lowCents: number;
  highCents: number;
  lowPoint: Point;
  highPoint: Point;
  latest: Point;
  observationCount: number;
}

/**
 * Keeps only observations compatible with ONE comparison group: same variant, currency,
 * and condition (ungraded) or grading company + grade (graded). Missing prices are dropped,
 * never treated as zero.
 */
export function compatibleObservations(obs: HistoryObservation[], c: GroupCompatibility): HistoryObservation[] {
  return obs.filter(o => {
    if (o.priceCents === null || !Number.isSafeInteger(o.priceCents)) return false;
    if (o.variantId !== c.variantId || o.currency !== c.currency) return false;
    if (o.isGraded !== c.isGraded) return false;
    if (c.isGraded) return o.gradingCompany === c.gradingCompany && o.grade === c.grade;
    return o.cardCondition === c.condition;
  });
}

export function buildSeries(obs: HistoryObservation[]): Series[] {
  const byListing = new Map<string, Series>();
  for (const o of obs) {
    const t = Date.parse(o.observedAt);
    if (Number.isNaN(t) || o.priceCents === null) continue;
    let s = byListing.get(o.listingId);
    if (!s) {
      s = { key: o.listingId, retailerName: o.retailerName, points: [] };
      byListing.set(o.listingId, s);
    }
    s.points.push({ t, priceCents: o.priceCents, observation: o });
  }
  const series = [...byListing.values()];
  for (const s of series) s.points.sort((a, b) => a.t - b.t);
  // Disambiguate several listings from the same retailer.
  const perRetailer = new Map<string, number>();
  for (const s of series) perRetailer.set(s.retailerName, (perRetailer.get(s.retailerName) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const s of series) {
    if ((perRetailer.get(s.retailerName) ?? 0) > 1) {
      const n = (seen.get(s.retailerName) ?? 0) + 1;
      seen.set(s.retailerName, n);
      s.retailerName = `${s.retailerName} (listing ${n})`;
    }
  }
  return series.sort((a, b) => a.retailerName.localeCompare(b.retailerName));
}

export function computeStats(series: Series[]): HistoryStats | null {
  let lowPoint: Point | null = null;
  let highPoint: Point | null = null;
  let latest: Point | null = null;
  let count = 0;
  for (const s of series) {
    for (const p of s.points) {
      count++;
      if (!lowPoint || p.priceCents < lowPoint.priceCents) lowPoint = p;
      if (!highPoint || p.priceCents > highPoint.priceCents) highPoint = p;
      if (!latest || p.t > latest.t) latest = p;
    }
  }
  if (!latest || !lowPoint || !highPoint) return null;
  return {
    lowCents: lowPoint.priceCents,
    highCents: highPoint.priceCents,
    lowPoint,
    highPoint,
    latest,
    observationCount: count,
  };
}

export const RANGES = [
  { key: "7d", label: "7D", days: 7 },
  { key: "30d", label: "30D", days: 30 },
  { key: "90d", label: "90D", days: 90 },
  { key: "all", label: "All", days: null },
] as const;
export type RangeKey = (typeof RANGES)[number]["key"];

export function rangeFrom(key: RangeKey, now = Date.now()): string | undefined {
  const r = RANGES.find(x => x.key === key);
  if (!r || r.days === null) return undefined;
  return new Date(now - r.days * 86_400_000).toISOString();
}
