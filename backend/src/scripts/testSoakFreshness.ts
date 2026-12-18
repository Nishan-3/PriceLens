import assert from "node:assert/strict";
import { summarizeSoak, type SoakSample } from "./soakFreshness.js";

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
console.log("PASS soak summary enforces 72h coverage, 95% freshness, lease recovery and heartbeat rules");
