/**
 * Explicit target-market refresh policy (FRESH-FIX-1221 Task 2).
 *
 * PriceLens compares US trading-card prices. The official freshness metric counts active USD
 * listings of active US retailers. FRESH-1221 measured 81.01% of one hour's processed offers coming
 * from a Canadian (CAD) retailer on the live a8c00b5 build, while P0..P2 swung the other way and
 * excluded every non-US retailer from scheduling, so their (preserved) data would never refresh.
 *
 * Modes:
 * - TARGET_FIRST (default): target-market retailers (country US and USD pricing) fill the cycle.
 *   Non-target retailers share a single global slot, granted at most once per
 *   nonTargetMinGapMinutes, oldest-waiting first. The slot is reserved within maxRetailers, so a
 *   permanently busy target market cannot starve them; it only bounds how often they run.
 * - TARGET_ONLY: P0..P2 behaviour, non-target retailers are never scheduled.
 * - ALL: legacy a8c00b5 behaviour (--include-non-us), no market gating.
 *
 * Nothing here deletes or deactivates inventory, and the freshness denominator is unchanged.
 */
import type { QueryExecutor } from "../repositories/productRepository.js";

export type MarketPolicyMode = "TARGET_FIRST" | "TARGET_ONLY" | "ALL";

export interface MarketPolicyOptions {
  mode?: MarketPolicyMode;
  /** Minimum minutes between two non-target passes across all non-target retailers (default 60). */
  nonTargetMinGapMinutes?: number;
}

export const DEFAULT_MARKET_POLICY_MODE: MarketPolicyMode = "TARGET_FIRST";
export const DEFAULT_NON_TARGET_MIN_GAP_MINUTES = 60;
export const TARGET_COUNTRY = "US";
export const TARGET_CURRENCY = "USD";

export interface MarketIdentity {
  countryCode: string | null;
  discoveryCurrency: string | null;
}

/** Target market: US retailer whose catalog is priced in USD (unknown currency counts as USD). */
export function isTargetMarket(r: MarketIdentity): boolean {
  return r.countryCode === TARGET_COUNTRY && (r.discoveryCurrency ?? TARGET_CURRENCY).toUpperCase() === TARGET_CURRENCY;
}

export interface MarketPolicyEntry {
  retailerId: string;
  nextRefreshAt: string | null;
}

export interface MarketPolicyDecision<T> {
  entries: T[];
  /** Non-target retailer granted the slot this cycle, if any. */
  nonTargetGranted: string | null;
  /** Due non-target retailers held back by the policy this cycle. */
  nonTargetDeferred: number;
}

/**
 * Reorders and filters due entries (already in planner order) according to the market policy.
 * Pure: the caller supplies whether the global non-target gap has elapsed.
 */
export function applyMarketPolicy<T extends MarketPolicyEntry>(
  ordered: readonly T[],
  isTarget: (retailerId: string) => boolean,
  options: { mode: MarketPolicyMode; maxRetailers: number; nonTargetSlotOpen: boolean },
): MarketPolicyDecision<T> {
  if (options.mode === "ALL") return { entries: [...ordered], nonTargetGranted: null, nonTargetDeferred: 0 };
  const target = ordered.filter(e => isTarget(e.retailerId));
  const nonTarget = ordered.filter(e => !isTarget(e.retailerId));
  if (options.mode === "TARGET_ONLY" || nonTarget.length === 0 || !options.nonTargetSlotOpen) {
    return { entries: target, nonTargetGranted: null, nonTargetDeferred: nonTarget.length };
  }
  // Oldest-waiting non-target retailer first, so CA, AU, GB, ... rotate instead of one store winning.
  const waitingSince = (e: T) => (e.nextRefreshAt ? Date.parse(e.nextRefreshAt) : Number.NEGATIVE_INFINITY);
  const pick = [...nonTarget].sort((a, b) => waitingSince(a) - waitingSince(b) || a.retailerId.localeCompare(b.retailerId))[0]!;
  // Reserved slot: inside the first maxRetailers entries even when target work fills the cycle.
  const at = Math.max(0, Math.min(target.length, options.maxRetailers - 1));
  const entries = [...target.slice(0, at), pick, ...target.slice(at)];
  return { entries, nonTargetGranted: pick.retailerId, nonTargetDeferred: nonTarget.length - 1 };
}

/**
 * When the most recent non-target refresh job was scheduled. One index probe per non-target
 * retailer (idx_scrape_jobs_retailer); there are about 20 of them.
 */
export async function loadLastNonTargetJobAt(db: QueryExecutor): Promise<Date | null> {
  const { rows } = await db.query<{ at: Date | null }>(
    `SELECT max(j.scheduled_at) AS at
     FROM retailers r
     CROSS JOIN LATERAL (
       SELECT scheduled_at FROM scrape_jobs WHERE retailer_id = r.id ORDER BY scheduled_at DESC LIMIT 1
     ) j
     WHERE r.is_active
       AND NOT (r.country_code IS NOT DISTINCT FROM $1
                AND upper(coalesce(r.discovery_currency, $2)) = $2)`,
    [TARGET_COUNTRY, TARGET_CURRENCY],
  );
  return rows[0]?.at ?? null;
}

export function nonTargetSlotOpen(lastNonTargetJobAt: Date | null, now: Date, gapMinutes: number): boolean {
  return lastNonTargetJobAt === null || now.getTime() - lastNonTargetJobAt.getTime() >= gapMinutes * 60_000;
}
