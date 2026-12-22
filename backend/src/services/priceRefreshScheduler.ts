import pg from "pg";
import { JsonLdSitemapAdapter } from "../ingestion/jsonLdSitemapAdapter.js";
import {
  isIndexableDiscoveryStatus,
  type PlatformType,
} from "../ingestion/platformDetector.js";
import type { RetailerDirectoryEntry } from "../ingestion/retailerDirectory.js";
import { RESPONSE_SIZE_PAGE_LADDER, SHOPIFY_STEP_DOWN_PAGE_SIZE, ShopifyAdapter } from "../ingestion/shopifyAdapter.js";
import {
  runRetailerCatalogIngestion,
  runShopifyCollectionSubfeedsIngestion,
  type CatalogRunOutcome,
} from "../ingestion/tcgCatalogRunner.js";
import {
  PoliteHttpClient,
  RecoveryProbeBudget,
  RequestBudget,
  runWithBoundedConcurrency,
  type HttpRequestObservation,
  type TcgHttpErrorCode,
} from "../ingestion/tcgHttpClient.js";
import {
  claimNextScrapeJob,
  completeScrapeJob,
  createScrapeJob,
  DuplicateScrapeJobError,
  failScrapeJobTerminal,
  failScrapeJobWithDelay,
  recoverExpiredScrapeJobs,
  renewScrapeJobLease,
  type ScrapeJob,
} from "../repositories/scrapeJobRepository.js";
import type { DatabaseExecutor, QueryExecutor } from "../repositories/productRepository.js";
import {
  applyMarketPolicy,
  DEFAULT_MARKET_POLICY_MODE,
  DEFAULT_NON_TARGET_MIN_GAP_MINUTES,
  isTargetMarket,
  loadLastNonTargetJobAt,
  nonTargetSlotOpen,
  type MarketPolicyMode,
  type MarketPolicyOptions,
} from "./marketRefreshPolicy.js";
import type { CachedRetailerDiscovery } from "./tcgPersistenceService.js";
import type { CollectionCoverageOptions } from "./collectionCoverageService.js";
import {
  orderDueByDeadline,
  subfeedLeadSql,
  type RetailerDeadlinePressure,
} from "./refreshPriority.js";

export const DEFAULT_REFRESH_INTERVAL_HOURS = 24;
export const MIN_CONSERVATIVE_REFRESH_HOURS = 12;
export const DEFAULT_LEASE_SECONDS = 120;
export const DEFAULT_ACCESS_DENIAL_PAUSE_HOURS = 24;
export const DEFAULT_RETRY_BASE_SECONDS = 30;
export const DEFAULT_RETRY_MAX_SECONDS = 3600;

/** First pause after a retailer answers HTTP 429; doubles per consecutive strike. */
export const DEFAULT_RATE_LIMIT_BASE_PAUSE_SECONDS = 600;
/** Longest computed per-retailer pause (a longer Retry-After is still honoured, up to a day). */
export const DEFAULT_RATE_LIMIT_MAX_PAUSE_SECONDS = 6 * 3600;
/** Upper bound on an honoured Retry-After, against malformed or hostile values. */
export const MAX_HONOURED_RETRY_AFTER_SECONDS = 24 * 3600;
/** Distinct retailers on one platform throttled within the window that trigger a platform cooldown. */
export const DEFAULT_PLATFORM_THROTTLE_MIN_RETAILERS = 3;
export const DEFAULT_PLATFORM_THROTTLE_WINDOW_SECONDS = 600;
export const DEFAULT_PLATFORM_COOLDOWN_BASE_SECONDS = 900;
export const DEFAULT_PLATFORM_COOLDOWN_MAX_SECONDS = 2 * 3600;
/** A platform cooldown triggered within this long after the previous one ended escalates. */
export const PLATFORM_COOLDOWN_STRIKE_RESET_HOURS = 2;
/** Rate-limit evidence older than this is pruned. */
export const RATE_LIMIT_EVENT_RETENTION_DAYS = 30;
/**
 * Request budget of a recovery probe: exactly one catalog request, plus robots.txt only when it is
 * not cached (enforced per request kind by RecoveryProbeBudget). After a platform cooldown ends, a
 * single probe decides whether the platform has recovered, instead of releasing every due retailer at
 * once (which re-triggered the cooldown with a burst).
 */
export const RECOVERY_PROBE_REQUEST_BUDGET = 2;

/** Advisory-lock key text for a platform's recovery-probe slot (shared by every worker process). */
export function recoveryProbeLockKey(platform: string): string {
  return `pricelens:recovery-probe:${platform}`;
}

export type RecoveryProbeOutcome =
  /** A catalog request succeeded without HTTP 429: recovery recorded. */
  | "RECOVERED"
  /** The probe was throttled: the platform cooldown restarted with escalation. */
  | "STILL_THROTTLED"
  /** No catalog response either way (network error, access denial, no request): probe again later. */
  | "INCONCLUSIVE"
  /** Another worker process holds this platform's probe slot: nothing sent. */
  | "SLOT_TAKEN"
  /** Under the lock the platform was no longer awaiting recovery (another probe finished): nothing sent. */
  | "ALREADY_RESOLVED";

/** What kind of request a URL is, for request accounting. */
export type RequestRoute =
  | "robots" | "catalog_page" | "collection_discovery" | "shop_metadata" | "product_page" | "sitemap" | "other";

export function classifyRequestRoute(rawUrl: string): RequestRoute {
  let path: string;
  try {
    path = new URL(rawUrl).pathname.toLowerCase();
  } catch {
    return "other";
  }
  if (path === "/robots.txt") return "robots";
  if (path === "/collections.json") return "collection_discovery";
  if (path === "/meta.json") return "shop_metadata";
  if (path.endsWith("/products.json")) return "catalog_page";
  if (/^\/products\/[^/]+(\.json|\.js)?$/.test(path)) return "product_page";
  if (path.includes("sitemap") || path.endsWith(".xml") || path.endsWith(".php")) return "sitemap";
  return "other";
}

/** Per "platform:route" request counters for one cycle. */
export interface RequestRouteStats {
  requests: number;
  ok: number;
  notModified: number;
  rateLimited: number;
  failed: number;
  bytes: number;
  totalMs: number;
}

/** One request as reported to an operator log (no headers or bodies). */
export interface RefreshRequestEvent extends HttpRequestObservation {
  platform: string;
  retailerSlug: string;
  route: RequestRoute;
  recoveryProbe: boolean;
}

/** The scheduler's HTTP client. Reusing one across daemon cycles keeps robots.txt and host pacing state. */
export function createRefreshHttpClient(options: { retryJitterRatio?: number; random?: () => number } = {}): PoliteHttpClient {
  return new PoliteHttpClient({
    minHostDelayMs: 1_000,
    maxConcurrentPerHost: 1,
    maxRetries: 2,
    retryJitterRatio: options.retryJitterRatio ?? 0.25,
    random: options.random ?? Math.random,
  });
}

export interface RetailerRefreshCandidate {
  retailerId: string;
  /** ISO country of the retailer (null when unverified). */
  countryCode?: string | null;
  name: string;
  slug: string;
  baseUrl: string | null;
  catalogUrl: string | null;
  exactProductUrl: string | null;
  feedUrl: string | null;
  platform: PlatformType;
  discoveryStatus: string;
  discoveryEndpoint: string | null;
  discoveryCurrency: string | null;
  discoveryReason: string | null;
  preferredPageSize: number | null;
  /** Largest page size the catalog endpoint served within the response size limit (learned). */
  maxResponsePageSize: number | null;
  retailerLifecycleStatus: string;
  refreshIntervalHours: number;
  lastRefreshedAt: Date | null;
  nextRefreshAt: Date | null;
  refreshPausedUntil: Date | null;
  /** Persisted HTTP 429 pause: no request to this retailer before this moment. */
  rateLimitedUntil: Date | null;
  /** Consecutive HTTP 429 outcomes since the last successful refresh. */
  rateLimitStrikes: number;
  consecutiveFailures: number;
  refreshMaxRequests: number | null;
  refreshMaxConcurrency: number;
  paginationLimitReached: boolean;
  hasDueSubfeeds: boolean;
  hasRunningJob: boolean;
  pendingJobId: string | null;
  pendingJobScheduledAt: Date | null;
  pendingJobNextAttemptAt: Date | null;
  /** Stale, in-stock, priced US listings (the planner's demand estimate). */
  staleInStockDemand: number;
  /** Of those, cards another US retailer also sells (comparison value). */
  staleComparableDemand: number;
}

export interface RefreshPlanEntry {
  retailerId: string;
  slug: string;
  name: string;
  targetUrl: string | null;
  action: "ENQUEUE" | "RECLAIM_PENDING" | "SKIP_PAUSED" | "SKIP_NOT_DUE" | "SKIP_ACTIVE_JOB" | "SKIP_NOT_INDEXABLE" | "SKIP_MARKET_POLICY";
  reason: string;
  refreshIntervalHours: number;
  nextRefreshAt: string | null;
}

export interface RetailerRefreshExecutionResult {
  retailerId: string;
  slug: string;
  jobId: string | null;
  status: "SUCCEEDED" | "PARTIAL" | "RATE_LIMITED" | "PAUSED_ACCESS_DENIED" | "RETRY_SCHEDULED" | "FAILED" | "DRY_RUN";
  pagesFetched: number;
  notModifiedPages: number;
  requestsSent: number;
  http304Count: number;
  failedRequests: number;
  offersProcessed: number;
  priceHistoryWritten: number;
  unchangedSnapshotsSkipped: number;
  /** Listings moved from stale (or never checked) to fresh by this job. */
  listingsNewlyFresh?: number;
  delistedCount: number;
  retryDelaySeconds: number | null;
  pausedUntil: string | null;
  errorCode: TcgHttpErrorCode | null;
  errorMessage: string | null;
}

export interface PriceRefreshCycleSummary {
  dryRun: boolean;
  aborted: boolean;
  recoveredExpiredJobs: number;
  plannedCount: number;
  /** Retailers due this cycle before the maxRetailers cut-off; above plannedCount means a backlog. */
  dueRetailersTotal: number;
  enqueuedJobs: number;
  reclaimedPendingJobs: number;
  duplicateJobsPrevented: number;
  processedJobs: number;
  succeededJobs: number;
  partialJobs: number;
  rateLimitedJobs: number;
  pausedRetailers: number;
  retriedJobs: number;
  failedJobs: number;
  /** Selected jobs left untouched because a platform-wide rate-limit cooldown began mid-cycle. */
  deferredByCooldown: number;
  /** Due retailers recovering from HTTP 429 that were held back so they cannot crowd out others. */
  rateLimitedRetailersHeldBack: number;
  /** Platform cooldowns active at the end of the cycle (platform -> until, ISO). */
  platformCooldowns: Record<string, string>;
  /** Jobs already running whose remaining requests were cancelled because their platform entered a cooldown. */
  stoppedByCooldown: number;
  /** Due retailers held back because their platform is waiting for a single recovery probe. */
  deferredForRecoveryProbe: number;
  /** Market policy applied to this cycle (explicit retailer filters bypass it: "ALL"). */
  marketPolicyMode?: MarketPolicyMode;
  /** Due non-target retailers held back by the market policy. */
  nonTargetDeferred?: number;
  /** Non-target retailer granted the shared slot this cycle. */
  nonTargetGranted?: string | null;
  /** Recovery probes sent this cycle (at most one per platform) and what they showed. */
  recoveryProbes: Array<{ platform: string; slug: string; outcome: RecoveryProbeOutcome }>;
  /** Requests sent this cycle, keyed "platform:route". */
  requestStats: Record<string, RequestRouteStats>;
  /** P1: ordering used for this cycle ("P0" unless deadline scheduling is enabled). */
  schedulingMode: "P0" | "DEADLINE";
  /** P1: coverage plans recomputed and due collections deferred by stored coverage decisions. */
  coveragePlansRecomputed: number;
  coverageDeferredCollections: number;
  /** Offers returned by more than one collection of the same retailer run (overlap measurement). */
  crossCollectionRepeats?: number;
  /** Identical cross-collection repeats whose redundant listing upsert was skipped. */
  repeatWritesSkipped?: number;
  plan: RefreshPlanEntry[];
  results: RetailerRefreshExecutionResult[];
}

export interface PriceRefreshSchedulerOptions {
  pool: pg.Pool;
  httpClient?: PoliteHttpClient;
  workerId?: string;
  dryRun?: boolean;
  force?: boolean;
  retailerSlug?: string;
  retailerSlugs?: string[];
  retailerId?: string;
  maxRetailers?: number;
  concurrency?: number;
  maxPagesPerRetailer?: number;
  defaultPageSize?: number;
  defaultRefreshIntervalHours?: number;
  defaultMaxRequestsPerRetailer?: number;
  enableShopifySubfeeds?: boolean;
  leaseSeconds?: number;
  accessDenialPauseHours?: number;
  retryBaseSeconds?: number;
  retryMaxSeconds?: number;
  retryJitterRatio?: number;
  rateLimitBasePauseSeconds?: number;
  rateLimitMaxPauseSeconds?: number;
  platformThrottleMinRetailers?: number;
  platformThrottleWindowSeconds?: number;
  platformCooldownBaseSeconds?: number;
  platformCooldownMaxSeconds?: number;
  /** At most this many retailers still recovering from HTTP 429 per cycle (default: maxRetailers / 4, at least 1). */
  maxRateLimitedRetailersPerCycle?: number;
  /**
   * Legacy switch: equivalent to marketPolicy.mode "ALL" (no market gating). Kept for operators;
   * an explicit marketPolicy takes precedence. An explicit retailer filter always applies.
   */
  includeNonUsRetailers?: boolean;
  /**
   * Explicit target-market policy (default TARGET_FIRST): US/USD retailers fill each cycle and
   * non-target retailers share one slot at most every nonTargetMinGapMinutes. See marketRefreshPolicy.ts.
   */
  marketPolicy?: MarketPolicyOptions;
  /** Receives every request sent (for an operator request log). Errors thrown here are ignored. */
  onRequest?: (event: RefreshRequestEvent) => void;
  /**
   * P1, experimental and off by default: plan which Shopify collections to fetch from stored offer
   * evidence, deferring redundant collections until revalidation (migration 018 required).
   */
  collectionCoverage?: CollectionCoverageOptions;
  /** P1, experimental: "DEADLINE" orders retailers and collections by freshness deadlines. Default "P0". */
  schedulingMode?: "P0" | "DEADLINE";
  /**
   * P1 (default 0 = off, P0 behaviour): reuse the candidate ordering summary (stale in-stock demand,
   * competing listings, 7-day price changes) for this many seconds instead of rescanning listings and
   * price_history every cycle. Due-ness, eligibility and cooldowns are always read fresh.
   */
  demandSummaryTtlSeconds?: number;
  deadline?: DeadlineSchedulingOptions;
  random?: () => number;
  now?: () => Date;
  signal?: AbortSignal;
}

export interface DeadlineSchedulingOptions {
  /** Listings crossing the 24-hour line within this many hours count as expiring (default 6). */
  horizonHours?: number;
  /** One selection slot in this many is a fairness slot (default 2). */
  fairnessEvery?: number;
  /** Completed collections become due this many minutes early, per collection (default 30..150). */
  leadMinMinutes?: number;
  leadMaxMinutes?: number;
  /** Reuse the per-retailer pressure summary for this long (default 600 s). */
  pressureTtlSeconds?: number;
  /** Fairness-slot rotation counter (default: the minute number, so slots rotate every cycle). */
  rotation?: number;
}

export const DEFAULT_DEADLINE_HORIZON_HOURS = 6;
export const DEFAULT_DEADLINE_LEAD_MIN_MINUTES = 30;
export const DEFAULT_DEADLINE_LEAD_MAX_MINUTES = 150;
export const DEFAULT_PRESSURE_TTL_SECONDS = 600;

const pressureCache = new WeakMap<object, { at: number; horizonHours: number; byRetailer: Map<string, RetailerDeadlinePressure> }>();

/**
 * Per-retailer deadline pressure over the official freshness population (active US retailers,
 * active USD listings): stale listings and listings expiring within the horizon. One grouped scan,
 * cached for ttlSeconds per pool, so it does not run every cycle. Exact counts: the cache only
 * changes when they are recomputed, never what they mean.
 */
export async function loadRetailerDeadlinePressure(
  db: QueryExecutor & object,
  options: { horizonHours?: number; ttlSeconds?: number; nowMs?: number } = {},
): Promise<{ byRetailer: Map<string, RetailerDeadlinePressure>; cached: boolean }> {
  const horizonHours = options.horizonHours ?? DEFAULT_DEADLINE_HORIZON_HOURS;
  const ttlMs = (options.ttlSeconds ?? DEFAULT_PRESSURE_TTL_SECONDS) * 1000;
  const nowMs = options.nowMs ?? Date.now();
  const hit = pressureCache.get(db);
  if (hit && hit.horizonHours === horizonHours && nowMs - hit.at < ttlMs) return { byRetailer: hit.byRetailer, cached: true };
  const { rows } = await db.query<{ retailer_id: string; total: number; stale: number; stale_in_stock: number; expiring: number }>(
    `SELECT l.retailer_id::text AS retailer_id, count(*)::int AS total,
            count(*) FILTER (WHERE l.last_checked_at IS NULL OR l.last_checked_at < now() - interval '24 hours')::int AS stale,
            count(*) FILTER (WHERE (l.last_checked_at IS NULL OR l.last_checked_at < now() - interval '24 hours')
                               AND l.latest_in_stock)::int AS stale_in_stock,
            count(*) FILTER (WHERE l.last_checked_at >= now() - interval '24 hours'
                               AND l.last_checked_at < now() - make_interval(hours => 24) + make_interval(secs => $1::double precision))::int AS expiring
     FROM listings l JOIN retailers r ON r.id = l.retailer_id
     WHERE r.is_active AND r.country_code = 'US' AND l.is_active AND l.latest_currency = 'USD'
     GROUP BY l.retailer_id`,
    [horizonHours * 3600],
  );
  const byRetailer = new Map(rows.map(r => [r.retailer_id, {
    retailerId: r.retailer_id,
    staleListings: r.stale,
    staleInStock: r.stale_in_stock,
    expiringSoon: r.expiring,
    staleComparable: 0,
    totalListings: r.total,
  }]));
  pressureCache.set(db, { at: nowMs, horizonHours, byRetailer });
  return { byRetailer, cached: false };
}

export interface RetailerRefreshPolicyUpdate {
  refreshIntervalHours?: number;
  refreshMaxRequests?: number | null;
  refreshMaxConcurrency?: number;
  clearPause?: boolean;
}

/**
 * Page size for a scheduled refresh. Only the adapter's step-down size is a learned retailer limit;
 * smaller stored values came from operator flags or sitemap URL budgets and would otherwise shrink
 * every later scan (36 Shopify retailers were stuck at 20 products per request).
 */
export function effectiveRefreshPageSize(
  storedPageSize: number | null,
  defaultPageSize: number,
  maxResponsePageSize: number | null = null,
): number {
  const legacyStepDown = storedPageSize === SHOPIFY_STEP_DOWN_PAGE_SIZE ? storedPageSize : null;
  // A checkpoint already shrunk by the response size ladder keeps its size so the scan resumes at
  // the same product offset instead of restarting (and failing again) at the default size.
  const ladderCheckpoint =
    storedPageSize !== null && maxResponsePageSize !== null && storedPageSize <= maxResponsePageSize &&
    RESPONSE_SIZE_PAGE_LADDER.includes(storedPageSize)
      ? storedPageSize
      : null;
  return Math.max(1, Math.min(
    defaultPageSize,
    legacyStepDown ?? defaultPageSize,
    maxResponsePageSize ?? defaultPageSize,
    ladderCheckpoint ?? defaultPageSize,
  ));
}

/** Pause after a feed is too large even at the minimum page size: 24 h, doubling, capped at 7 days. */
export function responseTooLargePauseHours(consecutiveFailures: number): number {
  return Math.min(168, 24 * 2 ** Math.min(3, Math.max(0, consecutiveFailures)));
}

/**
 * Pause after an HTTP 429: bounded exponential backoff with ±20% jitter on the strike count, never
 * shorter than the server's Retry-After (honoured up to MAX_HONOURED_RETRY_AFTER_SECONDS).
 */
export function computeRateLimitPauseSeconds(
  strike: number,
  retryAfterSeconds: number | null,
  baseSeconds = DEFAULT_RATE_LIMIT_BASE_PAUSE_SECONDS,
  maxSeconds = DEFAULT_RATE_LIMIT_MAX_PAUSE_SECONDS,
  randomFn: () => number = Math.random,
): number {
  const safeStrike = Math.max(1, Math.floor(strike));
  const exp = Math.min(maxSeconds, baseSeconds * 2 ** Math.min(16, safeStrike - 1));
  const jittered = Math.max(1, Math.min(maxSeconds, Math.round(exp * (0.8 + 0.4 * randomFn()))));
  const honoured = retryAfterSeconds !== null && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
    ? Math.min(MAX_HONOURED_RETRY_AFTER_SECONDS, Math.ceil(retryAfterSeconds))
    : 0;
  return Math.max(jittered, honoured);
}

/**
 * The retailers a cycle works on: due entries in planner order, but at most maxRecovering of them may
 * still be recovering from HTTP 429, so throttled retailers probing for recovery cannot take every
 * slot from retailers that are answering normally.
 */
export function selectCycleEntries(
  dueEntries: readonly RefreshPlanEntry[],
  candidateById: ReadonlyMap<string, Pick<RetailerRefreshCandidate, "rateLimitStrikes">>,
  maxRetailers: number,
  maxRecovering: number,
): { selected: RefreshPlanEntry[]; heldBack: number } {
  const selected: RefreshPlanEntry[] = [];
  let recovering = 0;
  let heldBack = 0;
  for (const entry of dueEntries) {
    if (selected.length >= maxRetailers) break;
    const isRecovering = (candidateById.get(entry.retailerId)?.rateLimitStrikes ?? 0) > 0;
    if (isRecovering && recovering >= maxRecovering) {
      heldBack++;
      continue;
    }
    if (isRecovering) recovering++;
    selected.push(entry);
  }
  return { selected, heldBack };
}

export function computeJitteredBackoffSeconds(
  attemptCount: number,
  baseSeconds = DEFAULT_RETRY_BASE_SECONDS,
  maxSeconds = DEFAULT_RETRY_MAX_SECONDS,
  jitterRatio = 0.25,
  randomFn: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, attemptCount);
  const clampedRatio = Math.min(1, Math.max(0, jitterRatio));
  const expSeconds = Math.min(maxSeconds, baseSeconds * 2 ** Math.min(10, safeAttempt - 1));
  const span = expSeconds * clampedRatio;
  const jittered = expSeconds - span + randomFn() * 2 * span;
  return Math.max(1, Math.min(maxSeconds, Math.round(jittered)));
}

export async function configureRetailerRefreshPolicy(
  retailerId: string,
  policy: RetailerRefreshPolicyUpdate,
  client: DatabaseExecutor,
): Promise<void> {
  const db: QueryExecutor = client;
  const sets: string[] = [];
  const params: unknown[] = [retailerId];

  if (policy.refreshIntervalHours !== undefined) {
    if (!Number.isInteger(policy.refreshIntervalHours) || policy.refreshIntervalHours < 1 || policy.refreshIntervalHours > 720) {
      throw new RangeError("refreshIntervalHours must be an integer between 1 and 720");
    }
    params.push(policy.refreshIntervalHours);
    sets.push(`refresh_interval_hours = $${params.length}::int`);
  }
  if (policy.refreshMaxRequests !== undefined) {
    if (policy.refreshMaxRequests !== null && (!Number.isInteger(policy.refreshMaxRequests) || policy.refreshMaxRequests < 1)) {
      throw new RangeError("refreshMaxRequests must be a positive integer or null");
    }
    params.push(policy.refreshMaxRequests);
    sets.push(`refresh_max_requests = $${params.length}::int`);
  }
  if (policy.refreshMaxConcurrency !== undefined) {
    if (!Number.isInteger(policy.refreshMaxConcurrency) || policy.refreshMaxConcurrency < 1 || policy.refreshMaxConcurrency > 4) {
      throw new RangeError("refreshMaxConcurrency must be an integer between 1 and 4");
    }
    params.push(policy.refreshMaxConcurrency);
    sets.push(`refresh_max_concurrency = $${params.length}::int`);
  }
  if (policy.clearPause) {
    sets.push(`refresh_paused_until = NULL`, `consecutive_failures = 0`, `last_refresh_error = NULL`);
  }

  if (sets.length === 0) return;
  sets.push(`updated_at = clock_timestamp()`);

  await db.query(
    `UPDATE retailers SET ${sets.join(", ")} WHERE id = $1::bigint`,
    params,
  );
}

/**
 * SUBFEED_DUE_SQL with the P1 options. honourCoverage: a stored coverage deferral (redundant or
 * reconciling collection) keeps the sub-feed not due until it passes. lead: completed passes become
 * due a per-collection lead before their deadline (refreshPriority.subfeedLeadMs).
 */
export function subfeedDueSql(options: { honourCoverage?: boolean; lead?: { minMinutes: number; maxMinutes: number } } = {}): string {
  const dueAt = options.lead
    ? `now() + ${subfeedLeadSql("sf.id", options.lead.minMinutes, options.lead.maxMinutes)}`
    : "now()";
  const core = SUBFEED_DUE_CORE_SQL.replaceAll("__DUE_AT__", dueAt);
  if (!options.honourCoverage) return core;
  return `(${core} AND (sf.coverage_deferred_until IS NULL OR sf.coverage_deferred_until <= now()
    OR sf.coverage_decision IS NULL OR sf.coverage_decision NOT IN ('DEFER_REDUNDANT', 'RECONCILE')))`;
}

const SUBFEED_DUE_CORE_SQL = `(
  CASE
    WHEN sf.scan_status = 'BLOCKED' THEN FALSE
    WHEN sf.scan_status = 'INTERRUPTED' THEN CASE
      WHEN coalesce(sf.last_error, '') LIKE 'RESPONSE_TOO_LARGE_AT_MINIMUM_PAGE_SIZE%'
        THEN coalesce(sf.updated_at, '-infinity') <= now() - interval '24 hours'
      -- Shopify's depth limit: a complete capped pass, due one interval after the pass started.
      WHEN coalesce(sf.last_error, '') ~ '^HTTP 400\\M' AND sf.next_cursor IS NULL
           AND sf.next_page > floor(25000.0 / greatest(sf.page_size, 1))
        THEN coalesce(sf.scan_started_at, sf.last_synced_at, '-infinity') <= __DUE_AT__ - (r.refresh_interval_hours * interval '1 hour')
      -- Any other HTTP 400: retried once per interval.
      WHEN coalesce(sf.last_error, '') ~ '^HTTP 400\\M'
        THEN coalesce(sf.updated_at, '-infinity') <= now() - (r.refresh_interval_hours * interval '1 hour')
      ELSE TRUE
    END
    WHEN sf.scan_status IN ('EXHAUSTED', 'EMPTY')
      THEN coalesce(sf.scan_started_at, sf.last_synced_at, '-infinity') <= __DUE_AT__ - (r.refresh_interval_hours * interval '1 hour')
    ELSE TRUE
  END)`;

/**
 * SQL form of subfeedDeadlineMs(sf) <= now for a catalog_subfeed_checkpoints row `sf` joined to its
 * retailer `r`. Keep in step with tcgCatalogRunner.subfeedDeadlineMs (a parity test checks both).
 */
export const SUBFEED_DUE_SQL = subfeedDueSql();

/**
 * Per-retailer ordering inputs of the candidate query: stale in-stock TCG listings ("stock"), the
 * subset also stale at another retailer ("competing"), and listings whose price changed in 7 days.
 * Computing them scans listings and price_history (about 10 s on production, every cycle).
 */
const DEMAND_CTES = `stale AS MATERIALIZED (
       SELECT l.retailer_id, l.variant_id, l.card_condition, l.is_graded, l.grading_company, l.grade
       FROM listings l JOIN scope r ON r.id = l.retailer_id
       WHERE r.country_code = 'US' AND l.listing_domain = 'TCG' AND l.is_active
         AND l.latest_currency = 'USD' AND l.latest_in_stock AND l.latest_price_cents > 0
         AND coalesce(l.available_quantity, 1) > 0
         AND (l.last_checked_at IS NULL OR l.last_checked_at < now() - interval '24 hours')
     ), overlap AS (
       SELECT variant_id, card_condition, is_graded, grading_company, grade
       FROM stale WHERE variant_id IS NOT NULL GROUP BY 1,2,3,4,5
       HAVING count(DISTINCT retailer_id) > 1
     ), demand AS (
       SELECT s.retailer_id, count(*) stock, count(o.variant_id) competing
       FROM stale s LEFT JOIN overlap o ON o.variant_id = s.variant_id
         AND o.card_condition IS NOT DISTINCT FROM s.card_condition AND o.is_graded = s.is_graded
         AND o.grading_company IS NOT DISTINCT FROM s.grading_company AND o.grade IS NOT DISTINCT FROM s.grade
       GROUP BY s.retailer_id
     ), changes AS (
       SELECT retailer_id, count(*) changed FROM (
         SELECT ph.retailer_id, ph.listing_id FROM price_history ph JOIN scope r ON r.id=ph.retailer_id
         WHERE r.country_code='US' AND ph.currency='USD' AND ph.observed_at >= now()-interval '7 days'
         GROUP BY ph.retailer_id, ph.listing_id HAVING min(ph.price_cents) < max(ph.price_cents)
       ) changed_listings GROUP BY retailer_id
     )`;

/** The same demand/changes CTE names, read from four array parameters starting at $(first+1). */
const DEMAND_FROM_PARAMS_CTES = (first: number) => `demand_in AS MATERIALIZED (
       SELECT * FROM unnest($${first + 1}::bigint[], $${first + 2}::int[], $${first + 3}::int[], $${first + 4}::int[])
         AS x(retailer_id, stock, competing, changed)
     ), demand AS (
       SELECT retailer_id, stock, competing FROM demand_in WHERE stock > 0
     ), changes AS (
       SELECT retailer_id, changed FROM demand_in WHERE changed > 0
     )`;

export interface RetailerDemand { stock: number; competing: number; changed: number }

const demandCache = new WeakMap<object, { at: number; byRetailer: Map<string, RetailerDemand> }>();

/**
 * The demand inputs for all active retailers, computed with the candidate query's own CTEs (scope:
 * every active retailer; the CTEs themselves keep only US retailers), cached per pool for ttlSeconds.
 * Identical to the inline computation for an unfiltered (daemon) candidate load when fresh; when
 * cached, the ordering tie-breaks are at most ttlSeconds old. Eligibility and due-ness are never cached.
 */
export async function loadRetailerDemandSummary(
  db: QueryExecutor & object,
  options: { ttlSeconds: number; nowMs?: number },
): Promise<{ byRetailer: Map<string, RetailerDemand>; cached: boolean }> {
  const nowMs = options.nowMs ?? Date.now();
  const hit = demandCache.get(db);
  if (hit && nowMs - hit.at < options.ttlSeconds * 1000) return { byRetailer: hit.byRetailer, cached: true };
  const { rows } = await db.query<{ retailer_id: string; stock: number; competing: number; changed: number }>(
    `WITH scope AS MATERIALIZED (SELECT r.* FROM retailers r WHERE r.is_active = TRUE), ${DEMAND_CTES}
     SELECT r.id::text AS retailer_id, coalesce(d.stock, 0)::int AS stock, coalesce(d.competing, 0)::int AS competing,
            coalesce(ch.changed, 0)::int AS changed
     FROM scope r LEFT JOIN demand d ON d.retailer_id = r.id LEFT JOIN changes ch ON ch.retailer_id = r.id
     WHERE d.retailer_id IS NOT NULL OR ch.retailer_id IS NOT NULL`,
  );
  const byRetailer = new Map(rows.map(r => [r.retailer_id, { stock: r.stock, competing: r.competing, changed: r.changed }]));
  demandCache.set(db, { at: nowMs, byRetailer });
  return { byRetailer, cached: false };
}

export async function loadRetailerRefreshCandidates(
  db: QueryExecutor,
  filter: {
    retailerId?: string | undefined;
    retailerSlug?: string | undefined;
    retailerSlugs?: readonly string[] | undefined;
    /** Only US retailers (the target market and the freshness denominator). */
    usOnly?: boolean | undefined;
    /** P1 options for deciding whether a retailer has due collections (default: P0 rule). */
    subfeedDue?: Parameters<typeof subfeedDueSql>[0];
    /** Precomputed demand summary (P1, optional). Omitted: computed inline, as in P0. */
    demand?: ReadonlyMap<string, RetailerDemand> | undefined;
  } = {},
): Promise<RetailerRefreshCandidate[]> {
  const conditions: string[] = [`r.is_active = TRUE`];
  if (filter.usOnly) conditions.push(`r.country_code = 'US'`);
  const params: unknown[] = [];

  if (filter.retailerId !== undefined) {
    params.push(filter.retailerId);
    conditions.push(`r.id = $${params.length}::bigint`);
  }
  if (filter.retailerSlug !== undefined) {
    params.push(filter.retailerSlug.trim().toLowerCase());
    conditions.push(`r.slug = $${params.length}`);
  }
  if (filter.retailerSlugs !== undefined && filter.retailerSlugs.length > 0) {
    params.push(filter.retailerSlugs.map(s => s.trim().toLowerCase()));
    conditions.push(`r.slug = ANY($${params.length}::text[])`);
  }

  const hasSubfeedsTable = Boolean(
    (await db.query<{ ok: boolean }>(`SELECT to_regclass('catalog_subfeed_checkpoints') IS NOT NULL AS ok`)).rows[0]?.ok,
  );
  // A precomputed demand summary (see loadRetailerDemandSummary) replaces the listings and
  // price-history scans; it is passed as arrays, so the ORDER BY below is unchanged.
  const demand = filter.demand;
  if (demand) {
    const entries = [...demand.entries()];
    params.push(entries.map(([id]) => id), entries.map(([, d]) => d.stock), entries.map(([, d]) => d.competing), entries.map(([, d]) => d.changed));
  }
  const { rows } = await db.query<{
    retailer_id: string;
    name: string;
    slug: string;
    base_url: string | null;
    catalog_url: string | null;
    exact_product_url: string | null;
    feed_url: string | null;
    platform: PlatformType;
    discovery_status: string;
    discovery_endpoint: string | null;
    discovery_currency: string | null;
    country_code: string | null;
    discovery_reason: string | null;
    preferred_page_size: number | null;
    max_response_page_size: number | null;
    retailer_lifecycle_status: string;
    refresh_interval_hours: number;
    last_refreshed_at: Date | null;
    next_refresh_at: Date | null;
    refresh_paused_until: Date | null;
    rate_limited_until: Date | null;
    rate_limit_strikes: number;
    consecutive_failures: number;
    refresh_max_requests: number | null;
    refresh_max_concurrency: number;
    pagination_limit_reached: boolean;
    has_due_subfeeds: boolean;
    has_running_job: boolean;
    pending_job_id: string | null;
    pending_job_scheduled_at: Date | null;
    pending_job_next_attempt_at: Date | null;
    stale_stock: number;
    stale_competing: number;
  }>(
    `WITH scope AS MATERIALIZED (
       SELECT r.* FROM retailers r WHERE ${conditions.join(" AND ")}
     ), ${demand ? DEMAND_FROM_PARAMS_CTES(params.length - 4) : DEMAND_CTES} SELECT
       r.id::text AS retailer_id,
       r.name,
       r.slug,
       r.base_url,
       r.catalog_url,
       r.exact_product_url,
       r.feed_url,
       r.platform,
       r.discovery_status,
       r.discovery_endpoint,
       r.discovery_currency,
       r.country_code,
       r.discovery_reason,
       coalesce(c.page_size, r.preferred_page_size) AS preferred_page_size,
       r.max_response_page_size,
       coalesce(c.scan_status='INTERRUPTED' AND c.next_cursor IS NULL
         AND c.catalog_url LIKE '%products.json%' AND (c.next_page::bigint-1)*c.page_size >= 25000
         AND c.last_error LIKE 'HTTP 400%', false) AS pagination_limit_reached,
       ${hasSubfeedsTable
         ? `EXISTS (
             SELECT 1 FROM catalog_subfeed_checkpoints sf
             WHERE sf.retailer_id = r.id
               AND ${subfeedDueSql(filter.subfeedDue ?? {})}
           ) OR NOT EXISTS (SELECT 1 FROM catalog_subfeed_checkpoints sf WHERE sf.retailer_id = r.id)`
         : "FALSE"} AS has_due_subfeeds,
       r.retailer_lifecycle_status,
       r.refresh_interval_hours,
       r.last_refreshed_at,
       r.next_refresh_at,
       r.refresh_paused_until,
       r.rate_limited_until,
       r.rate_limit_strikes,
       r.consecutive_failures,
       r.refresh_max_requests,
       r.refresh_max_concurrency,
       EXISTS (
         SELECT 1 FROM scrape_jobs j
         WHERE j.retailer_id = r.id AND j.status = 'RUNNING'
       ) AS has_running_job,
       pj.id::text AS pending_job_id,
       pj.scheduled_at AS pending_job_scheduled_at,
       pj.next_attempt_at AS pending_job_next_attempt_at,
       coalesce(d.stock, 0)::int AS stale_stock,
       coalesce(d.competing, 0)::int AS stale_competing
     FROM scope r
     LEFT JOIN catalog_scan_checkpoints c ON c.retailer_id=r.id AND c.catalog_url=r.discovery_endpoint
     LEFT JOIN demand d ON d.retailer_id=r.id
     LEFT JOIN changes ch ON ch.retailer_id=r.id
     LEFT JOIN LATERAL (
       SELECT j.id, j.scheduled_at, j.next_attempt_at
       FROM scrape_jobs j
       WHERE j.retailer_id = r.id
         AND j.target_url = r.discovery_endpoint AND j.status = 'PENDING'
         AND j.attempt_count < j.max_attempts
       ORDER BY j.next_attempt_at ASC, j.id ASC
       LIMIT 1
     ) pj ON TRUE
     ORDER BY (r.country_code='US') DESC,
       (coalesce(r.next_refresh_at, c.updated_at, r.created_at) <= now() - (r.refresh_interval_hours * interval '1 hour')) DESC,
       date_trunc('hour', coalesce(r.next_refresh_at, c.updated_at, r.created_at)) ASC,
       r.last_refreshed_at ASC NULLS FIRST,
       coalesce(d.stock,0) DESC, coalesce(d.competing,0) DESC, coalesce(ch.changed,0) DESC, r.id ASC`,
    params,
  );

  return rows.map(row => ({
    retailerId: row.retailer_id,
    countryCode: row.country_code,
    name: row.name,
    slug: row.slug,
    baseUrl: row.base_url,
    catalogUrl: row.catalog_url,
    exactProductUrl: row.exact_product_url,
    feedUrl: row.feed_url,
    platform: row.platform,
    discoveryStatus: row.discovery_status,
    discoveryEndpoint: row.discovery_endpoint,
    discoveryCurrency: row.discovery_currency,
    discoveryReason: row.discovery_reason,
    preferredPageSize: row.preferred_page_size,
    maxResponsePageSize: row.max_response_page_size,
    retailerLifecycleStatus: row.retailer_lifecycle_status,
    refreshIntervalHours: row.refresh_interval_hours,
    lastRefreshedAt: row.last_refreshed_at,
    nextRefreshAt: row.next_refresh_at,
    refreshPausedUntil: row.refresh_paused_until,
    rateLimitedUntil: row.rate_limited_until,
    rateLimitStrikes: row.rate_limit_strikes,
    consecutiveFailures: row.consecutive_failures,
    refreshMaxRequests: row.refresh_max_requests,
    refreshMaxConcurrency: row.refresh_max_concurrency,
    paginationLimitReached: row.pagination_limit_reached,
    hasDueSubfeeds: row.has_due_subfeeds,
    hasRunningJob: row.has_running_job,
    pendingJobId: row.pending_job_id,
    pendingJobScheduledAt: row.pending_job_scheduled_at,
    pendingJobNextAttemptAt: row.pending_job_next_attempt_at,
    staleInStockDemand: row.stale_stock,
    staleComparableDemand: row.stale_competing,
  }));
}

function toDirectoryEntry(candidate: RetailerRefreshCandidate): RetailerDirectoryEntry | null {
  const homepageUrl = candidate.baseUrl ?? candidate.discoveryEndpoint;
  if (!homepageUrl) return null;
  let normalizedDomain = "";
  try {
    normalizedDomain = new URL(homepageUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  return {
    sourceRowNumber: null,
    sourceFile: "database:retailers",
    name: candidate.name,
    slug: candidate.slug,
    normalizedDomain,
    homepageUrl,
    catalogUrl: candidate.catalogUrl,
    exactProductUrl: candidate.exactProductUrl,
    feedUrl: candidate.feedUrl,
    feedNote: null,
  };
}

function toCachedDiscovery(candidate: RetailerRefreshCandidate): CachedRetailerDiscovery {
  return {
    retailerId: candidate.retailerId,
    slug: candidate.slug,
    discoveryStatus: candidate.discoveryStatus as CachedRetailerDiscovery["discoveryStatus"],
    discoveryEndpoint: candidate.discoveryEndpoint,
    discoveryCurrency: candidate.discoveryCurrency,
    discoveryReason: candidate.discoveryReason,
    preferredPageSize: candidate.preferredPageSize,
  };
}

export function evaluateCandidatePlan(
  candidate: RetailerRefreshCandidate,
  now: Date,
  force: boolean,
  enableShopifySubfeeds = true,
  platformCooldownUntil: Date | null = null,
): RefreshPlanEntry {
  const targetUrl = candidate.discoveryEndpoint ?? candidate.feedUrl ?? candidate.catalogUrl ?? candidate.baseUrl;

  if (candidate.hasRunningJob) {
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl,
      action: "SKIP_ACTIVE_JOB",
      reason: "Active RUNNING refresh job already in progress",
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  if (candidate.refreshPausedUntil && candidate.refreshPausedUntil > now) {
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl,
      action: "SKIP_PAUSED",
      reason: `Automated refresh paused until ${candidate.refreshPausedUntil.toISOString()}`,
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  // Throttling pauses apply even to forced refreshes: they protect the retailer, not our schedule.
  if (candidate.rateLimitedUntil && candidate.rateLimitedUntil > now) {
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl,
      action: "SKIP_PAUSED",
      reason: `Rate limited (HTTP 429, strike ${candidate.rateLimitStrikes}) until ${candidate.rateLimitedUntil.toISOString()}`,
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  if (platformCooldownUntil && platformCooldownUntil > now) {
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl,
      action: "SKIP_PAUSED",
      reason: `Platform-wide rate-limit cooldown for ${candidate.platform} until ${platformCooldownUntil.toISOString()}`,
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  if (candidate.retailerLifecycleStatus === "REQUIRES_AUTHORIZED_ACCESS") {
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl,
      action: "SKIP_PAUSED",
      reason: "Retailer requires authorized access after prior access denial",
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  if (!isIndexableDiscoveryStatus(candidate.discoveryStatus) || !candidate.discoveryEndpoint) {
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl,
      action: "SKIP_NOT_INDEXABLE",
      reason: `Discovery status is ${candidate.discoveryStatus}`,
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  if (candidate.paginationLimitReached && (!enableShopifySubfeeds || !candidate.hasDueSubfeeds)) {
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl,
      action: "SKIP_PAUSED",
      reason: "Shopify rejected this checkpoint at its pagination depth limit",
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  if (candidate.pendingJobId !== null) {
    if (
      (candidate.pendingJobNextAttemptAt && candidate.pendingJobNextAttemptAt > now) ||
      (candidate.pendingJobScheduledAt && candidate.pendingJobScheduledAt > now)
    ) {
      const waitUntil =
        candidate.pendingJobNextAttemptAt && candidate.pendingJobNextAttemptAt > now
          ? candidate.pendingJobNextAttemptAt
          : candidate.pendingJobScheduledAt!;
      return {
        retailerId: candidate.retailerId,
        slug: candidate.slug,
        name: candidate.name,
        targetUrl: candidate.discoveryEndpoint,
        action: "SKIP_ACTIVE_JOB",
        reason: `Pending retry scheduled at ${waitUntil.toISOString()}`,
        refreshIntervalHours: candidate.refreshIntervalHours,
        nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
      };
    }

    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl: candidate.discoveryEndpoint,
      action: "RECLAIM_PENDING",
      reason: candidate.paginationLimitReached
        ? `Reclaiming due pending job ${candidate.pendingJobId} for Shopify sub-feeds`
        : `Reclaiming due pending job ${candidate.pendingJobId}`,
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  if (candidate.paginationLimitReached) {
    if (!force && candidate.nextRefreshAt && candidate.nextRefreshAt > now) {
      return {
        retailerId: candidate.retailerId,
        slug: candidate.slug,
        name: candidate.name,
        targetUrl,
        action: "SKIP_NOT_DUE",
        reason: `Next sub-feed refresh scheduled at ${candidate.nextRefreshAt.toISOString()}`,
        refreshIntervalHours: candidate.refreshIntervalHours,
        nextRefreshAt: candidate.nextRefreshAt.toISOString(),
      };
    }
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl,
      action: "ENQUEUE",
      reason: "Shopify 25k limit reached; discovering or resuming collection sub-feeds",
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
    };
  }

  if (!force && candidate.nextRefreshAt && candidate.nextRefreshAt > now) {
    return {
      retailerId: candidate.retailerId,
      slug: candidate.slug,
      name: candidate.name,
      targetUrl: candidate.discoveryEndpoint,
      action: "SKIP_NOT_DUE",
      reason: `Next refresh scheduled at ${candidate.nextRefreshAt.toISOString()}`,
      refreshIntervalHours: candidate.refreshIntervalHours,
      nextRefreshAt: candidate.nextRefreshAt.toISOString(),
    };
  }

  return {
    retailerId: candidate.retailerId,
    slug: candidate.slug,
    name: candidate.name,
    targetUrl: candidate.discoveryEndpoint,
    action: "ENQUEUE",
    reason: force ? "Manual forced refresh" : "Refresh interval elapsed or never refreshed",
    refreshIntervalHours: candidate.refreshIntervalHours,
    nextRefreshAt: candidate.nextRefreshAt?.toISOString() ?? null,
  };
}

function isAccessDenialOutcome(outcome: CatalogRunOutcome): boolean {
  if (outcome.blockedByAccessRestriction) return true;
  return (
    outcome.errorCode === "ANTI_BOT_BLOCKED" ||
    outcome.errorCode === "ROBOTS_DISALLOWED" ||
    outcome.errorCode === "FORBIDDEN" ||
    outcome.errorCode === "UNAUTHORIZED"
  );
}

/** Platform cooldowns still in force at `at` (optionally for one platform). */
export async function loadActivePlatformCooldowns(
  db: QueryExecutor,
  at: Date,
  platform?: string,
): Promise<Map<string, Date>> {
  const { rows } = await db.query<{ platform: string; cooldown_until: Date }>(
    `SELECT platform, cooldown_until FROM platform_rate_limit_cooldowns
     WHERE cooldown_until > $1::timestamptz AND ($2::text IS NULL OR platform = $2::text)`,
    [at.toISOString(), platform ?? null],
  );
  return new Map(rows.map(r => [r.platform, r.cooldown_until]));
}

/**
 * Starts a platform-wide cooldown when at least `minRetailers` distinct retailers on `platform` were
 * throttled within the window (counting only throttling since the previous cooldown ended). The
 * duration grows when cooldowns follow each other within PLATFORM_COOLDOWN_STRIKE_RESET_HOURS, is
 * bounded by maxSeconds, jittered, and never shorter than the triggering Retry-After. Atomic: a
 * cooldown already in force is never extended or restarted by concurrent workers.
 */
export async function maybeStartPlatformCooldown(
  db: QueryExecutor,
  input: {
    platform: string;
    atIso: string;
    windowSeconds: number;
    minRetailers: number;
    baseSeconds: number;
    maxSeconds: number;
    jitterFactor: number;
    retryAfterSeconds: number | null;
    reason: string;
  },
): Promise<Date | null> {
  const { rows } = await db.query<{ cooldown_until: Date }>(
    `WITH prev AS (
       SELECT cooldown_until, strikes, updated_at FROM platform_rate_limit_cooldowns WHERE platform = $1
     ), recent AS (
       SELECT count(DISTINCT e.retailer_id)::int AS n
       FROM rate_limit_events e
       WHERE e.platform = $1
         AND e.observed_at > $2::timestamptz - $3::int * interval '1 second'
         AND e.observed_at <= $2::timestamptz
         AND e.observed_at > coalesce((SELECT cooldown_until FROM prev), '-infinity')
     ), decision AS (
       SELECT r.n,
              CASE WHEN p.cooldown_until IS NOT NULL
                        AND p.cooldown_until > $2::timestamptz - $8::int * interval '1 hour'
                        -- A recovery confirmed by a successful probe (a write after the cooldown
                        -- ended) restarts escalation from the base duration.
                        AND p.updated_at < p.cooldown_until
                   THEN p.strikes + 1 ELSE 1 END AS strikes
       FROM recent r LEFT JOIN prev p ON TRUE
       WHERE r.n >= $4 AND NOT EXISTS (SELECT 1 FROM prev WHERE cooldown_until > $2::timestamptz)
     )
     INSERT INTO platform_rate_limit_cooldowns AS c
       (platform, cooldown_until, strikes, triggered_at, distinct_retailers, reason, updated_at)
     SELECT $1,
            $2::timestamptz + make_interval(secs => GREATEST(
              coalesce($9::double precision, 0),
              LEAST($6::double precision, $5::double precision * power(2, LEAST(16, d.strikes - 1)) * $7::double precision))),
            d.strikes, $2::timestamptz, d.n, $10, clock_timestamp()
     FROM decision d
     ON CONFLICT (platform) DO UPDATE
       SET cooldown_until = EXCLUDED.cooldown_until, strikes = EXCLUDED.strikes, triggered_at = EXCLUDED.triggered_at,
           distinct_retailers = EXCLUDED.distinct_retailers, reason = EXCLUDED.reason, updated_at = clock_timestamp()
       WHERE c.cooldown_until <= $2::timestamptz
     RETURNING cooldown_until`,
    [
      input.platform, input.atIso, input.windowSeconds, input.minRetailers, input.baseSeconds, input.maxSeconds,
      input.jitterFactor, PLATFORM_COOLDOWN_STRIKE_RESET_HOURS, input.retryAfterSeconds, input.reason,
    ],
  );
  return rows[0]?.cooldown_until ?? null;
}

/**
 * Platforms whose last cooldown has ended but whose recovery is unconfirmed. A cooldown row is only
 * written when a cooldown starts (updated_at before cooldown_until) or when a recovery probe succeeds
 * (updated_at after it), so "nothing written since the cooldown ended" means "not yet confirmed".
 * Such a platform gets a single recovery probe before normal work resumes.
 */
export async function loadPlatformsAwaitingRecovery(db: QueryExecutor, at: Date): Promise<Map<string, number>> {
  const { rows } = await db.query<{ platform: string; strikes: number }>(
    `SELECT platform, strikes FROM platform_rate_limit_cooldowns
     WHERE cooldown_until <= $1::timestamptz AND updated_at < cooldown_until`,
    [at.toISOString()],
  );
  return new Map(rows.map(r => [r.platform, r.strikes]));
}

/**
 * A successful probe confirms recovery: strikes return to the minimum and the write after the
 * cooldown's end marks the platform recovered, so the next cooldown starts at the base duration.
 * The cooldown's own start and end times are kept as recorded.
 */
export async function markPlatformRecovered(db: QueryExecutor, platform: string, reason: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE platform_rate_limit_cooldowns
     SET strikes = 1, reason = $2, updated_at = clock_timestamp()
     WHERE platform = $1 AND cooldown_until <= clock_timestamp() AND updated_at < cooldown_until`,
    [platform, reason],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * After a recovery probe that sent a request but showed neither recovery nor throttling (network
 * error, timeout, 5xx, access denial, job failure), hold the platform for `holdSeconds` so the next
 * cycles do not immediately probe again with another retailer. Strikes and the cooldown's start time
 * are unchanged and updated_at stays before cooldown_until, so the platform is still awaiting
 * recovery (one probe) when the hold ends. Returns the hold end, or null when the row was not
 * awaiting recovery any more.
 */
export async function holdPlatformAfterInconclusiveProbe(
  db: QueryExecutor,
  platform: string,
  holdSeconds: number,
  reason: string,
): Promise<Date | null> {
  const { rows } = await db.query<{ cooldown_until: Date }>(
    `UPDATE platform_rate_limit_cooldowns
     SET cooldown_until = clock_timestamp() + make_interval(secs => $2::double precision),
         updated_at = clock_timestamp(), reason = $3
     WHERE platform = $1 AND cooldown_until <= clock_timestamp() AND updated_at < cooldown_until
     RETURNING cooldown_until`,
    [platform, holdSeconds, reason],
  );
  return rows[0]?.cooldown_until ?? null;
}

export async function runPriceRefreshCycle(
  options: PriceRefreshSchedulerOptions,
): Promise<PriceRefreshCycleSummary> {
  const pool = options.pool;
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);
  const nowFn = options.now ?? (() => new Date());
  const randomFn = options.random ?? Math.random;
  const workerId = options.workerId ?? `refresh-scheduler-${process.pid}`;
  const maxRetailers = Math.max(1, options.maxRetailers ?? 10);
  const concurrency = Math.max(1, options.concurrency ?? 2);
  const maxPagesPerRetailer = Math.max(1, options.maxPagesPerRetailer ?? 10);
  const defaultPageSize = Math.min(250, Math.max(1, options.defaultPageSize ?? 250));
  const defaultMaxRequests = options.defaultMaxRequestsPerRetailer ?? 20;
  const leaseSeconds = Math.max(15, options.leaseSeconds ?? DEFAULT_LEASE_SECONDS);
  const accessDenialPauseHours = Math.max(1, options.accessDenialPauseHours ?? DEFAULT_ACCESS_DENIAL_PAUSE_HOURS);
  const retryBaseSeconds = Math.max(1, options.retryBaseSeconds ?? DEFAULT_RETRY_BASE_SECONDS);
  const retryMaxSeconds = Math.max(retryBaseSeconds, options.retryMaxSeconds ?? DEFAULT_RETRY_MAX_SECONDS);
  const retryJitterRatio = options.retryJitterRatio ?? 0.25;
  const rateLimitBasePauseSeconds = Math.max(1, options.rateLimitBasePauseSeconds ?? DEFAULT_RATE_LIMIT_BASE_PAUSE_SECONDS);
  const rateLimitMaxPauseSeconds = Math.max(rateLimitBasePauseSeconds, options.rateLimitMaxPauseSeconds ?? DEFAULT_RATE_LIMIT_MAX_PAUSE_SECONDS);
  const platformThrottleMinRetailers = Math.max(2, options.platformThrottleMinRetailers ?? DEFAULT_PLATFORM_THROTTLE_MIN_RETAILERS);
  const platformThrottleWindowSeconds = Math.max(1, options.platformThrottleWindowSeconds ?? DEFAULT_PLATFORM_THROTTLE_WINDOW_SECONDS);
  const platformCooldownBaseSeconds = Math.max(1, options.platformCooldownBaseSeconds ?? DEFAULT_PLATFORM_COOLDOWN_BASE_SECONDS);
  const platformCooldownMaxSeconds = Math.max(platformCooldownBaseSeconds, options.platformCooldownMaxSeconds ?? DEFAULT_PLATFORM_COOLDOWN_MAX_SECONDS);
  const maxRateLimitedPerCycle = Math.max(1, options.maxRateLimitedRetailersPerCycle ?? Math.floor(maxRetailers / 4));

  const baseHttpClient = options.httpClient ?? createRefreshHttpClient({ retryJitterRatio, random: randomFn });

  // 1. Recover expired leases safely before planning or claiming new work.
  let recoveredExpiredJobs = 0;
  if (!dryRun && !options.signal?.aborted) {
    const recovered = await recoverExpiredScrapeJobs(pool, options);
    recoveredExpiredJobs = recovered.length;
  }

  // 2. Load candidate retailers and build refresh plan.
  const schedulingMode = options.schedulingMode ?? "P0";
  const leadMinMinutes = options.deadline?.leadMinMinutes ?? DEFAULT_DEADLINE_LEAD_MIN_MINUTES;
  const leadMaxMinutes = options.deadline?.leadMaxMinutes ?? DEFAULT_DEADLINE_LEAD_MAX_MINUTES;
  const explicitTarget = options.retailerId !== undefined || options.retailerSlug !== undefined ||
    (options.retailerSlugs !== undefined && options.retailerSlugs.length > 0);
  // An operator naming retailers always gets them; otherwise the explicit market policy applies.
  const marketMode: MarketPolicyMode = explicitTarget
    ? "ALL"
    : options.marketPolicy?.mode ?? (options.includeNonUsRetailers ? "ALL" : DEFAULT_MARKET_POLICY_MODE);
  const nonTargetGapMinutes = Math.max(0, options.marketPolicy?.nonTargetMinGapMinutes ?? DEFAULT_NON_TARGET_MIN_GAP_MINUTES);
  // P1 (off by default): reuse the demand summary for demandSummaryTtlSeconds on unfiltered loads.
  const demandTtl = options.demandSummaryTtlSeconds ?? 0;
  const demand = demandTtl > 0 && !explicitTarget
    ? (await loadRetailerDemandSummary(pool, { ttlSeconds: demandTtl, nowMs: nowFn().getTime() })).byRetailer
    : undefined;
  const candidates = await loadRetailerRefreshCandidates(pool, {
    demand,
    retailerId: options.retailerId,
    retailerSlug: options.retailerSlug,
    retailerSlugs: options.retailerSlugs,
    // TARGET_ONLY excludes other markets in SQL (P0 behaviour); other modes load every market and
    // gate non-target retailers below.
    usOnly: !explicitTarget && marketMode === "TARGET_ONLY",
    subfeedDue: {
      honourCoverage: Boolean(options.collectionCoverage),
      ...(schedulingMode === "DEADLINE" ? { lead: { minMinutes: leadMinMinutes, maxMinutes: leadMaxMinutes } } : {}),
    },
  });

  const enableShopifySubfeeds = options.enableShopifySubfeeds !== false;
  const now = nowFn();
  const cooldowns = await loadActivePlatformCooldowns(pool, now);
  const fullPlan = candidates.map(c =>
    evaluateCandidatePlan(c, now, force, enableShopifySubfeeds, cooldowns.get(c.platform) ?? null));
  const allDueEntries = fullPlan.filter(p => p.action === "ENQUEUE" || p.action === "RECLAIM_PENDING");
  const candidateById = new Map(candidates.map(c => [c.retailerId, c]));

  // A platform whose cooldown just ended gets exactly one probe job: preferably a retailer without its
  // own strikes. Everything else on that platform waits until the probe confirms recovery.
  const awaitingRecovery = await loadPlatformsAwaitingRecovery(pool, now);
  const probeByPlatform = new Map<string, string>();
  for (const platform of awaitingRecovery.keys()) {
    const onPlatform = allDueEntries.filter(e => candidateById.get(e.retailerId)?.platform === platform);
    const pick = onPlatform.find(e => (candidateById.get(e.retailerId)?.rateLimitStrikes ?? 0) === 0) ?? onPlatform[0];
    if (pick) probeByPlatform.set(platform, pick.retailerId);
  }
  const probeRetailerIds = new Set(probeByPlatform.values());
  const gatedDueEntries = allDueEntries.filter(e => {
    const platform = candidateById.get(e.retailerId)?.platform;
    return platform === undefined || !awaitingRecovery.has(platform) || probeRetailerIds.has(e.retailerId);
  });
  const deferredForRecoveryProbe = allDueEntries.length - gatedDueEntries.length;
  let orderedDueEntries = gatedDueEntries;
  if (schedulingMode === "DEADLINE" && gatedDueEntries.length > 1) {
    // Probes first (one bounded request each; their platform waits for them), then deadline order.
    const pressure = (await loadRetailerDeadlinePressure(pool, {
      horizonHours: options.deadline?.horizonHours ?? DEFAULT_DEADLINE_HORIZON_HOURS,
      ttlSeconds: options.deadline?.pressureTtlSeconds ?? DEFAULT_PRESSURE_TTL_SECONDS,
      nowMs: now.getTime(),
    })).byRetailer;
    const probes = gatedDueEntries.filter(e => probeRetailerIds.has(e.retailerId));
    const rest = orderDueByDeadline(
      gatedDueEntries.filter(e => !probeRetailerIds.has(e.retailerId)),
      id => {
        const p = pressure.get(id);
        const c = candidateById.get(id);
        if (!p) return undefined;
        return { ...p, staleComparable: c?.staleComparableDemand ?? 0 };
      },
      id => {
        const c = candidateById.get(id);
        return { consecutiveFailures: c?.consecutiveFailures ?? 0, rateLimitStrikes: c?.rateLimitStrikes ?? 0 };
      },
      // Waiting since it became due: next_refresh_at moves forward every time the retailer is
      // served (partial or complete), so the fairness slot rotates. last_refreshed_at would not:
      // it only moves on a complete refresh, and a retailer with lasting partial work would keep
      // winning the slot while others starve.
      id => candidateById.get(id)?.nextRefreshAt ?? candidateById.get(id)?.lastRefreshedAt ?? null,
      {
        ...(options.deadline?.fairnessEvery !== undefined ? { fairnessEvery: options.deadline.fairnessEvery } : {}),
        rotation: options.deadline?.rotation ?? Math.floor(now.getTime() / 60_000),
      },
    );
    orderedDueEntries = [...probes, ...rest];
  }
  const isTarget = (id: string) => {
    const c = candidateById.get(id);
    return c ? isTargetMarket({ countryCode: c.countryCode ?? null, discoveryCurrency: c.discoveryCurrency }) : true;
  };
  const slotOpen = marketMode !== "TARGET_FIRST" || !orderedDueEntries.some(e => !isTarget(e.retailerId))
    ? true
    : nonTargetSlotOpen(await loadLastNonTargetJobAt(pool), now, nonTargetGapMinutes);
  const market = applyMarketPolicy(orderedDueEntries, isTarget, { mode: marketMode, maxRetailers, nonTargetSlotOpen: slotOpen });
  const marketHeld = new Set(
    marketMode === "ALL" ? [] : orderedDueEntries.filter(e => !isTarget(e.retailerId) && e.retailerId !== market.nonTargetGranted).map(e => e.retailerId),
  );
  const { selected: dueEntries, heldBack: rateLimitedRetailersHeldBack } =
    selectCycleEntries(market.entries, candidateById, maxRetailers, Math.max(maxRateLimitedPerCycle, probeRetailerIds.size));

  const summary: PriceRefreshCycleSummary = {
    dryRun,
    aborted: Boolean(options.signal?.aborted),
    recoveredExpiredJobs,
    plannedCount: dueEntries.length,
    dueRetailersTotal: allDueEntries.length,
    enqueuedJobs: 0,
    reclaimedPendingJobs: 0,
    duplicateJobsPrevented: 0,
    processedJobs: 0,
    succeededJobs: 0,
    partialJobs: 0,
    rateLimitedJobs: 0,
    pausedRetailers: 0,
    retriedJobs: 0,
    failedJobs: 0,
    deferredByCooldown: 0,
    rateLimitedRetailersHeldBack,
    platformCooldowns: Object.fromEntries([...cooldowns].map(([k, v]) => [k, v.toISOString()])),
    stoppedByCooldown: 0,
    deferredForRecoveryProbe,
    marketPolicyMode: marketMode,
    nonTargetDeferred: market.nonTargetDeferred,
    nonTargetGranted: market.nonTargetGranted,
    recoveryProbes: [],
    requestStats: {},
    schedulingMode,
    coveragePlansRecomputed: 0,
    coverageDeferredCollections: 0,
    crossCollectionRepeats: 0,
    repeatWritesSkipped: 0,
    plan: fullPlan.map(p => marketHeld.has(p.retailerId)
      ? { ...p, action: "SKIP_MARKET_POLICY" as const, reason: `Market policy ${marketMode}: outside the US/USD target market; ${marketMode === "TARGET_ONLY" ? "not scheduled" : `one shared non-target slot per ${nonTargetGapMinutes} min`}` }
      : p),
    results: [],
  };

  if (options.signal?.aborted || dueEntries.length === 0) {
    return summary;
  }

  if (dryRun) {
    for (const planEntry of dueEntries) {
      summary.results.push({
        retailerId: planEntry.retailerId,
        slug: planEntry.slug,
        jobId: null,
        status: "DRY_RUN",
        pagesFetched: 0,
        notModifiedPages: 0,
        requestsSent: 0,
        http304Count: 0,
        failedRequests: 0,
        offersProcessed: 0,
        priceHistoryWritten: 0,
        unchangedSnapshotsSkipped: 0,
        delistedCount: 0,
        retryDelaySeconds: null,
        pausedUntil: null,
        errorCode: null,
        errorMessage: null,
      });
    }
    return summary;
  }

  await pool.query(
    `DELETE FROM rate_limit_events WHERE observed_at < $1::timestamptz - $2::int * interval '1 day'`,
    [now.toISOString(), RATE_LIMIT_EVENT_RETENTION_DAYS],
  );

  const budgetsByRetailer = new Map<string, RequestBudget>();
  const runningPlatformByRetailer = new Map<string, string>();
  // What each recovery probe actually saw from the platform (catalog responses only, not robots.txt).
  const probeEvidence = new Map<string, { catalogOk: number; rateLimited: number }>();
  const recordRequest = (candidate: RetailerRefreshCandidate, observation: HttpRequestObservation): void => {
    const route = classifyRequestRoute(observation.url);
    if (probeRetailerIds.has(candidate.retailerId)) {
      const evidence = probeEvidence.get(candidate.retailerId) ?? { catalogOk: 0, rateLimited: 0 };
      if (observation.status === 429) evidence.rateLimited++;
      else if (route !== "robots" && observation.status !== null && observation.status >= 200 && observation.status < 400) {
        evidence.catalogOk++;
      }
      probeEvidence.set(candidate.retailerId, evidence);
    }
    const key = `${candidate.platform}:${route}`;
    const stats = (summary.requestStats[key] ??= {
      requests: 0, ok: 0, notModified: 0, rateLimited: 0, failed: 0, bytes: 0, totalMs: 0,
    });
    stats.requests++;
    stats.bytes += observation.bytes;
    stats.totalMs += observation.durationMs;
    if (observation.status === 304) stats.notModified++;
    else if (observation.status === 429) stats.rateLimited++;
    else if (observation.status !== null && observation.status >= 200 && observation.status < 400) stats.ok++;
    else stats.failed++;
    if (options.onRequest) {
      try {
        options.onRequest({
          ...observation,
          platform: candidate.platform,
          retailerSlug: candidate.slug,
          route,
          recoveryProbe: probeRetailerIds.has(candidate.retailerId),
        });
      } catch {
        // A failing request log never breaks a refresh.
      }
    }
  };

  // HTTP 429: persist a per-retailer pause, keep the evidence, and start a platform-wide cooldown
  // when several retailers on the same platform are throttled at once.
  const handleRateLimited = async (input: {
    candidate: RetailerRefreshCandidate;
    ownership: { id: string; workerId: string; attemptCount: number };
    scopedHttp: PoliteHttpClient;
    errorMessage: string | null;
    fallbackRetryAfterMs: number | null;
  }): Promise<{ pauseSeconds: number; jobStatus: string; cooldownUntil: Date | null }> => {
    const { candidate, ownership, scopedHttp } = input;
    // This job has finished requesting: it no longer counts as in flight for a mid-cycle stop.
    runningPlatformByRetailer.delete(candidate.retailerId);
    const observation = scopedHttp.getLastRateLimitObservation();
    const retryAfterMs = observation?.retryAfterMs ?? input.fallbackRetryAfterMs;
    const retryAfterSeconds = retryAfterMs !== null && retryAfterMs !== undefined ? Math.ceil(retryAfterMs / 1000) : null;
    const strikeRow = await pool.query<{ rate_limit_strikes: number }>(
      `SELECT rate_limit_strikes FROM retailers WHERE id = $1::bigint`, [candidate.retailerId],
    );
    const previousStrikes = strikeRow.rows[0]?.rate_limit_strikes ?? 0;
    // A recovery probe that is throttled shows the platform is still limited, not that this retailer
    // misbehaved: its own strike count is left unchanged and the platform cooldown restarts instead.
    const isProbe = probeRetailerIds.has(candidate.retailerId);
    const strike = isProbe ? previousStrikes : previousStrikes + 1;
    const pauseSeconds = computeRateLimitPauseSeconds(
      Math.max(1, strike), retryAfterSeconds, rateLimitBasePauseSeconds, rateLimitMaxPauseSeconds, randomFn,
    );
    const atIso = nowFn().toISOString();
    const message = input.errorMessage ?? "HTTP 429 rate limited";
    const updatedJob = await failScrapeJobWithDelay({ ...ownership, errorMessage: message, retryDelaySeconds: pauseSeconds }, pool);
    await pool.query(
      `UPDATE retailers
       SET rate_limit_strikes = $2::int,
           last_rate_limited_at = $3::timestamptz,
           rate_limited_until = $3::timestamptz + $4::int * interval '1 second',
           next_refresh_at = $3::timestamptz + $4::int * interval '1 second',
           consecutive_failures = consecutive_failures + 1,
           last_refresh_error = $5,
           retailer_lifecycle_status = 'RATE_LIMITED',
           updated_at = clock_timestamp()
       WHERE id = $1::bigint`,
      [candidate.retailerId, strike, atIso, pauseSeconds, message],
    );
    let host = observation?.host ?? null;
    if (!host) {
      try { host = new URL(candidate.discoveryEndpoint ?? candidate.baseUrl ?? "").hostname; } catch { host = "unknown"; }
    }
    const event = await pool.query<{ id: string }>(
      `INSERT INTO rate_limit_events
         (retailer_id, platform, host, observed_at, http_status, request_url, retry_after_raw, retry_after_seconds,
          response_headers, rate_limit_strike, applied_pause_seconds)
       VALUES ($1::bigint, $2, $3, $4::timestamptz, $5, $6, $7, $8, $9::jsonb, $10, $11)
       RETURNING id::text AS id`,
      [
        candidate.retailerId, candidate.platform, host, atIso, observation?.status ?? 429,
        observation?.url ?? null, observation?.retryAfterRaw ?? null, retryAfterSeconds,
        JSON.stringify(observation?.headers ?? {}), strike, pauseSeconds,
      ],
    );
    const cooldown = await maybeStartPlatformCooldown(pool, {
      platform: candidate.platform,
      atIso,
      windowSeconds: platformThrottleWindowSeconds,
      minRetailers: isProbe ? 1 : platformThrottleMinRetailers,
      baseSeconds: platformCooldownBaseSeconds,
      maxSeconds: platformCooldownMaxSeconds,
      jitterFactor: 0.9 + 0.2 * randomFn(),
      retryAfterSeconds: retryAfterSeconds === null ? null : Math.min(MAX_HONOURED_RETRY_AFTER_SECONDS, retryAfterSeconds),
      reason: isProbe ? `Recovery probe throttled by ${host}` : `HTTP 429 from ${host} (strike ${strike})`,
    });
    if (cooldown) {
      await pool.query(`UPDATE rate_limit_events SET platform_cooldown_triggered = TRUE WHERE id = $1::bigint`, [event.rows[0]!.id]);
      summary.platformCooldowns[candidate.platform] = cooldown.toISOString();
      // Jobs on this platform that are already running stop at their next request instead of
      // continuing into a throttled edge; they end as partial refreshes with progress saved.
      for (const [retailerId, platform] of runningPlatformByRetailer) {
        if (platform !== candidate.platform || retailerId === candidate.retailerId) continue;
        const running = budgetsByRetailer.get(retailerId);
        if (running && !running.isStopped) {
          running.stop();
          summary.stoppedByCooldown++;
        }
      }
      for (const [retailerId, queued] of budgetsByRetailer) {
        if (candidateById.get(retailerId)?.platform === candidate.platform) queued.stop();
      }
    }
    return { pauseSeconds, jobStatus: updatedJob.status, cooldownUntil: cooldown };
  };

  // 3. Enqueue one refresh job per due retailer or reclaim an existing due PENDING job.
  const workQueue: Array<{ jobId: string | null; candidate: RetailerRefreshCandidate }> = [];
  for (const planEntry of dueEntries) {
    if (options.signal?.aborted) {
      summary.aborted = true;
      break;
    }
    const candidate = candidateById.get(planEntry.retailerId);
    if (!candidate?.discoveryEndpoint) continue;

    if (planEntry.action === "RECLAIM_PENDING" && candidate.pendingJobId) {
      summary.reclaimedPendingJobs++;
      workQueue.push({ jobId: candidate.pendingJobId, candidate });
      continue;
    }

    try {
      const job = await createScrapeJob(
        {
          retailerId: candidate.retailerId,
          targetUrl: candidate.discoveryEndpoint,
          scheduledAt: now,
          nextAttemptAt: now,
          maxAttempts: 3,
        },
        pool,
      );
      summary.enqueuedJobs++;
      workQueue.push({ jobId: job.id, candidate });
    } catch (error) {
      if (error instanceof DuplicateScrapeJobError) {
        summary.duplicateJobsPrevented++;
        // The enqueuing worker owns this attempt. A later cycle can reclaim a due retry.
        continue;
      }
      throw error;
    }
  }

  // Shared per-retailer request budgets capped by the cycle's defaultMaxRequestsPerRetailer.
  // A recovery probe gets only enough for one catalog request.
  for (const { candidate } of workQueue) {
    if (!budgetsByRetailer.has(candidate.retailerId)) {
      const configured =
        candidate.refreshMaxRequests !== null
          ? Math.min(candidate.refreshMaxRequests, defaultMaxRequests)
          : defaultMaxRequests;
      budgetsByRetailer.set(
        candidate.retailerId,
        probeRetailerIds.has(candidate.retailerId) ? new RecoveryProbeBudget() : new RequestBudget(configured),
      );
    }
  }

  // 4. Process claimed jobs with bounded worker concurrency and lease renewal.
  const workerCount = Math.min(concurrency, Math.max(1, workQueue.length));
  const workerIndices = Array.from({ length: workQueue.length }, (_, i) => i);

  const runJob = async (idx: number): Promise<RetailerRefreshExecutionResult | null> => {
    if (options.signal?.aborted) {
      summary.aborted = true;
      return null;
    }

    const target = workQueue[idx]!;
    // A platform cooldown started by another worker in this cycle: leave the job queued until it ends.
    const activeCooldown = await loadActivePlatformCooldowns(pool, nowFn(), target.candidate.platform);
    const cooldownUntil = activeCooldown.get(target.candidate.platform);
    if (cooldownUntil) {
      if (target.jobId) {
        await pool.query(
          `UPDATE scrape_jobs SET next_attempt_at = GREATEST(next_attempt_at, $2::timestamptz), updated_at = clock_timestamp()
           WHERE id = $1::bigint AND status = 'PENDING'`,
          [target.jobId, cooldownUntil.toISOString()],
        );
      }
      summary.deferredByCooldown++;
      return null;
    }
    const claim = await claimNextScrapeJob(
      {
        workerId: `${workerId}-w${idx}`,
        leaseSeconds,
        retailerId: target.candidate.retailerId,
        ...(target.jobId ? { jobId: target.jobId } : {}),
      },
      pool,
    );
    if (!claim || !claim.workerId) {
      return null;
    }

    const candidate = target.candidate;
    const entry = toDirectoryEntry(candidate);
    if (!entry) {
      await failScrapeJobWithDelay(
        {
          id: claim.id,
          workerId: claim.workerId,
          attemptCount: claim.attemptCount,
          errorMessage: "Missing valid retailer homepage or discovery URL",
          retryDelaySeconds: retryBaseSeconds,
        },
        pool,
      );
      return {
        retailerId: candidate.retailerId,
        slug: candidate.slug,
        jobId: claim.id,
        status: "FAILED",
        pagesFetched: 0,
        notModifiedPages: 0,
        requestsSent: 0,
        http304Count: 0,
        failedRequests: 0,
        offersProcessed: 0,
        priceHistoryWritten: 0,
        unchangedSnapshotsSkipped: 0,
        delistedCount: 0,
        retryDelaySeconds: retryBaseSeconds,
        pausedUntil: null,
        errorCode: "INVALID_URL",
        errorMessage: "Missing valid retailer homepage or discovery URL",
      };
    }

    const ownership = {
      id: claim.id,
      workerId: claim.workerId,
      attemptCount: claim.attemptCount,
    };
    const renewIntervalMs = Math.max(5_000, Math.floor((leaseSeconds * 1000) / 3));
    const leaseAbort = new AbortController();
    const signal = options.signal ? AbortSignal.any([leaseAbort.signal, options.signal]) : leaseAbort.signal;
    const leaseTimer = setInterval(() => {
      void renewScrapeJobLease({ ...ownership, leaseSeconds }, pool).catch((error: unknown) => {
        leaseAbort.abort(error);
      });
    }, renewIntervalMs);
    leaseTimer.unref();

    const budget = budgetsByRetailer.get(candidate.retailerId)!;
    const scopedHttp = baseHttpClient.createScopedClient({
      maxConcurrentPerHost: Math.min(candidate.refreshMaxConcurrency, concurrency),
      requestBudget: budget,
      signal,
      onRequest: observation => recordRequest(candidate, observation),
    });
    runningPlatformByRetailer.set(candidate.retailerId, candidate.platform);

    try {
      const shopify = new ShopifyAdapter(scopedHttp);

      if (candidate.paginationLimitReached && enableShopifySubfeeds) {
        const originUrl = candidate.baseUrl ?? candidate.discoveryEndpoint ?? entry.homepageUrl;
        const subRes = await runShopifyCollectionSubfeedsIngestion(entry, scopedHttp, shopify, {
          retailerId: candidate.retailerId,
          originUrl,
          ...(candidate.discoveryEndpoint ? { primaryEndpointUrl: candidate.discoveryEndpoint } : {}),
          currency: candidate.discoveryCurrency,
          pool,
          workerId: claim.workerId,
          pageSize: effectiveRefreshPageSize(candidate.preferredPageSize, defaultPageSize, candidate.maxResponsePageSize),
          maxPagesPerSubfeed: maxPagesPerRetailer,
          refreshIntervalHours: candidate.refreshIntervalHours,
          extractedAt: nowFn().toISOString(),
          signal,
          ...(options.collectionCoverage ? { collectionCoverage: options.collectionCoverage } : {}),
          ...(schedulingMode === "DEADLINE" ? { deadlineOrdering: { leadMinMinutes, leadMaxMinutes } } : {}),
        });
        if (subRes.coveragePlan) summary.coveragePlansRecomputed++;
        summary.coverageDeferredCollections += subRes.coverageDeferredSkipped ?? 0;
        summary.crossCollectionRepeats = (summary.crossCollectionRepeats ?? 0) + (subRes.crossCollectionRepeats ?? 0);
        summary.repeatWritesSkipped = (summary.repeatWritesSkipped ?? 0) + (subRes.repeatWritesSkipped ?? 0);
        const subHttp = scopedHttp.getMetrics();
        if (subRes.blockedByAccessRestriction) {
          const pausedUntilDate = new Date(nowFn().getTime() + accessDenialPauseHours * 3_600_000);
          await failScrapeJobTerminal(
            { ...ownership, errorMessage: subRes.errorMessage ?? "Access denied during sub-feed refresh" },
            pool,
          );
          await pool.query(
            `UPDATE retailers
             SET refresh_paused_until = $2::timestamptz, next_refresh_at = $2::timestamptz,
                 consecutive_failures = consecutive_failures + 1, last_refresh_error = $3,
                 retailer_lifecycle_status = 'REQUIRES_AUTHORIZED_ACCESS', updated_at = clock_timestamp()
             WHERE id = $1::bigint`,
            [candidate.retailerId, pausedUntilDate.toISOString(), subRes.errorMessage ?? "Access denied"],
          );
          return {
            retailerId: candidate.retailerId, slug: candidate.slug, jobId: claim.id,
            status: "PAUSED_ACCESS_DENIED", pagesFetched: subRes.pagesFetched,
            notModifiedPages: subRes.notModifiedPages, requestsSent: subHttp.requestsSent,
            http304Count: subHttp.responses304, failedRequests: subHttp.failedRequests,
            offersProcessed: subRes.offersProcessedCount,
            priceHistoryWritten: subRes.persistence.priceHistoryWritten,
            unchangedSnapshotsSkipped: subRes.persistence.unchangedSnapshotsSkipped,
            listingsNewlyFresh: subRes.persistence.listingsNewlyFresh,
            delistedCount: 0, retryDelaySeconds: null,
            pausedUntil: pausedUntilDate.toISOString(),
            errorCode: subRes.errorCode, errorMessage: subRes.errorMessage,
          };
        }
        if (subRes.errorCode === "RATE_LIMITED" || (subRes.retryAfterMs ?? 0) > 0) {
          const limited = await handleRateLimited({
            candidate, ownership, scopedHttp, errorMessage: subRes.errorMessage, fallbackRetryAfterMs: subRes.retryAfterMs,
          });
          const delaySeconds = limited.pauseSeconds;
          return {
            retailerId: candidate.retailerId, slug: candidate.slug, jobId: claim.id,
            status: limited.jobStatus === "FAILED" ? "FAILED" : "RATE_LIMITED",
            pagesFetched: subRes.pagesFetched, notModifiedPages: subRes.notModifiedPages,
            requestsSent: subHttp.requestsSent, http304Count: subHttp.responses304,
            failedRequests: subHttp.failedRequests, offersProcessed: subRes.offersProcessedCount,
            priceHistoryWritten: subRes.persistence.priceHistoryWritten,
            unchangedSnapshotsSkipped: subRes.persistence.unchangedSnapshotsSkipped,
            listingsNewlyFresh: subRes.persistence.listingsNewlyFresh,
            delistedCount: 0, retryDelaySeconds: delaySeconds, pausedUntil: null,
            errorCode: subRes.errorCode, errorMessage: subRes.errorMessage,
          };
        }

        await completeScrapeJob(ownership, pool);
        const intervalHours = candidate.refreshIntervalHours ?? options.defaultRefreshIntervalHours ?? DEFAULT_REFRESH_INTERVAL_HOURS;
        // Partial while any schedulable sub-feed is still due. Otherwise the retailer is next due at
        // the earliest sub-feed deadline, never at "this completion + interval": sub-feeds finish
        // at different times and each keeps its own deadline.
        const isPartial = subRes.hasDueWork;
        const completedAt = nowFn();
        const completedAtIso = completedAt.toISOString();
        const nextDueIso = subRes.nextDueAt ? subRes.nextDueAt.toISOString() : null;
        await pool.query(
          `UPDATE retailers
           SET last_refreshed_at = CASE WHEN $4 THEN last_refreshed_at ELSE $3::timestamptz END,
               next_refresh_at = CASE
                 WHEN $4 THEN $3::timestamptz + interval '5 minutes'
                 WHEN $5::timestamptz IS NULL THEN $3::timestamptz + $2::int * interval '1 hour'
                 ELSE GREATEST($3::timestamptz + interval '5 minutes', $5::timestamptz)
               END,
               refresh_paused_until = NULL, consecutive_failures = 0, last_refresh_error = NULL,
               rate_limited_until = NULL, rate_limit_strikes = 0,
               retailer_lifecycle_status = CASE WHEN $4 THEN 'PARTIAL' ELSE 'COMPLETED' END,
               updated_at = clock_timestamp()
           WHERE id = $1::bigint`,
          [candidate.retailerId, intervalHours, completedAtIso, isPartial, nextDueIso],
        );
        return {
          retailerId: candidate.retailerId, slug: candidate.slug, jobId: claim.id,
          status: isPartial ? "PARTIAL" : "SUCCEEDED",
          pagesFetched: subRes.pagesFetched, notModifiedPages: subRes.notModifiedPages,
          requestsSent: subHttp.requestsSent, http304Count: subHttp.responses304,
          failedRequests: subHttp.failedRequests, offersProcessed: subRes.offersProcessedCount,
          priceHistoryWritten: subRes.persistence.priceHistoryWritten,
          unchangedSnapshotsSkipped: subRes.persistence.unchangedSnapshotsSkipped,
          listingsNewlyFresh: subRes.persistence.listingsNewlyFresh,
          delistedCount: 0, retryDelaySeconds: null, pausedUntil: null,
          errorCode: subRes.errorCode, errorMessage: subRes.errorMessage,
        };
      }

      const outcome = await runRetailerCatalogIngestion(entry, scopedHttp, shopify, {
        retailerId: candidate.retailerId,
        cachedDiscovery: toCachedDiscovery(candidate),
        skipDiscoveryIfCached: true,
        maxPages: maxPagesPerRetailer,
        pageSize: effectiveRefreshPageSize(candidate.preferredPageSize, defaultPageSize, candidate.maxResponsePageSize),
        preserveExistingInventory: true,
        collectOffers: false,
        extractedAt: nowFn().toISOString(),
        pool,
        workerId: claim.workerId,
        signal,
      });

      const httpMetrics = scopedHttp.getMetrics();
      const requestsSent = httpMetrics.requestsSent;
      const http304Count = httpMetrics.responses304;
      const failedRequests = httpMetrics.failedRequests;

      const errorCode = outcome.errorCode ?? null;
      if (isAccessDenialOutcome(outcome)) {
        const pausedUntilDate = new Date(nowFn().getTime() + accessDenialPauseHours * 3_600_000);
        await failScrapeJobTerminal(
          {
            ...ownership,
            errorMessage: outcome.errorMessage ?? "Access denied during price refresh",
          },
          pool,
        );
        await pool.query(
          `UPDATE retailers
           SET refresh_paused_until = $2::timestamptz,
               next_refresh_at = $2::timestamptz,
               consecutive_failures = consecutive_failures + 1,
               last_refresh_error = $3,
               retailer_lifecycle_status = 'REQUIRES_AUTHORIZED_ACCESS',
               updated_at = clock_timestamp()
           WHERE id = $1::bigint`,
          [candidate.retailerId, pausedUntilDate.toISOString(), outcome.errorMessage ?? "Access denied"],
        );
        return {
          retailerId: candidate.retailerId,
          slug: candidate.slug,
          jobId: claim.id,
          status: "PAUSED_ACCESS_DENIED",
          pagesFetched: outcome.pagesFetched,
          notModifiedPages: outcome.notModifiedPages,
          requestsSent,
          http304Count,
          failedRequests,
          offersProcessed: outcome.offersProcessedCount,
          priceHistoryWritten: outcome.persistence.priceHistoryWritten,
          unchangedSnapshotsSkipped: outcome.persistence.unchangedSnapshotsSkipped,
          listingsNewlyFresh: outcome.persistence.listingsNewlyFresh,
          delistedCount: outcome.persistence.delistedCount,
          retryDelaySeconds: null,
          pausedUntil: pausedUntilDate.toISOString(),
          errorCode,
          errorMessage: outcome.errorMessage,
        };
      }

      if (errorCode === "RATE_LIMITED" || (outcome.retryAfterMs ?? 0) > 0) {
        const limited = await handleRateLimited({
          candidate, ownership, scopedHttp, errorMessage: outcome.errorMessage, fallbackRetryAfterMs: outcome.retryAfterMs ?? null,
        });
        const delaySeconds = limited.pauseSeconds;
        return {
          retailerId: candidate.retailerId,
          slug: candidate.slug,
          jobId: claim.id,
          status: limited.jobStatus === "FAILED" ? "FAILED" : "RATE_LIMITED",
          pagesFetched: outcome.pagesFetched,
          notModifiedPages: outcome.notModifiedPages,
          requestsSent,
          http304Count,
          failedRequests,
          offersProcessed: outcome.offersProcessedCount,
          priceHistoryWritten: outcome.persistence.priceHistoryWritten,
          unchangedSnapshotsSkipped: outcome.persistence.unchangedSnapshotsSkipped,
          listingsNewlyFresh: outcome.persistence.listingsNewlyFresh,
          delistedCount: outcome.persistence.delistedCount,
          retryDelaySeconds: delaySeconds,
          pausedUntil: null,
          errorCode,
          errorMessage: outcome.errorMessage,
        };
      }

      if (outcome.responseTooLargeAtMinimum) {
        // Even the smallest page exceeds the response size limit. Do not retry every few minutes:
        // end the job and pause the retailer with a growing backoff until an operator reviews it.
        const pauseHours = responseTooLargePauseHours(candidate.consecutiveFailures);
        const pausedUntilDate = new Date(nowFn().getTime() + pauseHours * 3_600_000);
        await failScrapeJobTerminal(
          { ...ownership, errorMessage: outcome.errorMessage ?? "Response exceeds size limit at minimum page size" },
          pool,
        );
        await pool.query(
          `UPDATE retailers
           SET refresh_paused_until = $2::timestamptz, next_refresh_at = $2::timestamptz,
               consecutive_failures = consecutive_failures + 1, last_refresh_error = $3,
               retailer_lifecycle_status = 'UNSUPPORTED', updated_at = clock_timestamp()
           WHERE id = $1::bigint`,
          [candidate.retailerId, pausedUntilDate.toISOString(), outcome.errorMessage ?? "Response exceeds size limit at minimum page size"],
        );
        return {
          retailerId: candidate.retailerId, slug: candidate.slug, jobId: claim.id, status: "FAILED",
          pagesFetched: outcome.pagesFetched, notModifiedPages: outcome.notModifiedPages,
          requestsSent, http304Count, failedRequests, offersProcessed: outcome.offersProcessedCount,
          priceHistoryWritten: outcome.persistence.priceHistoryWritten,
          unchangedSnapshotsSkipped: outcome.persistence.unchangedSnapshotsSkipped,
          listingsNewlyFresh: outcome.persistence.listingsNewlyFresh,
          delistedCount: outcome.persistence.delistedCount, retryDelaySeconds: null,
          pausedUntil: pausedUntilDate.toISOString(), errorCode, errorMessage: outcome.errorMessage,
        };
      }

      if (outcome.paginationStatus === "INTERRUPTED" && errorCode !== "BUDGET_EXCEEDED") {
        const abortedBySignal = Boolean(options.signal?.aborted);
        const delaySeconds = abortedBySignal
          ? 1
          : computeJitteredBackoffSeconds(
              claim.attemptCount,
              retryBaseSeconds,
              retryMaxSeconds,
              retryJitterRatio,
              randomFn,
            );
        const updatedJob = await failScrapeJobWithDelay(
          {
            ...ownership,
            errorMessage: outcome.errorMessage ?? "Refresh interrupted",
            retryDelaySeconds: delaySeconds,
          },
          pool,
        );
        if (!abortedBySignal) {
          await pool.query(
            `UPDATE retailers
             SET next_refresh_at = $4::timestamptz + ($2::int * interval '1 second'),
                 consecutive_failures = consecutive_failures + 1,
                 last_refresh_error = $3,
                 updated_at = clock_timestamp()
             WHERE id = $1::bigint`,
            [
              candidate.retailerId,
              delaySeconds,
              outcome.errorMessage ?? "Refresh interrupted",
              nowFn().toISOString(),
            ],
          );
        }
        return {
          retailerId: candidate.retailerId,
          slug: candidate.slug,
          jobId: claim.id,
          status: updatedJob.status === "FAILED" ? "FAILED" : "RETRY_SCHEDULED",
          pagesFetched: outcome.pagesFetched,
          notModifiedPages: outcome.notModifiedPages,
          requestsSent,
          http304Count,
          failedRequests,
          offersProcessed: outcome.offersProcessedCount,
          priceHistoryWritten: outcome.persistence.priceHistoryWritten,
          unchangedSnapshotsSkipped: outcome.persistence.unchangedSnapshotsSkipped,
          listingsNewlyFresh: outcome.persistence.listingsNewlyFresh,
          delistedCount: outcome.persistence.delistedCount,
          retryDelaySeconds: delaySeconds,
          pausedUntil: null,
          errorCode,
          errorMessage: outcome.errorMessage,
        };
      }

      await completeScrapeJob(ownership, pool);
      const intervalHours = candidate.refreshIntervalHours ?? options.defaultRefreshIntervalHours ?? DEFAULT_REFRESH_INTERVAL_HOURS;
      const isPartial = outcome.paginationStatus === "CAPPED" || errorCode === "BUDGET_EXCEEDED";
      const completedAtIso = nowFn().toISOString();
      // A completed pass is next due one interval after it *started* (its first pages were
      // refreshed then), never earlier than 5 minutes from now.
      await pool.query(
        `UPDATE retailers
         SET last_refreshed_at = CASE WHEN $4 THEN last_refreshed_at ELSE $3::timestamptz END,
             next_refresh_at = CASE
               WHEN $4 THEN $3::timestamptz + interval '5 minutes'
               ELSE GREATEST(
                 $3::timestamptz + interval '5 minutes',
                 COALESCE(
                   (SELECT c.started_at FROM catalog_scan_checkpoints c
                    WHERE c.retailer_id = $1::bigint AND c.scan_status IN ('EXHAUSTED', 'EMPTY')
                      AND c.started_at <= $3::timestamptz),
                   $3::timestamptz
                 ) + $2::int * interval '1 hour')
             END,
             refresh_paused_until = NULL,
             consecutive_failures = 0,
             last_refresh_error = NULL,
             rate_limited_until = NULL,
             rate_limit_strikes = 0,
             response_size_unsupported_at = NULL,
             updated_at = clock_timestamp()
         WHERE id = $1::bigint`,
        [candidate.retailerId, intervalHours, completedAtIso, isPartial],
      );


      return {
        retailerId: candidate.retailerId,
        slug: candidate.slug,
        jobId: claim.id,
        status: isPartial ? "PARTIAL" : "SUCCEEDED",
        pagesFetched: outcome.pagesFetched,
        notModifiedPages: outcome.notModifiedPages,
        requestsSent,
        http304Count,
        failedRequests,
        offersProcessed: outcome.offersProcessedCount,
        priceHistoryWritten: outcome.persistence.priceHistoryWritten,
        unchangedSnapshotsSkipped: outcome.persistence.unchangedSnapshotsSkipped,
          listingsNewlyFresh: outcome.persistence.listingsNewlyFresh,
        delistedCount: outcome.persistence.delistedCount,
        retryDelaySeconds: null,
        pausedUntil: null,
        errorCode,
        errorMessage: outcome.errorMessage,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const delaySeconds = computeJitteredBackoffSeconds(
        claim.attemptCount,
        retryBaseSeconds,
        retryMaxSeconds,
        retryJitterRatio,
        randomFn,
      );
      const failedJob = await failScrapeJobWithDelay(
        {
          ...ownership,
          errorMessage: message,
          retryDelaySeconds: delaySeconds,
        },
        pool,
      ).catch(() => null);
      if (failedJob) await pool.query(
        `UPDATE retailers
         SET consecutive_failures = consecutive_failures + 1,
             last_refresh_error = $2,
             next_refresh_at = clock_timestamp() + ($3::int * interval '1 second'),
             updated_at = clock_timestamp()
         WHERE id = $1::bigint`,
        [candidate.retailerId, message, delaySeconds],
      ).catch(() => {});
      const catchHttp = scopedHttp.getMetrics();
      return {
        retailerId: candidate.retailerId,
        slug: candidate.slug,
        jobId: claim.id,
        status: failedJob?.status === "PENDING" ? "RETRY_SCHEDULED" : "FAILED",
        pagesFetched: 0,
        notModifiedPages: 0,
        requestsSent: catchHttp.requestsSent,
        http304Count: catchHttp.responses304,
        failedRequests: catchHttp.failedRequests,
        offersProcessed: 0,
        priceHistoryWritten: 0,
        unchangedSnapshotsSkipped: 0,
        delistedCount: 0,
        retryDelaySeconds: delaySeconds,
        pausedUntil: null,
        errorCode: null,
        errorMessage: message,
      };
    } finally {
      clearInterval(leaseTimer);
      runningPlatformByRetailer.delete(candidate.retailerId);
    }
  };

  // A recovery probe holds a session-level advisory lock on its platform's probe slot for its whole
  // run, so worker processes never probe the same platform at the same time. Under the lock the
  // platform is re-checked (another process may have finished a probe since this cycle was planned)
  // and the outcome is recorded before the lock is released, so a later holder always sees it.
  // A crashed holder's lock ends with its database session.
  const runRecoveryProbe = async (idx: number, platform: string): Promise<RetailerRefreshExecutionResult | null> => {
    const target = workQueue[idx]!;
    const key = recoveryProbeLockKey(platform);
    const lockClient = await pool.connect();
    let locked = false;
    let releaseError: Error | undefined;
    try {
      locked = (await lockClient.query<{ ok: boolean }>(
        `SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok`, [key],
      )).rows[0]?.ok === true;
      if (!locked) {
        summary.recoveryProbes.push({ platform, slug: target.candidate.slug, outcome: "SLOT_TAKEN" });
        return null;
      }
      if (!(await loadPlatformsAwaitingRecovery(lockClient, nowFn())).has(platform)) {
        summary.recoveryProbes.push({ platform, slug: target.candidate.slug, outcome: "ALREADY_RESOLVED" });
        return null;
      }
      let res: RetailerRefreshExecutionResult | null = null;
      try {
        res = await runJob(idx);
      } finally {
        // An inconclusive probe that reached the platform (or a probe job that threw after sending)
        // must not be followed at once by another probe: hold the platform for the base duration.
        const evidence = probeEvidence.get(target.candidate.retailerId) ?? { catalogOk: 0, rateLimited: 0 };
        const sent = (budgetsByRetailer.get(target.candidate.retailerId)?.used ?? 0) > 0;
        let outcome: RecoveryProbeOutcome = "INCONCLUSIVE";
        if (evidence.rateLimited > 0 || res?.status === "RATE_LIMITED" || res?.errorCode === "RATE_LIMITED") {
          outcome = "STILL_THROTTLED";
        } else if (evidence.catalogOk > 0) {
          outcome = "RECOVERED";
          await markPlatformRecovered(lockClient, platform, `Recovery probe succeeded (${target.candidate.slug})`);
        } else if (sent) {
          const holdUntil = await holdPlatformAfterInconclusiveProbe(
            lockClient, platform, platformCooldownBaseSeconds,
            `Recovery probe inconclusive (${target.candidate.slug}${res?.errorCode ? `: ${res.errorCode}` : ""}); next probe after the hold`,
          );
          if (holdUntil) summary.platformCooldowns[platform] = holdUntil.toISOString();
        }
        if (res || sent) summary.recoveryProbes.push({ platform, slug: target.candidate.slug, outcome });
      }
      return res;
    } catch (error) {
      releaseError = error instanceof Error ? error : new Error(String(error));
      throw error;
    } finally {
      if (locked) {
        await lockClient.query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [key]).catch((error: unknown) => {
          // Destroying the connection ends the session and with it the lock.
          releaseError = error instanceof Error ? error : new Error(String(error));
        });
      }
      lockClient.release(releaseError);
    }
  };

  const workerResults = await runWithBoundedConcurrency(
    workerIndices,
    workerCount,
    async (idx, _workerSlot): Promise<RetailerRefreshExecutionResult | null> => {
      const candidate = workQueue[idx]!.candidate;
      if (probeRetailerIds.has(candidate.retailerId) && awaitingRecovery.has(candidate.platform)) {
        return runRecoveryProbe(idx, candidate.platform);
      }
      return runJob(idx);
    },
  );

  for (const res of workerResults) {
    if (!res) continue;
    summary.results.push(res);
    summary.processedJobs++;
    if (res.status === "SUCCEEDED") summary.succeededJobs++;
    else if (res.status === "PARTIAL") summary.partialJobs++;
    else if (res.status === "RATE_LIMITED") summary.rateLimitedJobs++;
    else if (res.status === "PAUSED_ACCESS_DENIED") summary.pausedRetailers++;
    else if (res.status === "RETRY_SCHEDULED") summary.retriedJobs++;
    else if (res.status === "FAILED") summary.failedJobs++;
  }

  return summary;
}

export interface SchedulerMonitoringSnapshot {
  sampledAt: string;
  activeUsRetailers: number;
  overdueUsRetailers: number;
  activeUsUsdListings: number;
  fresh24hListings: number;
  fresh24hPct: number;
  /**
   * Active US/USD listings outside the 24-hour freshness window (never checked included).
   * Optional because soak samples recorded before these fields existed do not carry them.
   */
  staleListings?: number;
  /** Fresh listings whose 24-hour window closes within the next hour / six hours: the refresh deadline queue. */
  expiringWithin1h?: number;
  expiringWithin6h?: number;
  expiredRunningLeases: number;
}

export interface AutomatedRefreshOptions extends PriceRefreshSchedulerOptions {
  cycles?: number;
  intervalSeconds?: number;
  /**
   * Pause used instead of intervalSeconds while due retailers were left unselected by the last
   * cycle. Per-host pacing is unaffected: a partially refreshed retailer is not due again for
   * 5 minutes, and per-retailer request budgets still apply. Unset keeps a fixed interval.
   */
  backlogIntervalSeconds?: number;
  maxRuntimeSeconds?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onCycleComplete?: (entry: {
    cycle: number;
    durationMs: number;
    offersPerSecond: number;
    httpFailureRate: number;
    summary: PriceRefreshCycleSummary;
    snapshot: SchedulerMonitoringSnapshot;
  }) => void;
  /**
   * When set, a cycle that throws (e.g. a transient database outage) is reported through
   * onCycleError and retried after a linear backoff instead of ending the run. The error is
   * rethrown once this many consecutive cycles have failed, so a supervisor can restart the
   * process. Unset keeps the original fail-fast behaviour.
   */
  maxConsecutiveCycleFailures?: number;
  onCycleError?: (info: { cycle: number; consecutiveFailures: number; backoffMs: number; error: unknown }) => void;
}

/** Longest pause between retries of a failing daemon cycle. */
export const MAX_CYCLE_FAILURE_BACKOFF_MS = 15 * 60_000;

export interface AutomatedRefreshReport {
  aborted: boolean;
  cyclesExecuted: number;
  totalDurationMs: number;
  totalOffersProcessed: number;
  totalRequestsSent: number;
  totalFailedRequests: number;
  lastSnapshot: SchedulerMonitoringSnapshot | null;
  cycles: Array<{
    cycle: number;
    durationMs: number;
    offersPerSecond: number;
    httpFailureRate: number;
    summary: PriceRefreshCycleSummary;
    snapshot: SchedulerMonitoringSnapshot;
  }>;
}

export async function collectSchedulerMonitoringSnapshot(
  db: QueryExecutor,
): Promise<SchedulerMonitoringSnapshot> {
  const { rows } = await db.query<{
    active_us_retailers: number;
    overdue_us_retailers: number;
    active_us_usd_listings: number;
    fresh_24h_listings: number;
    expiring_1h: number;
    expiring_6h: number;
    expired_running_leases: number;
  }>(`
    SELECT
      (SELECT count(*)::int FROM retailers WHERE is_active = TRUE AND country_code = 'US') AS active_us_retailers,
      (
        SELECT count(*)::int
        FROM retailers
        WHERE is_active = TRUE
          AND country_code = 'US'
          AND discovery_endpoint IS NOT NULL
          AND (refresh_paused_until IS NULL OR refresh_paused_until <= now())
          AND COALESCE(next_refresh_at, created_at) <= now() - (refresh_interval_hours * interval '1 hour')
      ) AS overdue_us_retailers,
      f.active_us_usd_listings,
      f.fresh_24h_listings,
      f.expiring_1h,
      f.expiring_6h,
      (
        SELECT count(*)::int
        FROM scrape_jobs
        WHERE status = 'RUNNING' AND lease_expires_at <= now()
      ) AS expired_running_leases
    FROM (
      -- One pass over the listings for the denominator, the fresh count and the deadline queue.
      SELECT
        count(*)::int AS active_us_usd_listings,
        count(*) FILTER (WHERE l.last_checked_at BETWEEN now() - interval '24 hours' AND now())::int AS fresh_24h_listings,
        count(*) FILTER (WHERE l.last_checked_at BETWEEN now() - interval '24 hours' AND now() - interval '23 hours')::int AS expiring_1h,
        count(*) FILTER (WHERE l.last_checked_at BETWEEN now() - interval '24 hours' AND now() - interval '18 hours')::int AS expiring_6h
      FROM listings l
      JOIN retailers r ON r.id = l.retailer_id
      WHERE l.is_active = TRUE AND r.is_active = TRUE AND r.country_code = 'US' AND l.latest_currency = 'USD'
    ) f
  `);
  const row = rows[0]!;
  const fresh24hPct =
    row.active_us_usd_listings > 0
      ? Number(((row.fresh_24h_listings * 100) / row.active_us_usd_listings).toFixed(2))
      : 100;
  return {
    sampledAt: new Date().toISOString(),
    activeUsRetailers: row.active_us_retailers,
    overdueUsRetailers: row.overdue_us_retailers,
    activeUsUsdListings: row.active_us_usd_listings,
    fresh24hListings: row.fresh_24h_listings,
    fresh24hPct,
    staleListings: row.active_us_usd_listings - row.fresh_24h_listings,
    expiringWithin1h: row.expiring_1h,
    expiringWithin6h: row.expiring_6h,
    expiredRunningLeases: row.expired_running_leases,
  };
}

function defaultAbortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Runs bounded recurring refresh cycles with per-cycle freshness/fairness monitoring.
 */
export async function runAutomatedRefreshScheduler(
  options: AutomatedRefreshOptions,
): Promise<AutomatedRefreshReport> {
  const startMs = Date.now();
  const maxCycles = options.cycles ?? Number.POSITIVE_INFINITY;
  const intervalMs = Math.max(0, Math.floor((options.intervalSeconds ?? 300) * 1000));
  const maxRuntimeMs =
    options.maxRuntimeSeconds !== undefined ? Math.max(1000, Math.floor(options.maxRuntimeSeconds * 1000)) : null;
  const sleep = options.sleep ?? defaultAbortableSleep;

  const report: AutomatedRefreshReport = {
    aborted: false,
    cyclesExecuted: 0,
    totalDurationMs: 0,
    totalOffersProcessed: 0,
    totalRequestsSent: 0,
    totalFailedRequests: 0,
    lastSnapshot: null,
    cycles: [],
  };

  // One client for every cycle: robots.txt (cached for a day) and per-host pacing carry over, instead
  // of robots.txt being fetched again by each cycle's fresh client.
  const cycleOptions: PriceRefreshSchedulerOptions = options.httpClient || options.dryRun
    ? options
    : { ...options, httpClient: createRefreshHttpClient({ retryJitterRatio: options.retryJitterRatio ?? 0.25, random: options.random ?? Math.random }) };

  let consecutiveFailures = 0;
  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    if (options.signal?.aborted) {
      report.aborted = true;
      break;
    }
    if (maxRuntimeMs !== null && Date.now() - startMs >= maxRuntimeMs) {
      break;
    }

    const cycleStart = Date.now();
    let summary: PriceRefreshCycleSummary;
    let snapshot: SchedulerMonitoringSnapshot;
    try {
      summary = await runPriceRefreshCycle(cycleOptions);
      snapshot = await collectSchedulerMonitoringSnapshot(options.pool);
      consecutiveFailures = 0;
    } catch (error) {
      consecutiveFailures++;
      const limit = options.maxConsecutiveCycleFailures;
      if (limit === undefined || consecutiveFailures >= limit || options.signal?.aborted) throw error;
      const backoffMs = Math.min(MAX_CYCLE_FAILURE_BACKOFF_MS, Math.max(intervalMs, 1000) * consecutiveFailures);
      options.onCycleError?.({ cycle, consecutiveFailures, backoffMs, error });
      if (cycle >= maxCycles) throw error;
      await sleep(backoffMs, options.signal);
      continue;
    }
    const durationMs = Math.max(1, Date.now() - cycleStart);
    const cycleOffers = summary.results.reduce((acc, r) => acc + r.offersProcessed, 0);
    const cycleRequests = summary.results.reduce((acc, r) => acc + r.requestsSent, 0);
    const cycleFailures = summary.results.reduce((acc, r) => acc + r.failedRequests, 0);

    const entry = {
      cycle,
      durationMs,
      offersPerSecond: Number((cycleOffers / (durationMs / 1000)).toFixed(2)),
      httpFailureRate: cycleRequests > 0 ? Number((cycleFailures / cycleRequests).toFixed(4)) : 0,
      summary,
      snapshot,
    };

    report.cyclesExecuted++;
    report.totalOffersProcessed += cycleOffers;
    report.totalRequestsSent += cycleRequests;
    report.totalFailedRequests += cycleFailures;
    report.lastSnapshot = snapshot;
    if (Number.isFinite(maxCycles)) report.cycles.push(entry);
    options.onCycleComplete?.(entry);

    if (summary.aborted || options.signal?.aborted) {
      report.aborted = true;
      break;
    }
    if (cycle >= maxCycles) break;
    const hasBacklog = summary.dueRetailersTotal > summary.plannedCount;
    const pauseMs = hasBacklog && options.backlogIntervalSeconds !== undefined
      ? Math.max(0, Math.floor(options.backlogIntervalSeconds * 1000))
      : intervalMs;
    if (maxRuntimeMs !== null && Date.now() - startMs + pauseMs >= maxRuntimeMs) {
      break;
    }

    await sleep(pauseMs, options.signal);
  }

  report.totalDurationMs = Date.now() - startMs;
  return report;
}

// Keep unused adapter references clear for tree-shaking / documentation.
export { JsonLdSitemapAdapter, ShopifyAdapter };
