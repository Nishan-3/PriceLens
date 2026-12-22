/**
 * Deadline-aware refresh ordering (P1). Pure functions: no database, network or clock.
 *
 * P0 orders due retailers mostly by when they were last refreshed. With a request budget smaller
 * than the catalog, that spends requests on whichever retailer comes next, not on the listings about
 * to go stale. Here a due retailer's priority is the inventory at risk of missing its 24-hour
 * freshness deadline, with in-stock and cross-retailer comparable listings weighted higher and
 * unhealthy retailers weighted lower. Every few slots one goes to the retailer that has waited
 * longest, so small retailers and low-priority inventory are never starved.
 *
 * Scheduling only: nothing here filters, hides or deletes inventory, and the official freshness
 * definition (checked within 24 hours) is unchanged.
 */

export interface RetailerDeadlinePressure {
  retailerId: string;
  /** Active US/USD listings already past the 24-hour window (or never checked). */
  staleListings: number;
  /** Of those, last observed in stock. */
  staleInStock: number;
  /** Fresh listings that cross the 24-hour line within the horizon. */
  expiringSoon: number;
  /** Stale in-stock listings whose card is also sold by another US retailer. */
  staleComparable: number;
  /** All active US/USD listings of the retailer (for its own stale share). Optional. */
  totalListings?: number;
}

export interface RetailerHealth {
  consecutiveFailures: number;
  rateLimitStrikes: number;
}

export interface DeadlineWeights {
  stale: number;
  inStock: number;
  expiringSoon: number;
  comparable: number;
}

/**
 * Weights: an expiring listing counts as much as a stale one (refreshing it before the line avoids a
 * miss; a stale one is already a miss). In-stock and comparable listings get extra weight because
 * shoppers compare them. Out-of-stock inventory keeps weight 1, so it is refreshed, only later.
 */
export const DEFAULT_DEADLINE_WEIGHTS: DeadlineWeights = { stale: 1, inStock: 1, expiringSoon: 1, comparable: 1 };

/** Inventory-weighted pressure of one retailer, discounted for poor health. */
export function deadlinePriority(
  p: RetailerDeadlinePressure | undefined,
  health: RetailerHealth,
  weights: DeadlineWeights = DEFAULT_DEADLINE_WEIGHTS,
): number {
  if (!p) return 0;
  const raw = weights.stale * p.staleListings + weights.inStock * p.staleInStock +
    weights.expiringSoon * p.expiringSoon + weights.comparable * p.staleComparable;
  // Each recent failure halves the share of requests a retailer attracts (capped at 1/16), so a
  // failing retailer does not absorb the budget; it is still scheduled through the fairness slot.
  const failurePenalty = Math.pow(2, Math.min(4, Math.max(0, health.consecutiveFailures)));
  const throttlePenalty = health.rateLimitStrikes > 0 ? 2 : 1;
  return raw / (failurePenalty * throttlePenalty);
}

export interface DeadlineOrderingOptions {
  /** Every Nth slot is a fairness slot (default 2: every other slot). */
  fairnessEvery?: number;
  /**
   * Shifts which slots are fairness slots, so they rotate between cycles. Pass a counter that
   * changes every cycle (the scheduler uses the minute number): with one selection per cycle,
   * fairness and priority selections then alternate instead of priority winning every time.
   */
  rotation?: number;
  weights?: DeadlineWeights;
}

/**
 * Half the slots are fairness slots. The P1 simulation showed one slot in four (or three) starves
 * small, page-heavy retailers when requests are scarce; one in two kept every retailer served.
 */
export const DEFAULT_FAIRNESS_EVERY = 2;

/**
 * Share of a retailer's own listings that are stale, discounted like deadlinePriority for health.
 * The fairness slots go to the retailer furthest behind relative to its size, so under scarcity every
 * retailer converges towards the same freshness instead of the largest ones taking every request.
 */
export function fairnessDeficit(p: RetailerDeadlinePressure | undefined, health: RetailerHealth): number {
  if (!p || !p.totalListings) return p ? 1 : 0;
  const share = Math.min(1, p.staleListings / p.totalListings);
  const failurePenalty = Math.pow(2, Math.min(4, Math.max(0, health.consecutiveFailures)));
  const throttlePenalty = health.rateLimitStrikes > 0 ? 2 : 1;
  return share / (failurePenalty * throttlePenalty);
}

/**
 * Orders due entries: of every N slots, N-1 by deadline priority (most inventory at risk first) and
 * one fairness slot for the retailer with the largest own stale share (ties: longest wait, then id).
 * waitingSince must move forward whenever a retailer is served (the scheduler passes next_refresh_at).
 *
 * Starvation bound: a retailer whose stale share keeps rising takes a fairness slot before any
 * retailer with a lower share; with F fairness slots per cycle and D retailers at a higher share, it
 * is selected within ceil((D + 1) / F) cycles of becoming the most-behind.
 */
export function orderDueByDeadline<T extends { retailerId: string }>(
  due: readonly T[],
  pressureOf: (retailerId: string) => RetailerDeadlinePressure | undefined,
  healthOf: (retailerId: string) => RetailerHealth,
  waitingSinceOf: (retailerId: string) => Date | null,
  options: DeadlineOrderingOptions = {},
): T[] {
  const every = Math.max(2, Math.floor(options.fairnessEvery ?? DEFAULT_FAIRNESS_EVERY));
  const rotation = ((Math.floor(options.rotation ?? 0) % every) + every) % every;
  const idCmp = (a: T, b: T) => (BigInt(a.retailerId) < BigInt(b.retailerId) ? -1 : BigInt(a.retailerId) > BigInt(b.retailerId) ? 1 : 0);
  const safeIdCmp = (a: T, b: T) => {
    try { return idCmp(a, b); } catch { return a.retailerId < b.retailerId ? -1 : a.retailerId > b.retailerId ? 1 : 0; }
  };
  const score = new Map(due.map(e => [e.retailerId, deadlinePriority(pressureOf(e.retailerId), healthOf(e.retailerId), options.weights)]));
  const byScore = [...due].sort((a, b) => (score.get(b.retailerId)! - score.get(a.retailerId)!) || safeIdCmp(a, b));
  const waited = (e: T) => waitingSinceOf(e.retailerId)?.getTime() ?? Number.NEGATIVE_INFINITY;
  const deficit = new Map(due.map(e => [e.retailerId, fairnessDeficit(pressureOf(e.retailerId), healthOf(e.retailerId))]));
  const byWait = [...due].sort((a, b) =>
    (deficit.get(b.retailerId)! - deficit.get(a.retailerId)!) || (waited(a) - waited(b)) || safeIdCmp(a, b));
  const taken = new Set<string>();
  const out: T[] = [];
  let si = 0;
  let wi = 0;
  while (out.length < due.length) {
    const fairnessSlot = (out.length + rotation) % every === every - 1;
    const source = fairnessSlot ? byWait : byScore;
    let idx = fairnessSlot ? wi : si;
    while (idx < source.length && taken.has(source[idx]!.retailerId)) idx++;
    if (idx >= source.length) {
      // This list is exhausted; take from the other one.
      const other = fairnessSlot ? byScore : byWait;
      const next = other.find(e => !taken.has(e.retailerId))!;
      taken.add(next.retailerId);
      out.push(next);
      continue;
    }
    const next = source[idx]!;
    taken.add(next.retailerId);
    out.push(next);
    if (fairnessSlot) wi = idx + 1; else si = idx + 1;
  }
  return out;
}

/**
 * Deterministic per-collection lead (ms) for deadline mode: a completed collection becomes due this
 * long before its 24-hour deadline. Leads differ between collections, so collections refreshed
 * together (for example in one burst after a cooldown) drift apart instead of expiring together
 * every day, and the first page is refreshed before it goes stale rather than after.
 */
export function subfeedLeadMs(id: string, leadMinMinutes: number, leadMaxMinutes: number): number {
  const lo = Math.max(0, Math.floor(leadMinMinutes));
  const hi = Math.max(lo, Math.floor(leadMaxMinutes));
  const span = hi - lo + 1;
  let n: bigint;
  try { n = BigInt(id); } catch { n = BigInt([...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7)); }
  const m = Number(((n % BigInt(span)) + BigInt(span)) % BigInt(span));
  return (lo + m) * 60_000;
}

/** SQL expression with the same value as subfeedLeadMs for a bigint id column (an interval). */
export function subfeedLeadSql(idColumn: string, leadMinMinutes: number, leadMaxMinutes: number): string {
  const lo = Math.max(0, Math.floor(leadMinMinutes));
  const hi = Math.max(lo, Math.floor(leadMaxMinutes));
  return `make_interval(mins => (${lo} + (${idColumn} % ${hi - lo + 1}))::int)`;
}
