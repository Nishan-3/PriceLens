import "dotenv/config";
import pg from "pg";
import { redactUrlForLog, RotatingJsonlLog } from "../services/refreshRequestLog.js";
import {
  runAutomatedRefreshScheduler,
  runPriceRefreshCycle,
  type RefreshRequestEvent,
} from "../services/priceRefreshScheduler.js";

const args = process.argv.slice(2);

function stringFlag(name: string): string | undefined {
  const idx = args.indexOf(name);
  const raw = idx !== -1 ? args[idx + 1] : undefined;
  return raw?.trim() || undefined;
}

function intFlag(name: string, fallback: number, min = 1): number {
  const idx = args.indexOf(name);
  const raw = idx !== -1 ? args[idx + 1] : undefined;
  const parsed = raw !== undefined ? Number(raw) : fallback;
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}

const dryRun = args.includes("--dry-run");
const force = args.includes("--force");
const executeLive = args.includes("--execute");
const daemonMode = args.includes("--daemon");
const cyclesArg = args.includes("--cycles") ? intFlag("--cycles", 1) : daemonMode ? Number.POSITIVE_INFINITY : 1;
const intervalSeconds = intFlag("--interval-seconds", 300, 0);
// While due retailers are still queued, wait this long instead of the full interval. Each host is
// still paced by its own 5-minute partial-refresh delay and per-retailer request budget.
const backlogIntervalSeconds = Math.min(intervalSeconds, intFlag("--backlog-interval-seconds", 60, 0));
const maxRuntimeSeconds = args.includes("--max-runtime-seconds") ? intFlag("--max-runtime-seconds", 3600) : undefined;
const retailerSlug = stringFlag("--retailer");
const retailerSlugsRaw = stringFlag("--retailers");
const retailerSlugs = retailerSlugsRaw
  ? retailerSlugsRaw.split(",").map(s => s.trim()).filter(Boolean)
  : undefined;
const maxRetailers = intFlag("--max-retailers", 5);
const concurrency = Math.min(4, intFlag("--concurrency", 2));
const maxPagesPerRetailer = intFlag("--max-pages", 5);
const maxRequestsPerRetailer = intFlag("--max-requests", 15);
const maxConsecutiveFailures = intFlag("--max-consecutive-failures", 3);
// Market policy (FRESH-FIX-1221): target-first by default. US/USD retailers fill each cycle; other
// markets share one slot at most every --non-target-gap-minutes (default 60). --market-policy
// target-only restores P0 (never schedule other markets); all, or legacy --include-non-us, disables
// market gating.
const includeNonUsRetailers = args.includes("--include-non-us");
const marketPolicyArg = stringFlag("--market-policy")?.toUpperCase().replace(/-/g, "_");
if (marketPolicyArg && !["TARGET_FIRST", "TARGET_ONLY", "ALL"].includes(marketPolicyArg)) {
  throw new Error("--market-policy must be target-first, target-only or all");
}
const nonTargetGapArg = stringFlag("--non-target-gap-minutes");
const marketPolicy = {
  ...(marketPolicyArg ? { mode: marketPolicyArg as "TARGET_FIRST" | "TARGET_ONLY" | "ALL" } : {}),
  ...(nonTargetGapArg !== undefined ? { nonTargetMinGapMinutes: Math.max(0, Number(nonTargetGapArg)) } : {}),
};
// Optional JSONL file with one line per request sent (redacted URL, status, bytes, timing; never
// headers or bodies). Size-bounded: rotates to <file>.1 at --request-log-max-mb (default 50 MB).
const requestLogPath = stringFlag("--request-log");
const requestLogMaxBytes = intFlag("--request-log-max-mb", 50) * 1024 * 1024;
// Bounds any single statement (including lock waits) so a stuck query cannot silently stall the
// daemon; the supervisor's heartbeat alert then sees a failed cycle instead of an endless one.
const statementTimeoutMs = Number.isInteger(Number(process.env.REFRESH_STATEMENT_TIMEOUT_MS)) &&
  Number(process.env.REFRESH_STATEMENT_TIMEOUT_MS) >= 1000
  ? Number(process.env.REFRESH_STATEMENT_TIMEOUT_MS)
  : 300_000;

if (!dryRun && !executeLive) {
  console.error(
    "Specify --dry-run to inspect the refresh plan without network/DB writes, or --execute to run one bounded manual refresh cycle.",
  );
  process.exit(1);
}

const dbUrl = process.env.DATABASE_URL?.trim();
if (!dbUrl) {
  throw new Error("DATABASE_URL is required");
}

const controller = new AbortController();
let shutdownRequested = false;
const onSignal = (signalName: string) => {
  if (shutdownRequested) return;
  shutdownRequested = true;
  console.error(`Received ${signalName}; stopping new refresh claims and shutting down gracefully...`);
  controller.abort(new Error(`Shutdown requested (${signalName})`));
};
process.once("SIGINT", () => onSignal("SIGINT"));
process.once("SIGTERM", () => onSignal("SIGTERM"));

const pool = new pg.Pool({
  connectionString: dbUrl,
  // +3: one connection per concurrent job, one for lease renewals and scheduler queries, and one for
  // a recovery probe's advisory-lock session, which is held for the probe's whole run.
  max: Math.max(5, concurrency + 3),
  connectionTimeoutMillis: 5000,
  statement_timeout: statementTimeoutMs,
  // Identifies the worker's sessions in pg_stat_activity.
  application_name: daemonMode ? "pricelens-refresh-daemon" : "pricelens-refresh",
});

const requestLog = requestLogPath && !dryRun
  ? new RotatingJsonlLog(requestLogPath, requestLogMaxBytes, error => {
      console.error(JSON.stringify({ event: "request_log_error", at: new Date().toISOString(), message: error.message }));
    })
  : null;
const onRequest = requestLog
  ? (event: RefreshRequestEvent) => {
      requestLog.write({
        at: event.startedAt, platform: event.platform, retailer: event.retailerSlug, route: event.route,
        url: redactUrlForLog(event.url), status: event.status, errorCode: event.errorCode, bytes: event.bytes,
        durationMs: event.durationMs, retryAfter: event.retryAfterRaw, probe: event.recoveryProbe,
      });
    }
  : undefined;
// P1 experimental scheduling, off unless requested. --collection-coverage needs migration 018.
const coverageAlgorithms = ["ALL", "SUBSET_ELIMINATION", "LARGEST_OWNER", "GREEDY_PER_PAGE"] as const;
const coverageAlgorithmArg = stringFlag("--coverage-algorithm")?.toUpperCase();
if (coverageAlgorithmArg && !coverageAlgorithms.includes(coverageAlgorithmArg as (typeof coverageAlgorithms)[number])) {
  throw new Error(`--coverage-algorithm must be one of ${coverageAlgorithms.join(", ")}`);
}
const collectionCoverage = args.includes("--collection-coverage")
  ? {
      ...(coverageAlgorithmArg ? { algorithm: coverageAlgorithmArg as (typeof coverageAlgorithms)[number] } : {}),
      preferInStock: args.includes("--prefer-in-stock-feeds"),
      revalidateHours: intFlag("--coverage-revalidate-hours", 72),
      reconcileHours: intFlag("--coverage-reconcile-hours", 72),
    }
  : undefined;
if (args.includes("--prefer-in-stock-feeds") && !collectionCoverage) {
  throw new Error("--prefer-in-stock-feeds requires --collection-coverage");
}
const schedulingModeArg = stringFlag("--scheduling-mode")?.toUpperCase();
// P1, off by default: seconds to reuse the candidate ordering summary (0 = rescan every cycle, as P0).
const demandSummaryTtlSeconds = intFlag("--demand-summary-ttl-seconds", 0, 0);
if (schedulingModeArg && schedulingModeArg !== "P0" && schedulingModeArg !== "DEADLINE") {
  throw new Error("--scheduling-mode must be p0 or deadline");
}
const sharedCycleOptions = {
  ...(includeNonUsRetailers ? { includeNonUsRetailers } : {}),
  ...(Object.keys(marketPolicy).length > 0 ? { marketPolicy } : {}),
  ...(onRequest ? { onRequest } : {}),
  ...(collectionCoverage ? { collectionCoverage } : {}),
  ...(schedulingModeArg === "DEADLINE" ? { schedulingMode: "DEADLINE" as const } : {}),
  ...(demandSummaryTtlSeconds > 0 ? { demandSummaryTtlSeconds } : {}),
};
// Without a listener, an idle-client error (e.g. database restart) would crash the process.
pool.on("error", error => {
  console.error(JSON.stringify({ event: "refresh_pool_error", at: new Date().toISOString(), message: error.message }));
});

if (daemonMode) {
  // Supervisors restart crashed workers; each start is logged so restarts can be counted.
  console.log(JSON.stringify({ event: "refresh_daemon_start", at: new Date().toISOString(), pid: process.pid }));
}

try {
  if (daemonMode || args.includes("--cycles")) {
    const report = await runAutomatedRefreshScheduler({
      ...sharedCycleOptions,
      pool,
      dryRun,
      force,
      cycles: cyclesArg,
      ...(daemonMode ? { onCycleComplete: ({ summary, snapshot, cycle, durationMs, offersPerSecond, httpFailureRate }) => {
        const sum = (pick: (r: (typeof summary.results)[number]) => number) => summary.results.reduce((acc, r) => acc + pick(r), 0);
        const errorCodes: Record<string, number> = {};
        for (const r of summary.results) if (r.errorCode) errorCodes[r.errorCode] = (errorCodes[r.errorCode] ?? 0) + 1;
        console.log(JSON.stringify({
          event: "refresh_cycle", at: new Date().toISOString(), cycle, durationMs, offersPerSecond, httpFailureRate,
          processedJobs: summary.processedJobs, partialJobs: summary.partialJobs,
          dueRetailers: summary.dueRetailersTotal, selectedRetailers: summary.plannedCount,
          failedJobs: summary.failedJobs, rateLimitedJobs: summary.rateLimitedJobs, pausedRetailers: summary.pausedRetailers,
          requestsSent: sum(r => r.requestsSent), failedRequests: sum(r => r.failedRequests), http304: sum(r => r.http304Count),
          offersProcessed: sum(r => r.offersProcessed), priceHistoryWritten: sum(r => r.priceHistoryWritten),
          unchangedSnapshotsSkipped: sum(r => r.unchangedSnapshotsSkipped), jobErrorCodes: errorCodes,
          listingsNewlyFresh: sum(r => r.listingsNewlyFresh ?? 0),
          deferredByCooldown: summary.deferredByCooldown, rateLimitedHeldBack: summary.rateLimitedRetailersHeldBack,
          stoppedByCooldown: summary.stoppedByCooldown, deferredForRecoveryProbe: summary.deferredForRecoveryProbe,
          marketPolicy: summary.marketPolicyMode, nonTargetDeferred: summary.nonTargetDeferred,
          nonTargetGranted: summary.nonTargetGranted,
          crossCollectionRepeats: summary.crossCollectionRepeats, repeatWritesSkipped: summary.repeatWritesSkipped,
          coverageDeferredCollections: summary.coverageDeferredCollections,
          recoveryProbes: summary.recoveryProbes, requestStats: summary.requestStats,
          platformCooldowns: summary.platformCooldowns,
          rssMb: Math.round(process.memoryUsage().rss / 1048576), cpuSeconds: Math.round(process.cpuUsage().user / 1e6),
          ...snapshot,
        }));
      }, maxConsecutiveCycleFailures: maxConsecutiveFailures,
      onCycleError: ({ cycle, consecutiveFailures, backoffMs, error }) => {
        console.error(JSON.stringify({
          event: "refresh_cycle_error", at: new Date().toISOString(), cycle, consecutiveFailures, backoffMs,
          message: error instanceof Error ? error.message : String(error),
        }));
      } } : {}),
      intervalSeconds,
      ...(daemonMode ? { backlogIntervalSeconds } : {}),
      ...(maxRuntimeSeconds !== undefined ? { maxRuntimeSeconds } : {}),
      ...(retailerSlug !== undefined ? { retailerSlug } : {}),
      ...(retailerSlugs !== undefined && retailerSlugs.length > 0 ? { retailerSlugs } : {}),
      maxRetailers,
      concurrency,
      maxPagesPerRetailer,
      defaultMaxRequestsPerRetailer: maxRequestsPerRetailer,
      signal: controller.signal,
    });
    console.log(JSON.stringify(report, null, 2));
  } else {
    const summary = await runPriceRefreshCycle({
      ...sharedCycleOptions,
      pool,
      dryRun,
      force,
      ...(retailerSlug !== undefined ? { retailerSlug } : {}),
      ...(retailerSlugs !== undefined && retailerSlugs.length > 0 ? { retailerSlugs } : {}),
      maxRetailers,
      concurrency,
      maxPagesPerRetailer,
      defaultMaxRequestsPerRetailer: maxRequestsPerRetailer,
      signal: controller.signal,
    });

    console.log(
      JSON.stringify(
        {
          dryRun: summary.dryRun,
          aborted: summary.aborted,
          recoveredExpiredJobs: summary.recoveredExpiredJobs,
          plannedCount: summary.plannedCount,
          enqueuedJobs: summary.enqueuedJobs,
          reclaimedPendingJobs: summary.reclaimedPendingJobs,
          duplicateJobsPrevented: summary.duplicateJobsPrevented,
          processedJobs: summary.processedJobs,
          succeededJobs: summary.succeededJobs,
          partialJobs: summary.partialJobs,
          rateLimitedJobs: summary.rateLimitedJobs,
          pausedRetailers: summary.pausedRetailers,
          retriedJobs: summary.retriedJobs,
          failedJobs: summary.failedJobs,
          stoppedByCooldown: summary.stoppedByCooldown,
          deferredForRecoveryProbe: summary.deferredForRecoveryProbe,
          recoveryProbes: summary.recoveryProbes,
          requestStats: summary.requestStats,
          planSample: summary.plan.slice(0, 20),
          results: summary.results,
        },
        null,
        2,
      ),
    );
  }
} finally {
  await pool.end();
  requestLog?.close();
}
