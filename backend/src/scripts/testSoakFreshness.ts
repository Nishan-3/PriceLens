import assert from "node:assert/strict";
import { accumulateDaemonLog, advanceArming, detectMonitorGap, emptyDaemonTotals, summarizeDiagnostics, summarizeSoak, type SoakRecord, type SoakRules, type SoakSample } from "./soakFreshness.js";

const RULES: SoakRules = { requiredHours: 72, intervalMinutes: 15, toleranceMinutes: 10, heartbeatLimitSeconds: 3600 };
const rules = (over: Partial<SoakRules> = {}): SoakRules => ({ ...RULES, ...over });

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
const ok = summarizeSoak(healthy, RULES);
assert.equal(ok.coveredHours, 72);
assert.equal(ok.passed, true);

const short = summarizeSoak(healthy.slice(0, 10), RULES);
assert.equal(short.passed, false, "under 72 hours never passes");

const dip = summarizeSoak(healthy.map((s, i) => (i >= 4 && i <= 6 ? { ...s, fresh24hPct: 90 } : s)), RULES);
assert.equal(dip.belowTargetSamples, 3);
assert.equal(dip.longestBelowTargetMinutes, 30);
assert.equal(dip.minFresh24hPct, 90);
assert.equal(dip.passed, false);

const oneExpired = summarizeSoak(healthy.map((s, i) => (i === 5 ? { ...s, expiredRunningLeases: 1 } : s)), RULES);
assert.equal(oneExpired.passed, true, "a single expired lease is recovered next cycle");
const stuckLeases = summarizeSoak(healthy.map((s, i) => (i === 5 || i === 6 ? { ...s, expiredRunningLeases: 1 } : s)), RULES);
assert.equal(stuckLeases.consecutiveExpiredLeaseSamples, 2);
assert.equal(stuckLeases.passed, false);

const silent = summarizeSoak(healthy.map((s, i) => (i === 7 ? { ...s, heartbeatAgeSeconds: 7200 } : s)), RULES);
assert.equal(silent.heartbeatBreaches, 1);
assert.equal(silent.maxHeartbeatAgeSeconds, 7200);
assert.equal(silent.passed, false);

assert.equal(summarizeSoak([], RULES).passed, false);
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
assert.equal(summarizeSoak(withDaemon, rules({ requiredHours: 0 })).passed, true, "diagnostics never change the pass decision");
console.log("PASS soak summary enforces 72h coverage, 95% freshness, lease recovery and heartbeat rules");

// Arming gate: needs N consecutive samples at/above target; any dip resets; arming is sticky.
{
  let st = { armed: false, consecutive: 0 };
  for (const pct of [94.9, 95, 95.2, 94.99, 95, 95.1]) st = advanceArming(st, pct, 95, 3);
  assert.deepEqual(st, { armed: false, consecutive: 2 });
  const interrupted = advanceArming(st, null, 95, 3);
  assert.deepEqual(interrupted, { armed: false, consecutive: 0 }, "a missing or failed sample resets the arming streak");
  st = advanceArming(st, 96, 95, 3);
  assert.deepEqual(st, { armed: true, consecutive: 3 });
  assert.deepEqual(advanceArming(st, 10, 95, 3), st, "armed stays armed; later dips are judged by summarizeSoak");
  console.log("PASS soak arming gate requires consecutive coverage and never alters pass rules");
}

// ---- Monitoring continuity: unobserved time never counts toward the 72 h window. ----
{
  const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
  const healthyRun = (n: number, from = 0, step = 15) => Array.from({ length: n }, (_, i) => sample(from + i * step, 97));

  // Host sleep: the real 2026-12-19 failure shape. 7.7 h without samples, and freshness had not yet
  // dropped below target when sampling resumed. The old rule (first-to-last span) would have counted it.
  const sleepRun: SoakRecord[] = [...healthyRun(38), ...healthyRun(252, 37 * 15 + 464)];
  const slept = summarizeSoak(sleepRun, RULES);
  assert.ok(slept.spanHours >= 72, "span alone would have passed");
  assert.equal(slept.gaps.length, 1);
  assert.equal(slept.gaps[0]!.kind, "missing_samples");
  assert.equal(slept.gaps[0]!.minutes, 464);
  assert.equal(slept.coveredHours, 9.25, "continuous coverage stops at the gap");
  assert.ok(slept.failureReasons.some(r => r.startsWith("monitoring gap")));
  assert.equal(slept.passed, false);

  // The sampler's own suspend evidence is reported (wall clock advanced, monotonic clock did not).
  const gapEvent = detectMonitorGap({ wallMs: 0, monoMs: 0 }, { wallMs: 8 * 3_600_000, monoMs: 15 * 60_000 }, 15 * 60_000, 10 * 60_000);
  assert.ok(gapEvent);
  assert.equal(gapEvent.wallSeconds, 28_800);
  assert.equal(gapEvent.monotonicSeconds, 900);
  assert.equal(detectMonitorGap({ wallMs: 0, monoMs: 0 }, { wallMs: 20 * 60_000, monoMs: 20 * 60_000 }, 15 * 60_000, 10 * 60_000), null,
    "a late but tolerated iteration is not a gap");
  const withSuspend = summarizeSoak([...healthyRun(4), gapEvent, ...healthyRun(4, 480 + 45)], RULES);
  assert.equal(withSuspend.reportedSuspendSeconds, 27_900);
  assert.equal(withSuspend.passed, false);
  const delayedSampler: SoakRecord = {
    kind: "monitor_gap", at: at(60), wallSeconds: 26 * 60, monotonicSeconds: 26 * 60,
  };
  const reportedGap = summarizeSoak([...healthy, delayedSampler], RULES);
  assert.equal(reportedGap.gaps.length, 0);
  assert.equal(reportedGap.passed, false, "a reported sampler gap fails even if sample timestamps look continuous");

  // Process crash and supervised restart: a restart inside the tolerance loses no observation...
  const quickRestart: SoakRecord[] = [
    { kind: "monitor_start", at: at(0), pid: 1, resumed: false },
    ...healthyRun(150),
    { kind: "monitor_start", at: at(150 * 15 - 5), pid: 2, resumed: true },
    ...healthyRun(139, 150 * 15 + 5),
  ];
  const quick = summarizeSoak(quickRestart, RULES);
  assert.equal(quick.monitorRestarts, 1);
  assert.equal(quick.gaps.length, 0);
  assert.equal(quick.passed, true, "a restart that misses no sample keeps the window continuous");
  // ...while a crash that is restarted late fails the run.
  const lateRestart: SoakRecord[] = [...healthyRun(150), { kind: "monitor_start", at: at(150 * 15 + 60), pid: 2, resumed: true }, ...healthyRun(150, 150 * 15 + 60)];
  const late = summarizeSoak(lateRestart, RULES);
  assert.equal(late.passed, false);
  assert.equal(late.gaps[0]!.minutes, 75);

  // Missing samples: one dropped sample (30 min spacing) exceeds 15 + 10 min and fails.
  const missing = summarizeSoak(healthyRun(300).filter((_, i) => i !== 100), RULES);
  assert.equal(missing.gaps.length, 1);
  assert.equal(missing.gaps[0]!.minutes, 30);
  assert.equal(missing.passed, false);

  // Delayed samples: spacing of 24 min stays within tolerance; 26 min does not.
  const delayedOk = summarizeSoak(healthyRun(181, 0, 24), RULES);
  assert.equal(delayedOk.gaps.length, 0);
  assert.equal(delayedOk.passed, true);
  const delayedBad = summarizeSoak(healthyRun(170, 0, 26), RULES);
  assert.equal(delayedBad.gaps.length, 169);
  assert.equal(delayedBad.coveredHours, 0);
  assert.equal(delayedBad.passed, false);

  // Interrupted window: an unfinished run whose sampler went silent fails at evaluation time.
  const partial = healthyRun(100);
  assert.equal(summarizeSoak(partial, rules({ evaluatedAt: at(99 * 15 + 20) })).gaps.length, 0, "still on schedule");
  const silentNow = summarizeSoak(partial, rules({ evaluatedAt: at(99 * 15 + 90) }));
  assert.equal(silentNow.gaps.at(-1)!.kind, "trailing");
  assert.ok(silentNow.failureReasons.some(r => r.startsWith("monitoring interrupted")));
  assert.equal(summarizeSoak(healthy, rules({ evaluatedAt: at(100 * 60) })).passed, true, "a finished 72 h run is not penalized afterwards");

  // Database unavailable: a failed sample is recorded and fails the run even if spacing holds.
  const dbDown: SoakRecord[] = [...healthyRun(150), { kind: "sample_error", at: at(150 * 15), message: "connect ECONNREFUSED" }, ...healthyRun(139, 151 * 15)];
  const down = summarizeSoak(dbDown, RULES);
  assert.equal(down.sampleErrors, 1);
  assert.equal(down.coveredHours, 37.25, "coverage ends at the last good sample before the outage");
  assert.equal(down.gaps.length, 1, "the failed sample also leaves a gap in valid samples");
  assert.equal(down.passed, false);

  // Daemon outage: heartbeat older than the limit, or no heartbeat at all, fails.
  const daemonDown = summarizeSoak(healthy.map((s, i) => (i === 200 ? { ...s, heartbeatAgeSeconds: null } : s)), RULES);
  assert.equal(daemonDown.heartbeatBreaches, 1);
  assert.equal(daemonDown.passed, false);

  // Clock went backwards (or duplicate line): never counted as progress.
  const backwards = summarizeSoak([...healthyRun(150), sample(100, 97), ...healthyRun(140, 150 * 15)], RULES);
  assert.equal(backwards.clockAnomalies, 1);
  assert.equal(backwards.passed, false);

  // Legacy evidence (samples only, no events) is still evaluated, and old failures stay failures.
  assert.equal(summarizeSoak(healthy as SoakRecord[], RULES).passed, true);
  console.log("PASS soak continuity: sleep, crash/restart, missing, delayed, interrupted, database and daemon outages");
}
