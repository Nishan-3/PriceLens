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
  RequestBudget,
  runWithBoundedConcurrency,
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
import type { CachedRetailerDiscovery } from "./tcgPersistenceService.js";

export const DEFAULT_REFRESH_INTERVAL_HOURS = 24;
export const MIN_CONSERVATIVE_REFRESH_HOURS = 12;
export const DEFAULT_LEASE_SECONDS = 120;
export const DEFAULT_ACCESS_DENIAL_PAUSE_HOURS = 24;
export const DEFAULT_RETRY_BASE_SECONDS = 30;
export const DEFAULT_RETRY_MAX_SECONDS = 3600;

export interface RetailerRefreshCandidate {
  retailerId: string;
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
  consecutiveFailures: number;
  refreshMaxRequests: number | null;
  refreshMaxConcurrency: number;
  paginationLimitReached: boolean;
  hasDueSubfeeds: boolean;
  hasRunningJob: boolean;
  pendingJobId: string | null;
  pendingJobScheduledAt: Date | null;
  pendingJobNextAttemptAt: Date | null;
}

export interface RefreshPlanEntry {
  retailerId: string;
  slug: string;
  name: string;
  targetUrl: string | null;
  action: "ENQUEUE" | "RECLAIM_PENDING" | "SKIP_PAUSED" | "SKIP_NOT_DUE" | "SKIP_ACTIVE_JOB" | "SKIP_NOT_INDEXABLE";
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
  random?: () => number;
  now?: () => Date;
  signal?: AbortSignal;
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
 * SQL form of subfeedDeadlineMs(sf) <= now for a catalog_subfeed_checkpoints row `sf` joined to its
 * retailer `r`. Keep in step with tcgCatalogRunner.subfeedDeadlineMs (a parity test checks both).
 */
export const SUBFEED_DUE_SQL = `(
  CASE
    WHEN sf.scan_status = 'BLOCKED' THEN FALSE
    WHEN sf.scan_status = 'INTERRUPTED' THEN CASE
      WHEN coalesce(sf.last_error, '') LIKE 'RESPONSE_TOO_LARGE_AT_MINIMUM_PAGE_SIZE%'
        THEN coalesce(sf.updated_at, '-infinity') <= now() - interval '24 hours'
      -- Shopify's depth limit: a complete capped pass, due one interval after the pass started.
      WHEN coalesce(sf.last_error, '') ~ '^HTTP 400\\M' AND sf.next_cursor IS NULL
           AND sf.next_page > floor(25000.0 / greatest(sf.page_size, 1))
        THEN coalesce(sf.scan_started_at, sf.last_synced_at, '-infinity') <= now() - (r.refresh_interval_hours * interval '1 hour')
      -- Any other HTTP 400: retried once per interval.
      WHEN coalesce(sf.last_error, '') ~ '^HTTP 400\\M'
        THEN coalesce(sf.updated_at, '-infinity') <= now() - (r.refresh_interval_hours * interval '1 hour')
      ELSE TRUE
    END
    WHEN sf.scan_status IN ('EXHAUSTED', 'EMPTY')
      THEN coalesce(sf.scan_started_at, sf.last_synced_at, '-infinity') <= now() - (r.refresh_interval_hours * interval '1 hour')
    ELSE TRUE
  END)`;

export async function loadRetailerRefreshCandidates(
  db: QueryExecutor,
  filter: {
    retailerId?: string | undefined;
    retailerSlug?: string | undefined;
    retailerSlugs?: readonly string[] | undefined;
  } = {},
): Promise<RetailerRefreshCandidate[]> {
  const conditions: string[] = [`r.is_active = TRUE`];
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
    discovery_reason: string | null;
    preferred_page_size: number | null;
    max_response_page_size: number | null;
    retailer_lifecycle_status: string;
    refresh_interval_hours: number;
    last_refreshed_at: Date | null;
    next_refresh_at: Date | null;
    refresh_paused_until: Date | null;
    consecutive_failures: number;
    refresh_max_requests: number | null;
    refresh_max_concurrency: number;
    pagination_limit_reached: boolean;
    has_due_subfeeds: boolean;
    has_running_job: boolean;
    pending_job_id: string | null;
    pending_job_scheduled_at: Date | null;
    pending_job_next_attempt_at: Date | null;
  }>(
    `WITH scope AS MATERIALIZED (
       SELECT r.* FROM retailers r WHERE ${conditions.join(" AND ")}
     ), stale AS MATERIALIZED (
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
     ) SELECT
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
               AND ${SUBFEED_DUE_SQL}
           ) OR NOT EXISTS (SELECT 1 FROM catalog_subfeed_checkpoints sf WHERE sf.retailer_id = r.id)`
         : "FALSE"} AS has_due_subfeeds,
       r.retailer_lifecycle_status,
       r.refresh_interval_hours,
       r.last_refreshed_at,
       r.next_refresh_at,
       r.refresh_paused_until,
       r.consecutive_failures,
       r.refresh_max_requests,
       r.refresh_max_concurrency,
       EXISTS (
         SELECT 1 FROM scrape_jobs j
         WHERE j.retailer_id = r.id AND j.status = 'RUNNING'
       ) AS has_running_job,
       pj.id::text AS pending_job_id,
       pj.scheduled_at AS pending_job_scheduled_at,
       pj.next_attempt_at AS pending_job_next_attempt_at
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
    consecutiveFailures: row.consecutive_failures,
    refreshMaxRequests: row.refresh_max_requests,
    refreshMaxConcurrency: row.refresh_max_concurrency,
    paginationLimitReached: row.pagination_limit_reached,
    hasDueSubfeeds: row.has_due_subfeeds,
    hasRunningJob: row.has_running_job,
    pendingJobId: row.pending_job_id,
    pendingJobScheduledAt: row.pending_job_scheduled_at,
    pendingJobNextAttemptAt: row.pending_job_next_attempt_at,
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

function evaluateCandidatePlan(
  candidate: RetailerRefreshCandidate,
  now: Date,
  force: boolean,
  enableShopifySubfeeds = true,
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

  const baseHttpClient =
    options.httpClient ??
    new PoliteHttpClient({
      minHostDelayMs: 1_000,
      maxConcurrentPerHost: 1,
      maxRetries: 2,
      retryJitterRatio,
      random: randomFn,
    });

  // 1. Recover expired leases safely before planning or claiming new work.
  let recoveredExpiredJobs = 0;
  if (!dryRun && !options.signal?.aborted) {
    const recovered = await recoverExpiredScrapeJobs(pool, options);
    recoveredExpiredJobs = recovered.length;
  }

  // 2. Load candidate retailers and build refresh plan.
  const candidates = await loadRetailerRefreshCandidates(pool, {
    retailerId: options.retailerId,
    retailerSlug: options.retailerSlug,
    retailerSlugs: options.retailerSlugs,
  });

  const enableShopifySubfeeds = options.enableShopifySubfeeds !== false;
  const now = nowFn();
  const fullPlan = candidates.map(c => evaluateCandidatePlan(c, now, force, enableShopifySubfeeds));
  const allDueEntries = fullPlan.filter(p => p.action === "ENQUEUE" || p.action === "RECLAIM_PENDING");
  const dueEntries = allDueEntries.slice(0, maxRetailers);
  const candidateById = new Map(candidates.map(c => [c.retailerId, c]));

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
    plan: fullPlan,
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
  const budgetsByRetailer = new Map<string, RequestBudget>();
  for (const { candidate } of workQueue) {
    if (!budgetsByRetailer.has(candidate.retailerId)) {
      const effectiveBudget =
        candidate.refreshMaxRequests !== null
          ? Math.min(candidate.refreshMaxRequests, defaultMaxRequests)
          : defaultMaxRequests;
      budgetsByRetailer.set(candidate.retailerId, new RequestBudget(effectiveBudget));
    }
  }

  // 4. Process claimed jobs with bounded worker concurrency and lease renewal.
  const workerCount = Math.min(concurrency, Math.max(1, workQueue.length));
  const workerIndices = Array.from({ length: workQueue.length }, (_, i) => i);

  const workerResults = await runWithBoundedConcurrency(
    workerIndices,
    workerCount,
    async (idx, _workerSlot): Promise<RetailerRefreshExecutionResult | null> => {
      if (options.signal?.aborted) {
        summary.aborted = true;
        return null;
      }

      const target = workQueue[idx]!;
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
      });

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
          });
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
              delistedCount: 0, retryDelaySeconds: null,
              pausedUntil: pausedUntilDate.toISOString(),
              errorCode: subRes.errorCode, errorMessage: subRes.errorMessage,
            };
          }
          if (subRes.errorCode === "RATE_LIMITED" || (subRes.retryAfterMs ?? 0) > 0) {
            const backoffSeconds = computeJitteredBackoffSeconds(
              claim.attemptCount, retryBaseSeconds, retryMaxSeconds, retryJitterRatio, randomFn,
            );
            const delaySeconds = Math.max(backoffSeconds, subRes.retryAfterMs ? Math.ceil(subRes.retryAfterMs / 1000) : 0);
            const updatedJob = await failScrapeJobWithDelay(
              { ...ownership, errorMessage: subRes.errorMessage ?? "HTTP 429 rate limited", retryDelaySeconds: delaySeconds },
              pool,
            );
            await pool.query(
              `UPDATE retailers
               SET next_refresh_at = $4::timestamptz + ($2::int * interval '1 second'),
                   consecutive_failures = consecutive_failures + 1, last_refresh_error = $3,
                   retailer_lifecycle_status = 'RATE_LIMITED', updated_at = clock_timestamp()
               WHERE id = $1::bigint`,
              [candidate.retailerId, delaySeconds, subRes.errorMessage ?? "HTTP 429 rate limited", nowFn().toISOString()],
            );
            return {
              retailerId: candidate.retailerId, slug: candidate.slug, jobId: claim.id,
              status: updatedJob.status === "FAILED" ? "FAILED" : "RATE_LIMITED",
              pagesFetched: subRes.pagesFetched, notModifiedPages: subRes.notModifiedPages,
              requestsSent: subHttp.requestsSent, http304Count: subHttp.responses304,
              failedRequests: subHttp.failedRequests, offersProcessed: subRes.offersProcessedCount,
              priceHistoryWritten: subRes.persistence.priceHistoryWritten,
              unchangedSnapshotsSkipped: subRes.persistence.unchangedSnapshotsSkipped,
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
            delistedCount: outcome.persistence.delistedCount,
            retryDelaySeconds: null,
            pausedUntil: pausedUntilDate.toISOString(),
            errorCode,
            errorMessage: outcome.errorMessage,
          };
        }

        if (errorCode === "RATE_LIMITED" || (outcome.retryAfterMs ?? 0) > 0) {
          const backoffSeconds = computeJitteredBackoffSeconds(
            claim.attemptCount,
            retryBaseSeconds,
            retryMaxSeconds,
            retryJitterRatio,
            randomFn,
          );
          const retryAfterSeconds = outcome.retryAfterMs ? Math.ceil(outcome.retryAfterMs / 1000) : 0;
          const delaySeconds = Math.max(backoffSeconds, retryAfterSeconds);
          const updatedJob = await failScrapeJobWithDelay(
            {
              ...ownership,
              errorMessage: outcome.errorMessage ?? "HTTP 429 rate limited",
              retryDelaySeconds: delaySeconds,
            },
            pool,
          );
          await pool.query(
            `UPDATE retailers
             SET next_refresh_at = $4::timestamptz + ($2::int * interval '1 second'),
                 consecutive_failures = consecutive_failures + 1,
                 last_refresh_error = $3,
                 retailer_lifecycle_status = 'RATE_LIMITED',
                 updated_at = clock_timestamp()
             WHERE id = $1::bigint`,
            [
              candidate.retailerId,
              delaySeconds,
              outcome.errorMessage ?? "HTTP 429 rate limited",
              nowFn().toISOString(),
            ],
          );
          return {
            retailerId: candidate.retailerId,
            slug: candidate.slug,
            jobId: claim.id,
            status: updatedJob.status === "FAILED" ? "FAILED" : "RATE_LIMITED",
            pagesFetched: outcome.pagesFetched,
            notModifiedPages: outcome.notModifiedPages,
            requestsSent,
            http304Count,
            failedRequests,
            offersProcessed: outcome.offersProcessedCount,
            priceHistoryWritten: outcome.persistence.priceHistoryWritten,
            unchangedSnapshotsSkipped: outcome.persistence.unchangedSnapshotsSkipped,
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
      }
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
      (
        SELECT count(*)::int
        FROM listings l
        JOIN retailers r ON r.id = l.retailer_id
        WHERE l.is_active = TRUE AND r.is_active = TRUE AND r.country_code = 'US' AND l.latest_currency = 'USD'
      ) AS active_us_usd_listings,
      (
        SELECT count(*)::int
        FROM listings l
        JOIN retailers r ON r.id = l.retailer_id
        WHERE l.is_active = TRUE AND r.is_active = TRUE AND r.country_code = 'US' AND l.latest_currency = 'USD'
          AND l.last_checked_at IS NOT NULL
          AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
      ) AS fresh_24h_listings,
      (
        SELECT count(*)::int
        FROM scrape_jobs
        WHERE status = 'RUNNING' AND lease_expires_at <= now()
      ) AS expired_running_leases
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
      summary = await runPriceRefreshCycle(options);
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
