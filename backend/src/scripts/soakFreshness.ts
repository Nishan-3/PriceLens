import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { collectSchedulerMonitoringSnapshot, type SchedulerMonitoringSnapshot } from "../services/priceRefreshScheduler.js";

/**
 * Read-only freshness soak sampler. Runs beside the refresh daemon (never inside it), samples the
 * scheduler monitoring snapshot on a fixed interval and appends one JSON line per sample. It never
 * claims jobs, sends HTTP requests or writes to the database, so it cannot block other work.
 *
 *   npm run soak:freshness -- --hours 72 --interval-minutes 15
 *   npm run soak:freshness -- --summarize .metrics/soak/freshness-<start>.jsonl
 */

const args = process.argv.slice(2);
function numberFlag(name: string, fallback: number): number {
  const idx = args.indexOf(name);
  const value = idx === -1 ? fallback : Number(args[idx + 1]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export const FRESH_COVERAGE_TARGET_PCT = 95;

export interface SoakSample extends SchedulerMonitoringSnapshot {
  lastJobFinishedAt: string | null;
  heartbeatAgeSeconds: number | null;
  /** Diagnostics only; the pass/fail rules in summarizeSoak do not read these. */
  extended?: ExtendedMetrics;
}

export interface DaemonLogTotals {
  starts: number;
  cycles: number;
  cycleErrors: number;
  poolErrors: number;
  requestsSent: number;
  failedRequests: number;
  http304: number;
  offersProcessed: number;
  priceHistoryWritten: number;
  unchangedSnapshotsSkipped: number;
  rateLimitedJobs: number;
  /** Jobs that ended with each HTTP error code (FORBIDDEN/ANTI_BOT_BLOCKED ≈ 403, RATE_LIMITED = 429). */
  jobErrorCodes: Record<string, number>;
  lastCycleAt: string | null;
  lastRssMb: number | null;
}

export interface ExtendedMetrics {
  inStockListings: number;
  inStockFresh24h: number;
  inStockFresh24hPct: number;
  freshMatchedInStock: number;
  comparableProducts: number;
  comparableGroups: number;
  priceHistoryRows: number;
  priceHistoryMaxId: string | null;
  staleRetailers: { slug: string; listings: number; fresh: number; freshPct: number }[];
  retailersBelowTarget: number;
  /** Daemon log activity since the previous sample. */
  daemon: DaemonLogTotals | null;
  host: { loadAvg1m: number; freeMemMb: number; samplerRssMb: number };
}

export function emptyDaemonTotals(): DaemonLogTotals {
  return {
    starts: 0, cycles: 0, cycleErrors: 0, poolErrors: 0, requestsSent: 0, failedRequests: 0, http304: 0,
    offersProcessed: 0, priceHistoryWritten: 0, unchangedSnapshotsSkipped: 0, rateLimitedJobs: 0,
    jobErrorCodes: {}, lastCycleAt: null, lastRssMb: null,
  };
}

/** Folds daemon JSON log lines (stdout and stderr) into counters. Non-JSON lines are ignored. */
export function accumulateDaemonLog(totals: DaemonLogTotals, text: string): DaemonLogTotals {
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const n = (key: string) => (typeof e[key] === "number" ? (e[key] as number) : 0);
    if (e.event === "refresh_daemon_start") totals.starts++;
    else if (e.event === "refresh_cycle_error") totals.cycleErrors++;
    else if (e.event === "refresh_pool_error") totals.poolErrors++;
    else if (e.event === "refresh_cycle") {
      totals.cycles++;
      totals.requestsSent += n("requestsSent");
      totals.failedRequests += n("failedRequests");
      totals.http304 += n("http304");
      totals.offersProcessed += n("offersProcessed");
      totals.priceHistoryWritten += n("priceHistoryWritten");
      totals.unchangedSnapshotsSkipped += n("unchangedSnapshotsSkipped");
      totals.rateLimitedJobs += n("rateLimitedJobs");
      for (const [code, count] of Object.entries((e.jobErrorCodes ?? {}) as Record<string, number>)) {
        totals.jobErrorCodes[code] = (totals.jobErrorCodes[code] ?? 0) + count;
      }
      totals.lastCycleAt = typeof e.at === "string" ? e.at : totals.lastCycleAt;
      totals.lastRssMb = typeof e.rssMb === "number" ? e.rssMb : totals.lastRssMb;
    }
  }
  return totals;
}

/** Reads only bytes appended since the previous call, so each sample reports new daemon activity. */
class LogTail {
  private offset: number;
  constructor(private readonly file: string) {
    this.offset = fs.existsSync(file) ? fs.statSync(file).size : 0;
  }
  readNew(): string {
    if (!fs.existsSync(this.file)) return "";
    const size = fs.statSync(this.file).size;
    if (size < this.offset) this.offset = 0; // rotated or truncated
    if (size === this.offset) return "";
    const fd = fs.openSync(this.file, "r");
    try {
      const buffer = Buffer.alloc(size - this.offset);
      fs.readSync(fd, buffer, 0, buffer.length, this.offset);
      // Keep a trailing partial line for the next read.
      const lastNewline = buffer.lastIndexOf(0x0a);
      if (lastNewline === -1) return "";
      this.offset += lastNewline + 1;
      return buffer.subarray(0, lastNewline + 1).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  }
}

export interface SoakSummary {
  samples: number;
  firstSampleAt: string | null;
  lastSampleAt: string | null;
  coveredHours: number;
  minFresh24hPct: number | null;
  belowTargetSamples: number;
  longestBelowTargetMinutes: number;
  consecutiveExpiredLeaseSamples: number;
  maxHeartbeatAgeSeconds: number | null;
  heartbeatBreaches: number;
  passed: boolean;
}

/** Pure evaluation of the alert rules documented in docs/API.md. */
export interface ArmingState {
  armed: boolean;
  consecutive: number;
}

/**
 * Arming gate for a clean soak: the official run starts only after `required` consecutive samples
 * meet the coverage target. It only decides *when* the run starts; pass/fail stays summarizeSoak's.
 */
export function advanceArming(state: ArmingState, freshPct: number, targetPct: number, required: number): ArmingState {
  if (state.armed) return state;
  const consecutive = freshPct >= targetPct ? state.consecutive + 1 : 0;
  return { armed: consecutive >= Math.max(1, required), consecutive };
}

export function summarizeSoak(samples: SoakSample[], heartbeatLimitSeconds: number, requiredHours: number): SoakSummary {
  let belowTarget = 0;
  let belowStart: number | null = null;
  let longestBelowMs = 0;
  let expiredRun = 0;
  let maxExpiredRun = 0;
  let maxHeartbeat: number | null = null;
  let heartbeatBreaches = 0;
  for (const sample of samples) {
    const at = Date.parse(sample.sampledAt);
    if (sample.fresh24hPct < FRESH_COVERAGE_TARGET_PCT) {
      belowTarget++;
      belowStart ??= at;
      longestBelowMs = Math.max(longestBelowMs, at - belowStart);
    } else {
      belowStart = null;
    }
    expiredRun = sample.expiredRunningLeases > 0 ? expiredRun + 1 : 0;
    maxExpiredRun = Math.max(maxExpiredRun, expiredRun);
    if (sample.heartbeatAgeSeconds !== null) {
      maxHeartbeat = Math.max(maxHeartbeat ?? 0, sample.heartbeatAgeSeconds);
      if (sample.heartbeatAgeSeconds > heartbeatLimitSeconds) heartbeatBreaches++;
    } else {
      heartbeatBreaches++;
    }
  }
  const first = samples[0]?.sampledAt ?? null;
  const last = samples.at(-1)?.sampledAt ?? null;
  const coveredHours = first && last ? (Date.parse(last) - Date.parse(first)) / 3_600_000 : 0;
  const minFresh = samples.length ? Math.min(...samples.map(s => s.fresh24hPct)) : null;
  return {
    samples: samples.length,
    firstSampleAt: first,
    lastSampleAt: last,
    coveredHours: Number(coveredHours.toFixed(2)),
    minFresh24hPct: minFresh,
    belowTargetSamples: belowTarget,
    longestBelowTargetMinutes: Math.round(longestBelowMs / 60_000),
    consecutiveExpiredLeaseSamples: maxExpiredRun,
    maxHeartbeatAgeSeconds: maxHeartbeat,
    heartbeatBreaches,
    passed: coveredHours >= requiredHours && belowTarget === 0 && maxExpiredRun < 2 && heartbeatBreaches === 0,
  };
}

const US_USD_ACTIVE = `l.is_active AND r.is_active AND r.country_code = 'US' AND l.latest_currency = 'USD'`;
const FRESH = `l.last_checked_at BETWEEN now() - interval '24 hours' AND now()`;
const IN_STOCK = `l.latest_in_stock = TRUE AND l.latest_price_cents > 0`;

async function collectExtended(pool: pg.Pool, tails: LogTail[]): Promise<ExtendedMetrics> {
  const { rows: [totals] } = await pool.query<{ in_stock: number; in_stock_fresh: number; fresh_matched_in_stock: number }>(`
    SELECT count(*) FILTER (WHERE ${IN_STOCK})::int AS in_stock,
           count(*) FILTER (WHERE ${IN_STOCK} AND ${FRESH})::int AS in_stock_fresh,
           count(*) FILTER (WHERE ${IN_STOCK} AND ${FRESH} AND l.match_status = 'MATCH')::int AS fresh_matched_in_stock
    FROM listings l JOIN retailers r ON r.id = l.retailer_id
    WHERE ${US_USD_ACTIVE}`);
  // SQL approximation of comparability: >= 2 distinct retailers with a fresh, matched, in-stock offer.
  const { rows: [comparable] } = await pool.query<{ products: number; groups: number }>(`
    WITH eligible AS (
      SELECT tv.product_id, l.variant_id, l.card_condition, l.is_graded, l.grading_company, l.grade, l.retailer_id
      FROM listings l JOIN retailers r ON r.id = l.retailer_id
      JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
      WHERE ${US_USD_ACTIVE} AND ${IN_STOCK} AND ${FRESH} AND l.match_status = 'MATCH')
    SELECT (SELECT count(*)::int FROM (SELECT product_id FROM eligible GROUP BY 1 HAVING count(DISTINCT retailer_id) >= 2) p) AS products,
           (SELECT count(*)::int FROM (SELECT 1 FROM eligible GROUP BY variant_id, card_condition, is_graded, grading_company, grade
                                       HAVING count(DISTINCT retailer_id) >= 2) g) AS groups`);
  const { rows: retailers } = await pool.query<{ slug: string; listings: number; fresh: number }>(`
    SELECT r.slug, count(*)::int AS listings, count(*) FILTER (WHERE ${FRESH})::int AS fresh
    FROM listings l JOIN retailers r ON r.id = l.retailer_id
    WHERE ${US_USD_ACTIVE} GROUP BY r.slug`);
  const { rows: [history] } = await pool.query<{ n: number; max_id: string | null }>(
    `SELECT count(*)::int AS n, max(id)::text AS max_id FROM price_history`,
  );
  const perRetailer = retailers.map(r => ({ ...r, freshPct: Number(((r.fresh * 100) / r.listings).toFixed(2)) }));
  const below = perRetailer.filter(r => r.freshPct < FRESH_COVERAGE_TARGET_PCT).sort((a, b) => a.freshPct - b.freshPct);
  let daemon: DaemonLogTotals | null = null;
  if (tails.length > 0) {
    daemon = emptyDaemonTotals();
    for (const tail of tails) accumulateDaemonLog(daemon, tail.readNew());
  }
  return {
    inStockListings: totals!.in_stock,
    inStockFresh24h: totals!.in_stock_fresh,
    inStockFresh24hPct: totals!.in_stock > 0 ? Number(((totals!.in_stock_fresh * 100) / totals!.in_stock).toFixed(2)) : 100,
    freshMatchedInStock: totals!.fresh_matched_in_stock,
    comparableProducts: comparable!.products,
    comparableGroups: comparable!.groups,
    priceHistoryRows: history!.n,
    priceHistoryMaxId: history!.max_id,
    staleRetailers: below.slice(0, 25),
    retailersBelowTarget: below.length,
    daemon,
    host: {
      loadAvg1m: Number(os.loadavg()[0]!.toFixed(2)),
      freeMemMb: Math.round(os.freemem() / 1048576),
      samplerRssMb: Math.round(process.memoryUsage().rss / 1048576),
    },
  };
}

/** Totals across samples for the report; informational, never part of the pass decision. */
export function summarizeDiagnostics(samples: SoakSample[]) {
  const daemon = emptyDaemonTotals();
  for (const s of samples) {
    const d = s.extended?.daemon;
    if (!d) continue;
    for (const key of ["starts", "cycles", "cycleErrors", "poolErrors", "requestsSent", "failedRequests", "http304",
      "offersProcessed", "priceHistoryWritten", "unchangedSnapshotsSkipped", "rateLimitedJobs"] as const) {
      daemon[key] += d[key];
    }
    for (const [code, count] of Object.entries(d.jobErrorCodes)) daemon.jobErrorCodes[code] = (daemon.jobErrorCodes[code] ?? 0) + count;
    daemon.lastCycleAt = d.lastCycleAt ?? daemon.lastCycleAt;
    daemon.lastRssMb = d.lastRssMb ?? daemon.lastRssMb;
  }
  const ext = samples.map(s => s.extended).filter((e): e is ExtendedMetrics => Boolean(e));
  const first = ext[0];
  const last = ext.at(-1);
  return {
    daemon,
    // The log tail starts at the end of the existing log, so the daemon's initial start (which
    // precedes the sampler) is never counted: every start observed here is a supervisor restart.
    workerRestarts: daemon.starts,
    minInStockFresh24hPct: ext.length ? Math.min(...ext.map(e => e.inStockFresh24hPct)) : null,
    comparableProductsFirstLast: first && last ? [first.comparableProducts, last.comparableProducts] : null,
    priceHistoryGrowth: first && last ? last.priceHistoryRows - first.priceHistoryRows : null,
    maxRetailersBelowTarget: ext.length ? Math.max(...ext.map(e => e.retailersBelowTarget)) : null,
  };
}

async function sampleOnce(pool: pg.Pool, tails: LogTail[] = []): Promise<SoakSample> {
  const snapshot = await collectSchedulerMonitoringSnapshot(pool);
  const { rows } = await pool.query<{ last: Date | null }>(
    `SELECT max(finished_at) AS last FROM scrape_jobs WHERE status IN ('SUCCEEDED', 'FAILED')`,
  );
  const last = rows[0]?.last ?? null;
  return {
    ...snapshot,
    lastJobFinishedAt: last ? last.toISOString() : null,
    heartbeatAgeSeconds: last ? Math.round((Date.parse(snapshot.sampledAt) - last.getTime()) / 1000) : null,
    extended: await collectExtended(pool, tails),
  };
}

function readSamples(file: string): SoakSample[] {
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as SoakSample);
}

async function main(): Promise<void> {
  const hours = numberFlag("--hours", 72);
  const intervalMs = numberFlag("--interval-minutes", 15) * 60_000;
  // Default: daemon interval (300 s) plus a generous longest-cycle allowance.
  const heartbeatLimitSeconds = numberFlag("--heartbeat-limit-seconds", 3600);
  const summarizeIdx = args.indexOf("--summarize");
  if (summarizeIdx !== -1) {
    const file = args[summarizeIdx + 1];
    if (!file) throw new Error("--summarize requires a JSONL path");
    const samples = readSamples(file);
    console.log(JSON.stringify({ ...summarizeSoak(samples, heartbeatLimitSeconds, hours), diagnostics: summarizeDiagnostics(samples) }, null, 2));
    return;
  }

  const outIdx = args.indexOf("--out");
  const out = outIdx !== -1 && args[outIdx + 1]
    ? args[outIdx + 1]!
    : path.join(".metrics", "soak", `freshness-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });

  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    statement_timeout: 180_000,
    options: "-c default_transaction_read_only=on",
  });
  pool.on("error", () => console.error(JSON.stringify({ event: "soak_pool_error" })));
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => controller.abort());

  const logIdx = args.indexOf("--daemon-log");
  const tails = logIdx !== -1 && args[logIdx + 1]
    ? args[logIdx + 1]!.split(",").filter(Boolean).map(file => new LogTail(file))
    : [];
  // Optional arming gate: sample without starting the official run until coverage has held at the
  // target for N consecutive samples. Pre-arm samples go to a separate evidence file.
  const armAtPct = args.includes("--arm-at-pct") ? numberFlag("--arm-at-pct", FRESH_COVERAGE_TARGET_PCT) : null;
  const armConsecutive = numberFlag("--arm-consecutive", 3);
  const armDeadline = Date.now() + numberFlag("--arm-max-hours", 48) * 3_600_000;
  const preArmOut = out.replace(/\.jsonl$/, "") + ".prearm.jsonl";
  let arming: ArmingState = { armed: armAtPct === null, consecutive: 0 };
  let deadline = arming.armed ? Date.now() + hours * 3_600_000 : Number.POSITIVE_INFINITY;
  // After a crash/restart, continue an official run already in progress instead of re-arming;
  // the window stays anchored to that run's first sample.
  const existing = fs.existsSync(out) ? readSamples(out) : [];
  if (existing.length > 0) {
    arming = { armed: true, consecutive: 0 };
    deadline = Date.parse(existing[0]!.sampledAt) + hours * 3_600_000;
    console.error(JSON.stringify({ event: "soak_resumed", out, firstSampleAt: existing[0]!.sampledAt, samples: existing.length }));
  }
  console.error(JSON.stringify({
    event: arming.armed ? "soak_started" : "soak_arming", out, hours, intervalMinutes: intervalMs / 60_000,
    ...(armAtPct !== null ? { armAtPct, armConsecutive, preArmOut } : {}),
  }));
  try {
    while (!controller.signal.aborted && Date.now() <= deadline) {
      if (!arming.armed && Date.now() > armDeadline) {
        console.error(JSON.stringify({ event: "soak_arming_expired", at: new Date().toISOString() }));
        break;
      }
      try {
        const sample = await sampleOnce(pool, tails);
        if (!arming.armed) {
          arming = advanceArming(arming, sample.fresh24hPct, armAtPct!, armConsecutive);
          if (!arming.armed) {
            fs.appendFileSync(preArmOut, JSON.stringify(sample) + "\n", { mode: 0o600 });
          } else {
            // The arming sample is the official run's first sample; the 72 h window starts here.
            deadline = Date.parse(sample.sampledAt) + hours * 3_600_000;
            console.error(JSON.stringify({ event: "soak_started", out, at: sample.sampledAt, hours }));
          }
        }
        if (arming.armed) fs.appendFileSync(out, JSON.stringify(sample) + "\n", { mode: 0o600 });
      } catch (error) {
        // A failed sample is itself evidence; record it and keep sampling.
        console.error(JSON.stringify({ event: "soak_sample_error", at: new Date().toISOString(), message: error instanceof Error ? error.message : String(error) }));
      }
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, intervalMs);
        controller.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  } finally {
    await pool.end();
  }
  const samples = fs.existsSync(out) ? readSamples(out) : [];
  console.log(JSON.stringify({ out, ...summarizeSoak(samples, heartbeatLimitSeconds, hours), diagnostics: summarizeDiagnostics(samples) }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
