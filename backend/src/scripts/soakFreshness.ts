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

/**
 * Non-sample evidence lines written beside the samples. Legacy files contain only samples (no
 * `kind`), so they are still readable; any line with a `kind` is an event, never a sample.
 */
export interface SoakEvent {
  kind: "monitor_start" | "monitor_stop" | "sample_error" | "monitor_gap";
  at: string;
  pid?: number;
  resumed?: boolean;
  reason?: string;
  message?: string;
  /** monitor_gap: wall-clock span since the previous loop iteration. */
  wallSeconds?: number;
  /** monitor_gap: monotonic-clock span over the same period. macOS pauses it while the host sleeps. */
  monotonicSeconds?: number;
}

export type SoakRecord = SoakSample | SoakEvent;

export function isSoakEvent(record: SoakRecord): record is SoakEvent {
  return typeof (record as SoakEvent).kind === "string";
}

export interface SoakRules {
  /** Continuous observed hours required to pass (72 for the release soak). */
  requiredHours: number;
  /** Expected spacing between samples. */
  intervalMinutes: number;
  /** Extra delay allowed before a missing sample is declared (query time, scheduling jitter). */
  toleranceMinutes: number;
  /** A daemon whose last finished job is older than this is treated as down. */
  heartbeatLimitSeconds: number;
  /** Defaults to FRESH_COVERAGE_TARGET_PCT (95). */
  targetPct?: number;
  /**
   * When set, an unfinished run whose last sample is older than one allowed gap at this instant
   * fails as interrupted: a monitor that stopped writing is never treated as still healthy.
   */
  evaluatedAt?: string;
}

export interface SoakGap {
  from: string;
  to: string;
  minutes: number;
  kind: "missing_samples" | "trailing";
}

export interface SoakSummary {
  samples: number;
  firstSampleAt: string | null;
  lastSampleAt: string | null;
  /** Span from the first sample to the last, observed or not. Informational only. */
  spanHours: number;
  /** Hours of continuously observed time from the first sample up to the first gap or failed sample. */
  coveredHours: number;
  /** All observed time, summed over gaps that stayed within the allowed spacing. */
  observedHours: number;
  maxGapMinutes: number;
  gaps: SoakGap[];
  sampleErrors: number;
  monitorRestarts: number;
  reportedSuspendSeconds: number;
  clockAnomalies: number;
  minFresh24hPct: number | null;
  belowTargetSamples: number;
  longestBelowTargetMinutes: number;
  consecutiveExpiredLeaseSamples: number;
  maxHeartbeatAgeSeconds: number | null;
  heartbeatBreaches: number;
  failureReasons: string[];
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
export function advanceArming(state: ArmingState, freshPct: number | null, targetPct: number, required: number): ArmingState {
  if (state.armed) return state;
  const consecutive = freshPct !== null && freshPct >= targetPct ? state.consecutive + 1 : 0;
  return { armed: consecutive >= Math.max(1, required), consecutive };
}

const round2 = (n: number) => Number(n.toFixed(2));

/**
 * Pass/fail for a soak window. Unobserved time is never counted: the window must be one continuous
 * run of valid samples, each within intervalMinutes + toleranceMinutes of the previous one, with no
 * failed sample (database unavailable), no daemon heartbeat breach, no freshness dip below target and
 * no stuck lease. Events (restarts, suspend reports) are evidence; gaps are judged from sample times.
 */
export function summarizeSoak(records: SoakRecord[], rules: SoakRules): SoakSummary {
  const targetPct = rules.targetPct ?? FRESH_COVERAGE_TARGET_PCT;
  const maxGapMs = (rules.intervalMinutes + rules.toleranceMinutes) * 60_000;
  const samples: SoakSample[] = [];
  let sampleErrors = 0;
  let monitorStarts = 0;
  let reportedSuspendSeconds = 0;
  let monitorGaps = 0;
  let firstInterruptionMs: number | null = null;
  const noteInterruption = (ms: number) => {
    if (firstInterruptionMs === null || ms < firstInterruptionMs) firstInterruptionMs = ms;
  };

  for (const record of records) {
    if (!isSoakEvent(record)) {
      samples.push(record);
      continue;
    }
    if (record.kind === "sample_error") {
      sampleErrors++;
      noteInterruption(Date.parse(record.at));
    } else if (record.kind === "monitor_start") {
      monitorStarts++;
    } else if (record.kind === "monitor_gap") {
      monitorGaps++;
      noteInterruption(Date.parse(record.at) - (record.wallSeconds ?? 0) * 1000);
      reportedSuspendSeconds += Math.max(0, (record.wallSeconds ?? 0) - (record.monotonicSeconds ?? record.wallSeconds ?? 0));
    }
  }

  let belowTarget = 0;
  let belowStart: number | null = null;
  let longestBelowMs = 0;
  let expiredRun = 0;
  let maxExpiredRun = 0;
  let maxHeartbeat: number | null = null;
  let heartbeatBreaches = 0;
  let clockAnomalies = 0;
  let maxGap = 0;
  let observedMs = 0;
  const gaps: SoakGap[] = [];
  let prevAt: number | null = null;
  let prevIso: string | null = null;

  for (const sample of samples) {
    const at = Date.parse(sample.sampledAt);
    if (!Number.isFinite(at) || (prevAt !== null && at <= prevAt)) {
      clockAnomalies++;
      noteInterruption(prevAt ?? 0);
      continue;
    }
    if (prevAt !== null) {
      const gap = at - prevAt;
      maxGap = Math.max(maxGap, gap);
      if (gap > maxGapMs) {
        gaps.push({ from: prevIso!, to: sample.sampledAt, minutes: Math.round(gap / 60_000), kind: "missing_samples" });
        noteInterruption(prevAt);
      } else {
        observedMs += gap;
      }
    }
    if (sample.fresh24hPct < targetPct) {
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
      if (sample.heartbeatAgeSeconds > rules.heartbeatLimitSeconds) heartbeatBreaches++;
    } else {
      heartbeatBreaches++;
    }
    prevAt = at;
    prevIso = sample.sampledAt;
  }

  const firstIso = samples[0]?.sampledAt ?? null;
  const firstMs = firstIso ? Date.parse(firstIso) : null;
  const lastMs = prevAt;
  const continuousEndMs =
    firstMs === null || lastMs === null ? null : firstInterruptionMs === null ? lastMs : Math.min(lastMs, Math.max(firstMs, firstInterruptionMs));
  const coveredHours = firstMs !== null && continuousEndMs !== null ? (continuousEndMs - firstMs) / 3_600_000 : 0;

  if (rules.evaluatedAt && lastMs !== null && coveredHours < rules.requiredHours) {
    const evaluatedMs = Date.parse(rules.evaluatedAt);
    if (evaluatedMs - lastMs > maxGapMs) {
      gaps.push({ from: prevIso!, to: rules.evaluatedAt, minutes: Math.round((evaluatedMs - lastMs) / 60_000), kind: "trailing" });
    }
  }

  const failureReasons: string[] = [];
  if (samples.length === 0) failureReasons.push("no samples recorded");
  if (gaps.some(g => g.kind === "missing_samples")) failureReasons.push(`monitoring gap: ${gaps.filter(g => g.kind === "missing_samples").length} gap(s) longer than ${rules.intervalMinutes + rules.toleranceMinutes} min`);
  if (gaps.some(g => g.kind === "trailing")) failureReasons.push("monitoring interrupted: no sample since the last allowed interval");
  if (monitorGaps > 0) failureReasons.push(`${monitorGaps} sampler interval(s) missed or delayed beyond tolerance`);
  if (sampleErrors > 0) failureReasons.push(`${sampleErrors} failed sample(s) (database unavailable or query error)`);
  if (clockAnomalies > 0) failureReasons.push(`${clockAnomalies} non-monotonic sample time(s)`);
  if (belowTarget > 0) failureReasons.push(`${belowTarget} sample(s) below ${targetPct}% freshness`);
  if (maxExpiredRun >= 2) failureReasons.push("expired running leases persisted across consecutive samples");
  if (heartbeatBreaches > 0) failureReasons.push(`${heartbeatBreaches} daemon heartbeat breach(es) over ${rules.heartbeatLimitSeconds}s`);
  if (coveredHours < rules.requiredHours) failureReasons.push(`continuous coverage ${round2(coveredHours)}h is below ${rules.requiredHours}h`);

  const minFresh = samples.length ? Math.min(...samples.map(s => s.fresh24hPct)) : null;
  return {
    samples: samples.length,
    firstSampleAt: firstIso,
    lastSampleAt: prevIso,
    spanHours: firstMs !== null && lastMs !== null ? round2((lastMs - firstMs) / 3_600_000) : 0,
    coveredHours: round2(coveredHours),
    observedHours: round2(observedMs / 3_600_000),
    maxGapMinutes: Math.round(maxGap / 60_000),
    gaps,
    sampleErrors,
    monitorRestarts: Math.max(0, monitorStarts - 1),
    reportedSuspendSeconds: Math.round(reportedSuspendSeconds),
    clockAnomalies,
    minFresh24hPct: minFresh,
    belowTargetSamples: belowTarget,
    longestBelowTargetMinutes: Math.round(longestBelowMs / 60_000),
    consecutiveExpiredLeaseSamples: maxExpiredRun,
    maxHeartbeatAgeSeconds: maxHeartbeat,
    heartbeatBreaches,
    failureReasons,
    passed: failureReasons.length === 0,
  };
}

/**
 * Detects that the sampler itself was not running on schedule (host sleep, process stall, long GC).
 * Wall time keeps advancing through a host sleep while the monotonic clock does not on macOS, so the
 * difference estimates suspension; either way a late iteration is recorded as evidence.
 */
export function detectMonitorGap(
  previous: { wallMs: number; monoMs: number },
  current: { wallMs: number; monoMs: number },
  expectedMs: number,
  toleranceMs: number,
): SoakEvent | null {
  const wallMs = current.wallMs - previous.wallMs;
  if (wallMs <= expectedMs + toleranceMs) return null;
  return {
    kind: "monitor_gap",
    at: new Date(current.wallMs).toISOString(),
    reason: "sampler iteration late: host suspended or process stalled",
    wallSeconds: Math.round(wallMs / 1000),
    monotonicSeconds: Math.round((current.monoMs - previous.monoMs) / 1000),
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

/** Reads an evidence file. Lines without `kind` are samples (the legacy format); others are events. */
export function readSoakRecords(file: string): SoakRecord[] {
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as SoakRecord);
}

export function samplesOf(records: SoakRecord[]): SoakSample[] {
  return records.filter((r): r is SoakSample => !isSoakEvent(r));
}

function appendRecord(file: string, record: SoakRecord): void {
  fs.appendFileSync(file, JSON.stringify(record) + "\n", { mode: 0o600 });
}

/** Waits until `untilMs` (wall clock) or abort, without leaking abort listeners across iterations. */
function sleepUntil(untilMs: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, untilMs - Date.now()));
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function main(): Promise<void> {
  const hours = numberFlag("--hours", 72);
  const intervalMinutes = numberFlag("--interval-minutes", 15);
  const intervalMs = intervalMinutes * 60_000;
  // Allowance for one slow sample (extended queries over millions of listings) plus scheduling jitter.
  const toleranceMinutes = numberFlag("--tolerance-minutes", 10);
  // Default: daemon interval (300 s) plus a generous longest-cycle allowance.
  const heartbeatLimitSeconds = numberFlag("--heartbeat-limit-seconds", 3600);
  const rules = (evaluatedAt?: string): SoakRules => ({
    requiredHours: hours, intervalMinutes, toleranceMinutes, heartbeatLimitSeconds,
    ...(evaluatedAt ? { evaluatedAt } : {}),
  });
  const summarizeIdx = args.indexOf("--summarize");
  if (summarizeIdx !== -1) {
    const file = args[summarizeIdx + 1];
    if (!file) throw new Error("--summarize requires a JSONL path");
    const records = readSoakRecords(file);
    const atIdx = args.indexOf("--at");
    const evaluatedAt = atIdx !== -1 && args[atIdx + 1] ? args[atIdx + 1]! : new Date().toISOString();
    console.log(JSON.stringify({ ...summarizeSoak(records, rules(evaluatedAt)), diagnostics: summarizeDiagnostics(samplesOf(records)) }, null, 2));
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
    connectionTimeoutMillis: 15_000,
    options: "-c default_transaction_read_only=on",
  });
  pool.on("error", () => console.error(JSON.stringify({ event: "soak_pool_error" })));
  const controller = new AbortController();
  let stopReason = "completed";
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stopReason = signal;
      controller.abort();
    });
  }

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
  // After a crash/restart, continue an official run already in progress instead of re-arming; the
  // window stays anchored to that run's first sample, and any gap the crash caused fails the run.
  const existing = fs.existsSync(out) ? samplesOf(readSoakRecords(out)) : [];
  const resumed = existing.length > 0;
  if (resumed) {
    arming = { armed: true, consecutive: 0 };
    deadline = Date.parse(existing[0]!.sampledAt) + hours * 3_600_000;
    console.error(JSON.stringify({ event: "soak_resumed", out, firstSampleAt: existing[0]!.sampledAt, samples: existing.length }));
  }
  const currentFile = () => (arming.armed ? out : preArmOut);
  appendRecord(currentFile(), { kind: "monitor_start", at: new Date().toISOString(), pid: process.pid, resumed });
  console.error(JSON.stringify({
    event: arming.armed ? "soak_started" : "soak_arming", out, hours, intervalMinutes, toleranceMinutes,
    ...(armAtPct !== null ? { armAtPct, armConsecutive, preArmOut } : {}),
  }));

  // Fixed cadence: tick k is due at anchor + k * interval, so slow samples do not drift the schedule.
  const anchorMs = Date.now();
  let tick = 0;
  let previous = { wallMs: Date.now(), monoMs: performance.now() };
  try {
    while (!controller.signal.aborted) {
      if (!arming.armed && Date.now() > armDeadline) {
        console.error(JSON.stringify({ event: "soak_arming_expired", at: new Date().toISOString() }));
        stopReason = "arming_expired";
        break;
      }
      const now = { wallMs: Date.now(), monoMs: performance.now() };
      if (tick > 0) {
        const gap = detectMonitorGap(previous, now, intervalMs, toleranceMinutes * 60_000);
        if (gap) {
          if (!arming.armed) arming = advanceArming(arming, null, armAtPct!, armConsecutive);
          appendRecord(currentFile(), gap);
          console.error(JSON.stringify({ event: "soak_monitor_gap", ...gap }));
        }
      }
      previous = now;
      try {
        const sample = await sampleOnce(pool, tails);
        if (!arming.armed) {
          arming = advanceArming(arming, sample.fresh24hPct, armAtPct!, armConsecutive);
          if (!arming.armed) {
            appendRecord(preArmOut, sample);
          } else {
            // The arming sample is the official run's first sample; the 72 h window starts here.
            deadline = Date.parse(sample.sampledAt) + hours * 3_600_000;
            appendRecord(out, { kind: "monitor_start", at: sample.sampledAt, pid: process.pid, resumed: false, reason: "armed" });
            console.error(JSON.stringify({ event: "soak_started", out, at: sample.sampledAt, hours }));
          }
        }
        if (arming.armed) {
          appendRecord(out, sample);
          // A timer can wake just past the deadline, or the prior observation can land just before it.
          // Finish only after recording the observation that covers the end of the requested window.
          if (Date.parse(sample.sampledAt) >= deadline) break;
        }
      } catch (error) {
        // A failed sample (database unavailable, query timeout) is evidence and fails an armed run.
        if (!arming.armed) arming = advanceArming(arming, null, armAtPct!, armConsecutive);
        const message = error instanceof Error ? error.message : String(error);
        appendRecord(currentFile(), { kind: "sample_error", at: new Date().toISOString(), message: message.slice(0, 500) });
        console.error(JSON.stringify({ event: "soak_sample_error", at: new Date().toISOString(), message }));
        if (Date.now() >= deadline) break;
      }
      tick++;
      // Next due tick in the future; ticks missed while asleep are skipped, not replayed.
      const nextDue = anchorMs + Math.max(tick, Math.ceil((Date.now() - anchorMs) / intervalMs)) * intervalMs;
      tick = Math.round((nextDue - anchorMs) / intervalMs);
      await sleepUntil(nextDue, controller.signal);
    }
  } finally {
    appendRecord(currentFile(), { kind: "monitor_stop", at: new Date().toISOString(), pid: process.pid, reason: stopReason });
    await pool.end();
  }
  const records = fs.existsSync(out) ? readSoakRecords(out) : [];
  console.log(JSON.stringify({ out, ...summarizeSoak(records, rules(new Date().toISOString())), diagnostics: summarizeDiagnostics(samplesOf(records)) }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
