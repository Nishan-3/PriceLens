/**
 * FRESH-FIX-1221 Task 2: target-market refresh policy, fairness and starvation prevention.
 *
 * Part A is pure (no database). Part B runs real refresh cycles against a disposable schema in the
 * database named by DATABASE_URL (never production).
 */
import "dotenv/config";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import {
  applyMarketPolicy,
  isTargetMarket,
  loadLastNonTargetJobAt,
  nonTargetSlotOpen,
  type MarketPolicyEntry,
} from "../services/marketRefreshPolicy.js";

// ------------------------------------------------------------------------------------------------
// A. Pure policy
// ------------------------------------------------------------------------------------------------
assert.equal(isTargetMarket({ countryCode: "US", discoveryCurrency: "USD" }), true);
assert.equal(isTargetMarket({ countryCode: "US", discoveryCurrency: null }), true, "unknown currency on a US store counts as USD");
assert.equal(isTargetMarket({ countryCode: "US", discoveryCurrency: "cad" }), false, "US store pricing in CAD is outside the USD metric");
assert.equal(isTargetMarket({ countryCode: "CA", discoveryCurrency: "CAD" }), false);
assert.equal(isTargetMarket({ countryCode: "CA", discoveryCurrency: "USD" }), false);
assert.equal(isTargetMarket({ countryCode: null, discoveryCurrency: "USD" }), false, "unverified country is not the target market");
console.log("PASS target market is country US with USD (or unknown) pricing");

type E = MarketPolicyEntry & { market: "T" | "N" };
const entry = (id: string, market: "T" | "N", waitingMin = 0): E =>
  ({ retailerId: id, market, nextRefreshAt: new Date(Date.UTC(2026, 11, 21, 0, 0) - waitingMin * 60_000).toISOString() });
const isT = (all: E[]) => (id: string) => all.find(e => e.retailerId === id)!.market === "T";

{
  const due = [entry("ca-mythic", "N", 600), entry("us-1", "T"), entry("us-2", "T"), entry("au-1", "N", 10)];
  const open = applyMarketPolicy(due, isT(due), { mode: "TARGET_FIRST", maxRetailers: 5, nonTargetSlotOpen: true });
  assert.deepEqual(open.entries.map(e => e.retailerId), ["us-1", "us-2", "ca-mythic"], "targets first, one non-target (oldest waiting)");
  assert.equal(open.nonTargetGranted, "ca-mythic");
  assert.equal(open.nonTargetDeferred, 1);
  const closed = applyMarketPolicy(due, isT(due), { mode: "TARGET_FIRST", maxRetailers: 5, nonTargetSlotOpen: false });
  assert.deepEqual(closed.entries.map(e => e.retailerId), ["us-1", "us-2"]);
  assert.equal(closed.nonTargetDeferred, 2);
  const only = applyMarketPolicy(due, isT(due), { mode: "TARGET_ONLY", maxRetailers: 5, nonTargetSlotOpen: true });
  assert.deepEqual(only.entries.map(e => e.retailerId), ["us-1", "us-2"]);
  const all = applyMarketPolicy(due, isT(due), { mode: "ALL", maxRetailers: 5, nonTargetSlotOpen: false });
  assert.deepEqual(all.entries.map(e => e.retailerId), due.map(e => e.retailerId), "ALL keeps legacy planner order");
  console.log("PASS policy modes: TARGET_FIRST grants one oldest-waiting non-target slot, TARGET_ONLY excludes, ALL is unchanged");
}

{
  // Starvation prevention: the target market alone could fill every slot; the granted non-target
  // retailer is still inside the first maxRetailers entries.
  const due = [...Array.from({ length: 12 }, (_, i) => entry(`us-${i}`, "T")), entry("ca-1", "N")];
  const d = applyMarketPolicy(due, isT(due), { mode: "TARGET_FIRST", maxRetailers: 5, nonTargetSlotOpen: true });
  assert.ok(d.entries.slice(0, 5).some(e => e.retailerId === "ca-1"), "reserved slot within maxRetailers");
  assert.equal(d.entries.slice(0, 5).filter(e => e.market === "T").length, 4, "the target market keeps maxRetailers - 1 slots");
  console.log("PASS starvation: a saturated target market cannot starve the non-target slot, and keeps 4 of 5 slots");
}

{
  // 24-hour simulation at the measured cadence (one cycle every ~2 min, 5 slots, gap 60 min):
  // the Canadian store is always due (276 collections) and two other non-target stores rotate in.
  // Before (a8c00b5 order, no gating): the CA store ran in about half of all cycles (FRESH-1221).
  const gap = 60;
  let lastNonTarget: Date | null = null;
  const waiting = new Map<string, number>([["ca-mythic", -3], ["au-guf", -2], ["gb-x", -1]]);
  const served = new Map<string, number>();
  let targetSlots = 0;
  let cycles = 0;
  for (let t = 0; t < 24 * 60; t += 2) {
    cycles++;
    const now = new Date(Date.UTC(2026, 11, 21) + t * 60_000);
    const due: E[] = [
      ...["us-flipside", "us-a", "us-b", "us-c"].map(id => entry(id, "T")),
      ...[...waiting].map(([id, w]) => ({ retailerId: id, market: "N" as const, nextRefreshAt: new Date(w * 60_000).toISOString() })),
    ];
    const d = applyMarketPolicy(due, isT(due), { mode: "TARGET_FIRST", maxRetailers: 5, nonTargetSlotOpen: nonTargetSlotOpen(lastNonTarget, now, gap) });
    const selected = d.entries.slice(0, 5);
    targetSlots += selected.filter(e => e.market === "T").length;
    if (d.nonTargetGranted) {
      served.set(d.nonTargetGranted, (served.get(d.nonTargetGranted) ?? 0) + 1);
      waiting.set(d.nonTargetGranted, t); // served: waits from now
      lastNonTarget = now;
    }
  }
  const counts = ["ca-mythic", "au-guf", "gb-x"].map(id => served.get(id) ?? 0);
  assert.equal(counts.reduce((a, b) => a + b, 0), 24, "one non-target pass per hour");
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `non-target retailers rotate fairly: ${counts}`);
  assert.equal(targetSlots, cycles * 4, "every cycle still serves all four due target retailers");
  const caShare = (served.get("ca-mythic") ?? 0) / cycles;
  assert.ok(caShare < 0.02, `CA store in ${(caShare * 100).toFixed(1)}% of cycles (measured ~50% before)`);
  console.log(`PASS 24h simulation: ${cycles} cycles, non-target passes ${counts.join("/")} (CA/AU/GB), CA in ${(caShare * 100).toFixed(1)}% of cycles, targets never displaced`);
}

// ------------------------------------------------------------------------------------------------
// B. Real refresh cycles on a disposable schema
// ------------------------------------------------------------------------------------------------
const baseUrl = new URL(process.env.DATABASE_URL!);
if (/pricelens_db$/.test(baseUrl.pathname)) throw new Error("Refusing to run against the production database name");
const schema = `pricelens_market_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = new URL(baseUrl);
testUrl.searchParams.set("options", `-c search_path=${schema},public`);
process.env.DATABASE_URL = testUrl.href;
const pool = new pg.Pool({ connectionString: testUrl.href, max: 4 });
const { runPriceRefreshCycle, collectSchedulerMonitoringSnapshot } = await import("../services/priceRefreshScheduler.js");
const { PoliteHttpClient } = await import("../ingestion/tcgHttpClient.js");

function applyMigrations(): void {
  const dir = path.resolve("migrations");
  for (const file of readdirSync(dir).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort()) {
    const res = spawnSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", "-f", path.join(dir, file)], {
      encoding: "utf8",
      env: {
        ...process.env,
        PGHOST: baseUrl.searchParams.get("host") || baseUrl.hostname || "localhost",
        PGPORT: baseUrl.port || "5432",
        PGUSER: decodeURIComponent(baseUrl.username),
        PGPASSWORD: decodeURIComponent(baseUrl.password),
        PGDATABASE: baseUrl.pathname.slice(1),
        PGOPTIONS: `-c search_path=${schema},public -c client_min_messages=warning`,
      },
    });
    if (res.status !== 0) throw new Error(`Failed applying ${file}: ${res.stderr}`);
  }
}

async function seed(slug: string, country: string | null, currency: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO retailers (name, slug, base_url, is_active, platform, discovery_status, discovery_endpoint,
                            discovery_currency, retailer_lifecycle_status, refresh_interval_hours, country_code)
     VALUES ($1, $1, $2, TRUE, 'SHOPIFY', 'SHOPIFY_INDEXABLE', $3, $4, 'DISCOVERED', 24, $5) RETURNING id::text AS id`,
    [slug, `https://${slug}.invalid`, `https://${slug}.invalid/products.json`, currency, country],
  );
  return rows[0]!.id;
}

const requested: string[] = [];
const http = new PoliteHttpClient({
  minHostDelayMs: 0, maxRetries: 0,
  fetcher: async input => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n");
    requested.push(url.hostname.replace(".invalid", ""));
    const page = Number(url.searchParams.get("page") ?? "1");
    const id = [...url.hostname].reduce((a, c) => a + c.charCodeAt(0), 0) * 10;
    const products = page === 1 ? [{
      id, title: `Mock Card ${id} [SVI-${String(id % 999).padStart(3, "0")}] - Near Mint`, handle: `mock-${id}`,
      product_type: "Pokemon Single", tags: ["Pokemon", "Single"], body_html: "",
      variants: [{ id: id * 10, title: "Near Mint", price: "2.00", available: true, sku: `MC-${id}` }],
    }] : [];
    return new Response(JSON.stringify({ products }), { headers: { "content-type": "application/json" } });
  },
});

await pool.query(`CREATE SCHEMA ${schema}`);
try {
  applyMigrations();
  await seed("mp-us-a", "US", "USD");
  await seed("mp-us-b", "US", "USD");
  const caId = await seed("mp-ca", "CA", "CAD");
  const auId = await seed("mp-au", "AU", "AUD");
  await seed("mp-us-cad", "US", "CAD");

  const before = await collectSchedulerMonitoringSnapshot(pool);
  const c1 = await runPriceRefreshCycle({ pool, httpClient: http, maxRetailers: 5, force: true, random: () => 0.5 });
  assert.equal(c1.marketPolicyMode, "TARGET_FIRST");
  const ran1 = new Set(c1.results.map(r => r.slug));
  assert.ok(ran1.has("mp-us-a") && ran1.has("mp-us-b"), "both target retailers run");
  const nonTargetRan1 = ["mp-ca", "mp-au", "mp-us-cad"].filter(s => ran1.has(s));
  assert.equal(nonTargetRan1.length, 1, `exactly one non-target retailer in the slot (got ${nonTargetRan1})`);
  assert.equal(c1.nonTargetDeferred, 2);
  assert.equal(c1.plan.filter(p => p.action === "SKIP_MARKET_POLICY").length, 2, "held retailers are visible in the plan");

  // Immediately afterwards the shared slot is closed: target work proceeds, other markets wait.
  const c2 = await runPriceRefreshCycle({ pool, httpClient: http, maxRetailers: 5, force: true, random: () => 0.5 });
  const ran2 = new Set(c2.results.map(r => r.slug));
  assert.ok(ran2.has("mp-us-a") && ran2.has("mp-us-b"));
  assert.equal(["mp-ca", "mp-au", "mp-us-cad"].filter(s => ran2.has(s)).length, 0, "no non-target pass within the gap");
  assert.equal(c2.nonTargetGranted, null);

  // After the gap a different, longer-waiting non-target retailer gets the slot (rotation).
  await pool.query(`UPDATE scrape_jobs SET scheduled_at = scheduled_at - interval '61 minutes'`);
  const c3 = await runPriceRefreshCycle({ pool, httpClient: http, maxRetailers: 5, force: true, random: () => 0.5 });
  const granted3 = c3.nonTargetGranted;
  assert.ok(granted3 !== null && !nonTargetRan1.includes(c3.results.find(r => r.retailerId === granted3)?.slug ?? ""),
    "the next slot rotates to a non-target retailer that has not run yet");
  const last = await loadLastNonTargetJobAt(pool);
  assert.ok(last && Date.now() - last.getTime() < 60_000);

  // Non-US data is preserved: nothing is deleted or deactivated, and the denominator is unchanged.
  const { rows: [kept] } = await pool.query<{ n: number }>(
    `SELECT count(*)::int n FROM listings WHERE retailer_id IN ($1, $2) AND is_active`, [caId, auId]);
  assert.ok(kept!.n >= 1, "non-target listings remain active");
  const after = await collectSchedulerMonitoringSnapshot(pool);
  const { rows: [usd] } = await pool.query<{ n: number }>(
    `SELECT count(*)::int n FROM listings l JOIN retailers r ON r.id=l.retailer_id
     WHERE l.is_active AND r.is_active AND r.country_code='US' AND l.latest_currency='USD'`);
  assert.equal(after.activeUsUsdListings, usd!.n, "freshness denominator is the unchanged US/USD definition");
  assert.ok(after.activeUsUsdListings >= before.activeUsUsdListings);

  // TARGET_ONLY and explicit targets still behave as before.
  const only = await runPriceRefreshCycle({ pool, dryRun: true, maxRetailers: 50, force: true, marketPolicy: { mode: "TARGET_ONLY" } });
  assert.ok(only.plan.filter(p => p.action === "ENQUEUE").every(p => !["mp-ca", "mp-au", "mp-us-cad"].includes(p.slug)));
  assert.equal(only.plan.find(p => p.slug === "mp-us-cad")?.action, "SKIP_MARKET_POLICY", "US store priced in CAD is held by TARGET_ONLY");
  const explicit = await runPriceRefreshCycle({ pool, dryRun: true, retailerSlug: "mp-ca", force: true });
  assert.deepEqual(explicit.plan.filter(p => p.action === "ENQUEUE").map(p => p.slug), ["mp-ca"]);
  console.log("PASS real cycles: one non-target slot, closed within the gap, rotated after it, US/CAD treated as non-target, data and denominator preserved");
  console.log("ALL market policy tests passed");
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
  const { shutdownPool } = await import("../config/database.js");
  await shutdownPool().catch(() => undefined);
}
