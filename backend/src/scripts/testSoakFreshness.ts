import assert from "node:assert/strict";
import { accumulateDaemonLog, advanceArming, emptyDaemonTotals, summarizeDiagnostics, summarizeSoak, type SoakSample } from "./soakFreshness.js";

const start = Date.parse("2026-12-18T00:00:00Z");
function sample(minutes: number, fresh: number, expired = 0, heartbeat: number | null = 300): SoakSample {
  return {
    sampledAt: new Date(start + minutes * 60_000).toISOString(),
    activeUsRetailers: 10, overdueUsRetailers: 0, activeUsUsdListings: 1000,
    fresh24hListings: fresh * 10, fresh24hPct: fresh, expiredRunningLeases: expired,
    lastJobFinishedAt: null, heartbeatAgeSeconds: heartbeat,
  };
}

const healthy = Array.from({ length: 289 }, (_, i) => sample(i * 15, 97));
const ok = summarizeSoak(healthy, 3600, 72);
assert.equal(ok.coveredHours, 72);
assert.equal(ok.passed, true);

const short = summarizeSoak(healthy.slice(0, 10), 3600, 72);
assert.equal(short.passed, false, "under 72 hours never passes");

const dip = summarizeSoak(healthy.map((s, i) => (i >= 4 && i <= 6 ? { ...s, fresh24hPct: 90 } : s)), 3600, 72);
assert.equal(dip.belowTargetSamples, 3);
assert.equal(dip.longestBelowTargetMinutes, 30);
assert.equal(dip.minFresh24hPct, 90);
assert.equal(dip.passed, false);

const oneExpired = summarizeSoak(healthy.map((s, i) => (i === 5 ? { ...s, expiredRunningLeases: 1 } : s)), 3600, 72);
assert.equal(oneExpired.passed, true, "a single expired lease is recovered next cycle");
const stuckLeases = summarizeSoak(healthy.map((s, i) => (i === 5 || i === 6 ? { ...s, expiredRunningLeases: 1 } : s)), 3600, 72);
assert.equal(stuckLeases.consecutiveExpiredLeaseSamples, 2);
assert.equal(stuckLeases.passed, false);

const silent = summarizeSoak(healthy.map((s, i) => (i === 7 ? { ...s, heartbeatAgeSeconds: 7200 } : s)), 3600, 72);
assert.equal(silent.heartbeatBreaches, 1);
assert.equal(silent.maxHeartbeatAgeSeconds, 7200);
assert.equal(silent.passed, false);

assert.equal(summarizeSoak([], 3600, 72).passed, false);
const log = [
  JSON.stringify({ event: "refresh_daemon_start", pid: 1 }),
  "Received SIGTERM; stopping new refresh claims",
  JSON.stringify({ event: "refresh_cycle", at: "2026-12-18T00:05:00Z", requestsSent: 40, failedRequests: 2, http304: 3,
    offersProcessed: 900, priceHistoryWritten: 50, unchangedSnapshotsSkipped: 850, rateLimitedJobs: 1,
    jobErrorCodes: { RATE_LIMITED: 1, FORBIDDEN: 1 }, rssMb: 210 }),
  JSON.stringify({ event: "refresh_cycle_error", message: "x" }),
  JSON.stringify({ event: "refresh_daemon_start", pid: 2 }),
  "{not json",
].join("\n");
const totals = accumulateDaemonLog(emptyDaemonTotals(), log);
assert.equal(totals.starts, 2);
assert.equal(totals.cycles, 1);
assert.equal(totals.cycleErrors, 1);
assert.equal(totals.requestsSent, 40);
assert.equal(totals.unchangedSnapshotsSkipped, 850);
assert.deepEqual(totals.jobErrorCodes, { RATE_LIMITED: 1, FORBIDDEN: 1 });
assert.equal(totals.lastRssMb, 210);
const withDaemon = healthy.slice(0, 2).map(s => ({ ...s, extended: {
  inStockListings: 10, inStockFresh24h: 9, inStockFresh24hPct: 90, freshMatchedInStock: 8, comparableProducts: 3,
  comparableGroups: 4, priceHistoryRows: 100, priceHistoryMaxId: "100", staleRetailers: [], retailersBelowTarget: 0,
  daemon: totals, host: { loadAvg1m: 1, freeMemMb: 1, samplerRssMb: 1 } } }));
const diag = summarizeDiagnostics(withDaemon);
assert.equal(diag.workerRestarts, 4, "every start observed after the sampler began is a restart");
assert.equal(diag.daemon.requestsSent, 80);
assert.equal(summarizeSoak(withDaemon, 3600, 0).passed, true, "diagnostics never change the pass decision");
console.log("PASS soak summary enforces 72h coverage, 95% freshness, lease recovery and heartbeat rules");

// Arming gate: needs N consecutive samples at/above target; any dip resets; arming is sticky.
{
  let st = { armed: false, consecutive: 0 };
  for (const pct of [94.9, 95, 95.2, 94.99, 95, 95.1]) st = advanceArming(st, pct, 95, 3);
  assert.deepEqual(st, { armed: false, consecutive: 2 });
  st = advanceArming(st, 96, 95, 3);
  assert.deepEqual(st, { armed: true, consecutive: 3 });
  assert.deepEqual(advanceArming(st, 10, 95, 3), st, "armed stays armed; later dips are judged by summarizeSoak");
  console.log("PASS soak arming gate requires consecutive coverage and never alters pass rules");
}
