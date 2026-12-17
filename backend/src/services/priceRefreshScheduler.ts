import pg from "pg";
import { JsonLdSitemapAdapter } from "../ingestion/jsonLdSitemapAdapter.js";
import {
  isIndexableDiscoveryStatus,
  type PlatformType,
} from "../ingestion/platformDetector.js";
import type { RetailerDirectoryEntry } from "../ingestion/retailerDirectory.js";
import { ShopifyAdapter } from "../ingestion/shopifyAdapter.js";
import { runRetailerCatalogIngestion, type CatalogRunOutcome } from "../ingestion/tcgCatalogRunner.js";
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
  retailerLifecycleStatus: string;
  refreshIntervalHours: number;
  lastRefreshedAt: Date | null;
  nextRefreshAt: Date | null;
  refreshPausedUntil: Date | null;
  consecutiveFailures: number;
  refreshMaxRequests: number | null;
  refreshMaxConcurrency: number;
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
  enqueuedJobs: number;
  reclaimedPendingJobs: number;
  duplicateJobsPrevented: number;
  processedJobs: number;
  succeededJobs: number;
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
    retailer_lifecycle_status: string;
    refresh_interval_hours: number;
    last_refreshed_at: Date | null;
    next_refresh_at: Date | null;
    refresh_paused_until: Date | null;
    consecutive_failures: number;
    refresh_max_requests: number | null;
    refresh_max_concurrency: number;
    has_running_job: boolean;
    pending_job_id: string | null;
    pending_job_scheduled_at: Date | null;
    pending_job_next_attempt_at: Date | null;
  }>(
    `SELECT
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
       r.preferred_page_size,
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
     FROM retailers r
     LEFT JOIN LATERAL (
       SELECT j.id, j.scheduled_at, j.next_attempt_at
       FROM scrape_jobs j
       WHERE j.retailer_id = r.id
         AND j.status = 'PENDING'
         AND j.attempt_count < j.max_attempts
       ORDER BY j.next_attempt_at ASC, j.id ASC
       LIMIT 1
     ) pj ON TRUE
     WHERE ${conditions.join(" AND ")}
     ORDER BY r.next_refresh_at ASC NULLS FIRST, r.id ASC`,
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
    retailerLifecycleStatus: row.retailer_lifecycle_status,
    refreshIntervalHours: row.refresh_interval_hours,
    lastRefreshedAt: row.last_refreshed_at,
    nextRefreshAt: row.next_refresh_at,
    refreshPausedUntil: row.refresh_paused_until,
    consecutiveFailures: row.consecutive_failures,
    refreshMaxRequests: row.refresh_max_requests,
    refreshMaxConcurrency: row.refresh_max_concurrency,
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

  if (!force && candidate.refreshPausedUntil && candidate.refreshPausedUntil > now) {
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

  if (!force && candidate.retailerLifecycleStatus === "REQUIRES_AUTHORIZED_ACCESS") {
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
      reason: `Reclaiming due pending job ${candidate.pendingJobId}`,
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
  if (!dryRun) {
    const recovered = await recoverExpiredScrapeJobs(pool);
    recoveredExpiredJobs = recovered.length;
  }

  // 2. Load candidate retailers and build refresh plan.
  const candidates = await loadRetailerRefreshCandidates(pool, {
    retailerId: options.retailerId,
    retailerSlug: options.retailerSlug,
    retailerSlugs: options.retailerSlugs,
  });

  const now = nowFn();
  const fullPlan = candidates.map(c => evaluateCandidatePlan(c, now, force));
  const dueEntries = fullPlan
    .filter(p => p.action === "ENQUEUE" || p.action === "RECLAIM_PENDING")
    .slice(0, maxRetailers);
  const candidateById = new Map(candidates.map(c => [c.retailerId, c]));

  const summary: PriceRefreshCycleSummary = {
    dryRun,
    aborted: Boolean(options.signal?.aborted),
    recoveredExpiredJobs,
    plannedCount: dueEntries.length,
    enqueuedJobs: 0,
    reclaimedPendingJobs: 0,
    duplicateJobsPrevented: 0,
    processedJobs: 0,
    succeededJobs: 0,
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
        // If a due PENDING job exists from a concurrent enqueue, claimNextScrapeJob will still safely fence it.
        workQueue.push({ jobId: null, candidate });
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
      const leaseTimer = setInterval(() => {
        void renewScrapeJobLease({ ...ownership, leaseSeconds }, pool).catch(() => {
          // Ownership loss or shutdown will be observed when finalizing the job.
        });
      }, renewIntervalMs);
      leaseTimer.unref();

      const budget = budgetsByRetailer.get(candidate.retailerId)!;
      const scopedHttp = baseHttpClient.createScopedClient({
        maxConcurrentPerHost: Math.min(candidate.refreshMaxConcurrency, concurrency),
        requestBudget: budget,
        ...(options.signal ? { signal: options.signal } : {}),
      });

      try {
        const shopify = new ShopifyAdapter(scopedHttp);

        const outcome = await runRetailerCatalogIngestion(entry, scopedHttp, shopify, {
          retailerId: candidate.retailerId,
          cachedDiscovery: toCachedDiscovery(candidate),
          skipDiscoveryIfCached: true,
          maxPages: maxPagesPerRetailer,
          pageSize: Math.min(candidate.preferredPageSize ?? defaultPageSize, defaultPageSize),
          collectOffers: false,
          extractedAt: nowFn().toISOString(),
          pool,
          workerId: claim.workerId,
          ...(options.signal ? { signal: options.signal } : {}),
        });

        const httpMetrics = scopedHttp.getMetrics();
        const requestsSent = httpMetrics.requestsSent;
        const http304Count = httpMetrics.responses304;
        const failedRequests = httpMetrics.blockedErrors + httpMetrics.transientErrors;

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

        if (errorCode === "RATE_LIMITED") {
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
        const intervalHours =
          options.defaultRefreshIntervalHours ?? candidate.refreshIntervalHours ?? DEFAULT_REFRESH_INTERVAL_HOURS;
        const completedAtIso = nowFn().toISOString();
        await pool.query(
          `UPDATE retailers
           SET last_refreshed_at = $3::timestamptz,
               next_refresh_at = $3::timestamptz + ($2::int * interval '1 hour'),
               refresh_paused_until = NULL,
               consecutive_failures = 0,
               last_refresh_error = NULL,
               updated_at = clock_timestamp()
           WHERE id = $1::bigint`,
          [candidate.retailerId, intervalHours, completedAtIso],
        );

        const isPartial = outcome.paginationStatus === "CAPPED" || errorCode === "BUDGET_EXCEEDED";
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
        await failScrapeJobWithDelay(
          {
            ...ownership,
            errorMessage: message,
            retryDelaySeconds: delaySeconds,
          },
          pool,
        ).catch(() => {});
        await pool.query(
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
          status: "RETRY_SCHEDULED",
          pagesFetched: 0,
          notModifiedPages: 0,
          requestsSent: catchHttp.requestsSent,
          http304Count: catchHttp.responses304,
          failedRequests: catchHttp.blockedErrors + catchHttp.transientErrors,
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
    if (res.status === "SUCCEEDED" || res.status === "PARTIAL") summary.succeededJobs++;
    else if (res.status === "RATE_LIMITED") summary.rateLimitedJobs++;
    else if (res.status === "PAUSED_ACCESS_DENIED") summary.pausedRetailers++;
    else if (res.status === "RETRY_SCHEDULED") summary.retriedJobs++;
    else if (res.status === "FAILED") summary.failedJobs++;
  }

  return summary;
}

// Keep unused adapter references clear for tree-shaking / documentation.
export { JsonLdSitemapAdapter, ShopifyAdapter };
