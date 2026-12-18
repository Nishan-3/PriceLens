import "dotenv/config";
import pg from "pg";
import { runPriceRefreshCycle } from "../services/priceRefreshScheduler.js";

const args = process.argv.slice(2);

function stringFlag(name: string): string | undefined {
  const idx = args.indexOf(name);
  const raw = idx !== -1 ? args[idx + 1] : undefined;
  return raw?.trim() || undefined;
}

function intFlag(name: string, fallback: number): number {
  const idx = args.indexOf(name);
  const raw = idx !== -1 ? args[idx + 1] : undefined;
  const parsed = raw ? Number(raw) : fallback;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const dryRun = args.includes("--dry-run");
const force = args.includes("--force");
const executeLive = args.includes("--execute");
const retailerSlug = stringFlag("--retailer");
const retailerSlugsRaw = stringFlag("--retailers");
const retailerSlugs = retailerSlugsRaw
  ? retailerSlugsRaw.split(",").map(s => s.trim()).filter(Boolean)
  : undefined;
const maxRetailers = intFlag("--max-retailers", 5);
const concurrency = Math.min(4, intFlag("--concurrency", 2));
const maxPagesPerRetailer = intFlag("--max-pages", 5);
const maxRequestsPerRetailer = intFlag("--max-requests", 15);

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
  max: Math.max(4, concurrency + 2),
});

try {
  const summary = await runPriceRefreshCycle({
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
        planSample: summary.plan.slice(0, 20),
        results: summary.results,
      },
      null,
      2,
    ),
  );
} finally {
  await pool.end();
}
