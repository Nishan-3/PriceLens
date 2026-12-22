/**
 * Database side of collection coverage planning (P1). Disabled unless the refresh worker is started
 * with --collection-coverage; with it off, nothing here runs and migration 018's columns are unused.
 *
 * - loadCollectionEvidence: builds CollectionEvidence from stored checkpoint pages (no requests).
 * - planRetailerCollectionCoverage: computes a plan and stores each collection's decision.
 * - loadCoverageDeferrals: the stored deferrals the runner honours when ordering due collections.
 *
 * Stored decisions are scheduling metadata only. Listings, price history and checkpoint pages are
 * never changed here, and a deferral always ends (revalidation or reconciliation time).
 */
import type pg from "pg";
import {
  planCollectionCoverage,
  type CollectionEvidence,
  type CollectionPlan,
  type SelectionAlgorithm,
} from "../ingestion/collectionCoverage.js";
import { shopifyLastAccessiblePage } from "../ingestion/shopifyAdapter.js";
import type { CatalogSubfeedCheckpoint } from "./tcgPersistenceService.js";

type QueryExecutor = Pick<pg.Pool | pg.PoolClient, "query">;

export interface CollectionCoverageOptions {
  /** Plan with this algorithm (default GREEDY_PER_PAGE). */
  algorithm?: SelectionAlgorithm;
  /** Refresh verified in-stock feeds each interval; their full collections reconcile less often. */
  preferInStock?: boolean;
  /** A redundant collection is still fetched this often, to see membership changes (default 72). */
  revalidateHours?: number;
  /** A full collection replaced by in-stock feeds is still fully passed this often (default 72). */
  reconcileHours?: number;
  /** Plans older than this are recomputed from current evidence (default 6). */
  planTtlHours?: number;
}

export const DEFAULT_COVERAGE_REVALIDATE_HOURS = 72;
export const DEFAULT_COVERAGE_RECONCILE_HOURS = 72;
export const DEFAULT_COVERAGE_PLAN_TTL_HOURS = 6;

function isDepthLimitPass(sf: Pick<CatalogSubfeedCheckpoint, "scanStatus" | "lastError" | "nextCursor" | "nextPage" | "pageSize">): boolean {
  const err = sf.lastError ?? "";
  if (sf.scanStatus === "EXHAUSTED" && err.startsWith("DEPTH_LIMIT_REACHED")) return true;
  return sf.scanStatus === "INTERRUPTED" && /^HTTP 400\b/.test(err) && sf.nextCursor === null &&
    sf.nextPage > shopifyLastAccessiblePage(sf.pageSize);
}

/**
 * Pages of one collection that describe its last complete pass: pages 1..N with N the first page
 * marked last, or the last accessible page for a pass that ended at the depth limit. Returns null
 * when no complete pass is on record (missing pages, cursor pages, or a pass still under way).
 * Pages stored beyond N are leftovers of an older, longer pass and are ignored.
 */
export function completePassPages(
  sf: Pick<CatalogSubfeedCheckpoint, "scanStatus" | "lastError" | "nextCursor" | "nextPage" | "pageSize">,
  pages: ReadonlyArray<{ pageNo: number; isLastPage: boolean; offerKeys: readonly string[] }>,
): { pages: number; offerKeys: string[] } | null {
  const completed = sf.scanStatus === "EXHAUSTED" || sf.scanStatus === "EMPTY" || isDepthLimitPass(sf);
  if (!completed) return null;
  const byNo = new Map(pages.map(p => [p.pageNo, p]));
  const lastMarked = pages.filter(p => p.isLastPage).map(p => p.pageNo).sort((a, b) => a - b)[0];
  const last = lastMarked ?? (isDepthLimitPass(sf) || (sf.lastError ?? "").startsWith("DEPTH_LIMIT_REACHED")
    ? shopifyLastAccessiblePage(sf.pageSize)
    : undefined);
  if (last === undefined) return null;
  const keys: string[] = [];
  for (let n = 1; n <= last; n++) {
    const p = byNo.get(n);
    if (!p) return null;
    keys.push(...p.offerKeys);
  }
  return { pages: last, offerKeys: [...new Set(keys)] };
}

export interface LoadedCollectionEvidence {
  evidence: CollectionEvidence[];
  /** Last observed stock state per offer key (only when requested). */
  stock: Map<string, boolean>;
  /** Offer keys read, for cost accounting. */
  keysRead: number;
}

/**
 * Builds evidence for the given sub-feeds of one retailer from catalog_checkpoint_pages.
 * `schedulable` sub-feeds take part; the root head is required (never deferred); BLOCKED and
 * unschedulable sub-feeds are unavailable (they are not refreshed, so they cover nothing).
 */
export async function loadCollectionEvidence(
  db: QueryExecutor,
  retailerId: string,
  subfeeds: readonly CatalogSubfeedCheckpoint[],
  options: { schedulable: (sf: CatalogSubfeedCheckpoint) => boolean; withStock?: boolean },
): Promise<LoadedCollectionEvidence> {
  const { rows } = await db.query<{ catalog_url: string; page_no: number; is_last_page: boolean; offer_keys: string[] }>(
    `SELECT catalog_url, substr(page_key, 6)::int AS page_no, is_last_page, offer_keys
     FROM catalog_checkpoint_pages
     WHERE retailer_id = $1::bigint AND catalog_url = ANY($2::text[]) AND page_key ~ '^page:[0-9]+$'`,
    [retailerId, subfeeds.map(sf => sf.endpointUrl)],
  );
  const pagesByUrl = new Map<string, Array<{ pageNo: number; isLastPage: boolean; offerKeys: string[] }>>();
  let keysRead = 0;
  for (const r of rows) {
    keysRead += r.offer_keys.length;
    const list = pagesByUrl.get(r.catalog_url) ?? [];
    list.push({ pageNo: r.page_no, isLastPage: r.is_last_page, offerKeys: r.offer_keys });
    pagesByUrl.set(r.catalog_url, list);
  }
  const evidence = subfeeds.map<CollectionEvidence>(sf => {
    const pass = completePassPages(sf, pagesByUrl.get(sf.endpointUrl) ?? []);
    const pagesInFlight = Math.max(1, (pagesByUrl.get(sf.endpointUrl) ?? []).length);
    return {
      id: sf.id,
      handle: sf.collectionHandle,
      title: sf.collectionTitle,
      pages: pass?.pages ?? pagesInFlight,
      // Without a complete pass the stored pages may mix old and new contents, so they are not
      // trusted to cover anything: the collection is refreshed, and no other collection is deferred
      // on the strength of its pages.
      offerKeys: pass?.offerKeys ?? [],
      complete: pass !== null,
      required: sf.collectionHandle === "__root_head__",
      unavailable: sf.scanStatus === "BLOCKED" || !options.schedulable(sf),
    };
  });

  const stock = new Map<string, boolean>();
  if (options.withStock) {
    // One scan of the retailer's own listings, kept only for keys the complete-pass collections hold.
    // Measured read-only on production: anubis (1.35 M listings) 6.7 M -> 0.6 M buffers; flipside
    // unchanged (~0.6 M; the planner picks a sequential scan for a retailer with 10% of all listings).
    // Runs only with --prefer-in-stock-feeds, once per plan TTL (6 h) per retailer.
    const member = new Set<string>();
    for (const ev of evidence) for (const k of ev.offerKeys) member.add(k);
    const { rows: stockRows } = await db.query<{ offer_key: string; in_stock: boolean }>(
      `SELECT l.offer_key, (l.is_active AND coalesce(l.latest_in_stock, false)) AS in_stock
       FROM listings l WHERE l.retailer_id = $1::bigint`,
      [retailerId],
    );
    for (const r of stockRows) if (member.has(r.offer_key)) stock.set(r.offer_key, r.in_stock);
  }
  return { evidence, stock, keysRead };
}

export interface StoredCoveragePlanSummary {
  planned: boolean;
  algorithm: SelectionAlgorithm;
  pagesAll: number;
  pagesPerInterval: number;
  deferred: number;
  reconcile: number;
  inStockFeeds: number;
  uniqueKeys: number;
  keysRead: number;
  durationMs: number;
}

/** Deferral end for one decision, anchored on the collection's last pass start. */
export function deferralEnd(
  decision: CollectionPlan["entries"][number]["decision"],
  sf: Pick<CatalogSubfeedCheckpoint, "scanStartedAt" | "lastSyncedAt">,
  options: Pick<CollectionCoverageOptions, "revalidateHours" | "reconcileHours">,
): Date | null {
  const anchor = sf.scanStartedAt ?? sf.lastSyncedAt;
  if (!anchor) return null;
  if (decision === "DEFER_REDUNDANT") {
    return new Date(anchor.getTime() + (options.revalidateHours ?? DEFAULT_COVERAGE_REVALIDATE_HOURS) * 3_600_000);
  }
  if (decision === "RECONCILE") {
    return new Date(anchor.getTime() + (options.reconcileHours ?? DEFAULT_COVERAGE_RECONCILE_HOURS) * 3_600_000);
  }
  return null;
}

/**
 * Recomputes and stores the coverage plan for one retailer when any of its sub-feeds has no plan
 * or its plan is older than planTtlHours. Returns null when the stored plan is still current.
 */
export async function planRetailerCollectionCoverage(
  db: QueryExecutor,
  retailerId: string,
  subfeeds: readonly CatalogSubfeedCheckpoint[],
  options: CollectionCoverageOptions & { schedulable: (sf: CatalogSubfeedCheckpoint) => boolean; now?: Date },
): Promise<StoredCoveragePlanSummary | null> {
  const now = options.now ?? new Date();
  const ttlMs = (options.planTtlHours ?? DEFAULT_COVERAGE_PLAN_TTL_HOURS) * 3_600_000;
  const { rows: stamps } = await db.query<{ stale: boolean }>(
    `SELECT bool_or(coverage_planned_at IS NULL OR coverage_planned_at <= $2::timestamptz - make_interval(secs => $3::double precision)) AS stale
     FROM catalog_subfeed_checkpoints WHERE retailer_id = $1::bigint`,
    [retailerId, now, ttlMs / 1000],
  );
  if (!stamps[0]?.stale) return null;

  const started = Date.now();
  const algorithm = options.algorithm ?? "GREEDY_PER_PAGE";
  const loaded = await loadCollectionEvidence(db, retailerId, subfeeds, {
    schedulable: options.schedulable,
    withStock: Boolean(options.preferInStock),
  });
  const plan = planCollectionCoverage(loaded.evidence, {
    algorithm,
    preferInStock: Boolean(options.preferInStock),
    stockOf: key => loaded.stock.get(key),
  });
  const byId = new Map(subfeeds.map(sf => [sf.id, sf]));
  const ids: string[] = [];
  const decisions: string[] = [];
  const until: Array<Date | null> = [];
  const reasons: string[] = [];
  for (const e of plan.entries) {
    const sf = byId.get(e.id);
    if (!sf) continue;
    const end = deferralEnd(e.decision, sf, options);
    ids.push(e.id);
    // A deferral needs an anchor; without one the collection is simply refreshed.
    decisions.push(end === null && (e.decision === "DEFER_REDUNDANT" || e.decision === "RECONCILE") ? "REFRESH" : e.decision);
    until.push(end);
    reasons.push(e.lowYield ? `${e.reason}; low yield (${e.marginalKeys} exclusive offers)` : e.reason);
  }
  // Unavailable sub-feeds are not in the plan: clear any earlier decision so nothing stale lingers.
  await db.query(
    `UPDATE catalog_subfeed_checkpoints sf
     SET coverage_decision = d.decision, coverage_deferred_until = d.until,
         coverage_reason = d.reason, coverage_planned_at = $6::timestamptz
     FROM unnest($2::bigint[], $3::text[], $4::timestamptz[], $5::text[]) AS d(id, decision, until, reason)
     WHERE sf.retailer_id = $1::bigint AND sf.id = d.id`,
    [retailerId, ids, decisions, until, reasons, now],
  );
  await db.query(
    `UPDATE catalog_subfeed_checkpoints
     SET coverage_decision = NULL, coverage_deferred_until = NULL, coverage_reason = NULL, coverage_planned_at = $3::timestamptz
     WHERE retailer_id = $1::bigint AND NOT (id = ANY($2::bigint[]))`,
    [retailerId, ids, now],
  );
  return {
    planned: true,
    algorithm,
    pagesAll: plan.pagesAll,
    pagesPerInterval: plan.pagesPerInterval,
    deferred: decisions.filter(d => d === "DEFER_REDUNDANT").length,
    reconcile: decisions.filter(d => d === "RECONCILE").length,
    inStockFeeds: decisions.filter(d => d === "REFRESH_IN_STOCK").length,
    uniqueKeys: plan.uniqueKeys,
    keysRead: loaded.keysRead,
    durationMs: Date.now() - started,
  };
}

/** Stored deferral ends per sub-feed id (only future ones matter to the caller). */
export async function loadCoverageDeferrals(db: QueryExecutor, retailerId: string): Promise<Map<string, Date>> {
  const { rows } = await db.query<{ id: string; until: Date }>(
    `SELECT id::text AS id, coverage_deferred_until AS until
     FROM catalog_subfeed_checkpoints
     WHERE retailer_id = $1::bigint AND coverage_deferred_until IS NOT NULL
       AND coverage_decision IN ('DEFER_REDUNDANT', 'RECONCILE')`,
    [retailerId],
  );
  return new Map(rows.map(r => [r.id, r.until]));
}
