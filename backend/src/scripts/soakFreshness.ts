import "dotenv/config";
import fs from "node:fs";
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

async function sampleOnce(pool: pg.Pool): Promise<SoakSample> {
  const snapshot = await collectSchedulerMonitoringSnapshot(pool);
  const { rows } = await pool.query<{ last: Date | null }>(
    `SELECT max(finished_at) AS last FROM scrape_jobs WHERE status IN ('SUCCEEDED', 'FAILED')`,
  );
  const last = rows[0]?.last ?? null;
  return {
    ...snapshot,
    lastJobFinishedAt: last ? last.toISOString() : null,
    heartbeatAgeSeconds: last ? Math.round((Date.parse(snapshot.sampledAt) - last.getTime()) / 1000) : null,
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
    console.log(JSON.stringify(summarizeSoak(readSamples(file), heartbeatLimitSeconds, hours), null, 2));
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
    statement_timeout: 60_000,
    options: "-c default_transaction_read_only=on",
  });
  pool.on("error", () => console.error(JSON.stringify({ event: "soak_pool_error" })));
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => controller.abort());

  const deadline = Date.now() + hours * 3_600_000;
  console.error(JSON.stringify({ event: "soak_started", out, hours, intervalMinutes: intervalMs / 60_000 }));
  try {
    while (!controller.signal.aborted && Date.now() <= deadline) {
      try {
        const sample = await sampleOnce(pool);
        fs.appendFileSync(out, JSON.stringify(sample) + "\n", { mode: 0o600 });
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
  console.log(JSON.stringify({ out, ...summarizeSoak(samples, heartbeatLimitSeconds, hours) }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
