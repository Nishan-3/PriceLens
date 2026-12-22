/**
 * FRESH-FIX-1221 Task 3: overlapping collection work.
 *
 * Runs the Shopify collection sub-feed runner against a disposable schema (DATABASE_URL, never
 * production) with three overlapping collections:
 *   singles   {1, 2, 3}      in-stock {2, 3', 4}  (3' = same card, different price)
 *   new-arrivals {1, 2}     (a subset of singles)
 *
 * Proves: overlap is measured; identical repeats skip only the redundant upsert; a changed repeat is
 * still persisted (price/stock change kept); unobserved listings are never marked fresh; the P1
 * coverage planner stops requesting the redundant collection without losing any key; and a
 * revalidation pass still discovers new products in a deferred collection.
 */
import "dotenv/config";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { ShopifyAdapter } from "../ingestion/shopifyAdapter.js";
import { PoliteHttpClient } from "../ingestion/tcgHttpClient.js";
import { runShopifyCollectionSubfeedsIngestion } from "../ingestion/tcgCatalogRunner.js";

const baseUrl = new URL(process.env.DATABASE_URL!);
if (/pricelens_db$/.test(baseUrl.pathname)) throw new Error("Refusing to run against the production database name");
const schema = `pricelens_overlap_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = new URL(baseUrl);
testUrl.searchParams.set("options", `-c search_path=${schema},public`);
const pool = new pg.Pool({ connectionString: testUrl.href, max: 4 });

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

const host = "overlap.invalid";
const card = (id: number, price = "2.00") => ({
  id, title: `Mock Card ${id} [SVI-${String(id).padStart(3, "0")}] - Near Mint`, handle: `mock-card-${id}`,
  product_type: "Pokemon Single", tags: ["Pokemon", "Single"], body_html: "",
  variants: [{ id: id * 10, title: "Near Mint", price, available: true, sku: `MC-${id}` }],
});
let collections: Record<string, Array<ReturnType<typeof card>>> = {};
const log: string[] = [];
const http = new PoliteHttpClient({
  minHostDelayMs: 0, maxRetries: 0,
  fetcher: async input => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n");
    log.push(url.pathname);
    const m = /^\/collections\/([^/]+)\/products\.json$/.exec(url.pathname);
    const page = Number(url.searchParams.get("page") ?? "1");
    const products = m && page === 1 ? collections[m[1]!] ?? [] : [];
    return new Response(JSON.stringify({ products }), { headers: { "content-type": "application/json" } });
  },
});
const entry = { sourceRowNumber: null, sourceFile: "test", name: "overlap", slug: "overlap", normalizedDomain: host,
  homepageUrl: `https://${host}`, catalogUrl: null, exactProductUrl: null, feedUrl: null, feedNote: null };

await pool.query(`CREATE SCHEMA ${schema}`);
try {
  applyMigrations();
  const { rows: [r] } = await pool.query<{ id: string }>(
    `INSERT INTO retailers (name, slug, base_url, is_active, platform, discovery_status, discovery_endpoint,
                            discovery_currency, retailer_lifecycle_status, refresh_interval_hours, country_code)
     VALUES ('overlap', 'overlap', $1, TRUE, 'SHOPIFY', 'SHOPIFY_INDEXABLE', $2, 'USD', 'DISCOVERED', 24, 'US')
     RETURNING id::text AS id`, [`https://${host}`, `https://${host}/products.json`]);
  const retailerId = r!.id;
  // Root head recently synced (not due); three due collections.
  await pool.query(
    `INSERT INTO catalog_subfeed_checkpoints (retailer_id, endpoint_url, collection_handle, collection_title, scan_status, page_size, scan_started_at, last_synced_at)
     VALUES ($1, $2, '__root_head__', 'Primary catalog head pages', 'EXHAUSTED', 250, now() - interval '1 hour', now() - interval '50 minutes')`,
    [retailerId, `https://${host}/products.json`]);
  for (const [handle, title] of [["pokemon-singles", "Pokemon Singles"], ["pokemon-singles-in-stock", "Pokemon Singles - In Stock"], ["pokemon-new-arrivals", "Pokemon New Arrivals"]]) {
    await pool.query(
      `INSERT INTO catalog_subfeed_checkpoints (retailer_id, endpoint_url, collection_handle, collection_title, scan_status, page_size)
       VALUES ($1, $2, $3, $4, 'PENDING', 250)`,
      [retailerId, `https://${host}/collections/${handle}/products.json`, handle, title]);
  }
  const run = (extractedAt: string, coverage = false) => runShopifyCollectionSubfeedsIngestion(entry, http, new ShopifyAdapter(http), {
    retailerId, originUrl: `https://${host}`, primaryEndpointUrl: `https://${host}/products.json`, currency: "USD",
    pool, workerId: "overlap-test", pageSize: 250, maxPagesPerSubfeed: 5, refreshIntervalHours: 24, extractedAt,
    ...(coverage ? { collectionCoverage: { algorithm: "GREEDY_PER_PAGE" as const } } : {}),
  });
  const makeDue = () => pool.query(
    `UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '25 hours', last_synced_at = now() - interval '25 hours'
     WHERE retailer_id = $1 AND collection_handle <> '__root_head__'`, [retailerId]);
  const checked = async () => new Map((await pool.query<{ k: string; t: Date; active: boolean; price: number }>(
    `SELECT offer_key k, last_checked_at t, is_active active, latest_price_cents price FROM listings WHERE retailer_id = $1`, [retailerId],
  )).rows.map(x => [x.k.split(":")[1]!, x]));
  const history = async (n: number) => (await pool.query<{ c: number }>(
    `SELECT count(*)::int c FROM price_history ph JOIN listings l ON l.id = ph.listing_id WHERE l.retailer_id = $1 AND l.offer_key LIKE $2`,
    [retailerId, `shopify:${n}:%`])).rows[0]!.c;

  // 1. Overlap measured; identical repeats skip only the redundant upsert; a changed repeat is kept.
  collections = {
    "pokemon-singles": [card(1), card(2), card(3)],
    "pokemon-singles-in-stock": [card(2), card(3, "2.50"), card(4)],
    "pokemon-new-arrivals": [card(1), card(2)],
  };
  const t1 = new Date(Date.now() - 60_000).toISOString();
  const r1 = await run(t1);
  assert.equal(r1.offersProcessedCount, 8, "all eight collection memberships were fetched and counted");
  assert.equal(r1.crossCollectionRepeats, 4, "four memberships repeat a key seen earlier in the run");
  assert.equal(r1.repeatWritesSkipped, 3, "three identical repeats skip the redundant upsert");
  assert.equal(r1.persistence.listingsUpserted + r1.persistence.freshnessRefreshedOnly <= 5, true, "at most 5 listing writes instead of 8");
  let l = await checked();
  assert.equal(l.size, 4);
  for (const k of ["1", "2", "3", "4"]) assert.equal(l.get(k)!.t.toISOString(), t1, `card ${k} observed at the run time`);
  // The changed repeat (card 3 at 2.50) reached persistence: only 3 of 4 repeats were skipped. Two
  // observations at the same instant resolve exactly as without the skip (unchanged behaviour).
  const h3 = await history(3);
  console.log(`PASS overlap: 8 memberships, 4 repeats measured, 3 identical upserts skipped, changed repeat sent to persistence (${h3} history row at one instant)`);

  // 2. Unobserved listings are never marked fresh (card 4 leaves every collection).
  collections["pokemon-singles"] = [card(1), card(2), card(3, "2.75")];
  collections["pokemon-singles-in-stock"] = [card(2), card(3, "2.75")];
  await makeDue();
  const t2 = new Date(Date.now() - 30_000).toISOString();
  const r2 = await run(t2);
  assert.equal(r2.repeatWritesSkipped, 4, "all four repeats are identical in this run (card 3 at 2.75 everywhere)");
  l = await checked();
  assert.equal(Number(l.get("3")!.price), 275, "the later price change is persisted");
  assert.equal(await history(3), h3 + 1, "and recorded once in price history");
  assert.equal(l.get("4")!.t.toISOString(), t1, "card 4 was not observed, so its last_checked_at is unchanged");
  assert.equal(l.get("4")!.active, true, "collection sub-feeds never delist on absence");
  for (const k of ["1", "2", "3"]) assert.equal(l.get(k)!.t.toISOString(), t2);
  console.log("PASS price change in a later run persisted once; unobserved listing keeps its previous last_checked_at and stays active");

  // 3. Coverage planner. Stored evidence (run 2): singles {1,2,3}, in-stock {2,3}, new-arrivals {1,2}:
  //    both smaller collections are subsets of singles and are deferred. Card 4 has meanwhile
  //    returned to the in-stock collection only: it must not be marked fresh until that collection
  //    is fetched again.
  collections["pokemon-singles-in-stock"] = [card(2), card(3, "2.75"), card(4)];
  await makeDue();
  log.length = 0;
  const t3 = new Date().toISOString();
  const r3 = await run(t3, true);
  assert.ok(r3.coveragePlan, "a plan was computed from stored complete-pass evidence");
  assert.equal(r3.coverageDeferredSkipped, 2);
  const fetched3 = log.filter(p => p.startsWith("/collections/"));
  assert.deepEqual(fetched3, ["/collections/pokemon-singles/products.json"], "only the covering collection is requested (3 -> 1)");
  l = await checked();
  for (const k of ["1", "2", "3"]) assert.equal(l.get(k)!.t.toISOString(), t3, `card ${k} refreshed by the selected collection`);
  assert.equal(l.get("4")!.t.toISOString(), t1, "card 4 was not fetched, so it is not marked fresh");
  const deferrals = (await pool.query<{ h: string; until: Date; decision: string }>(
    `SELECT collection_handle h, coverage_deferred_until until, coverage_decision decision
     FROM catalog_subfeed_checkpoints WHERE collection_handle IN ('pokemon-new-arrivals', 'pokemon-singles-in-stock')`)).rows;
  assert.equal(deferrals.length, 2);
  for (const d of deferrals) {
    assert.equal(d.decision, "DEFER_REDUNDANT");
    const hours = (d.until.getTime() - Date.now()) / 3_600_000;
    assert.ok(hours > 0 && hours <= 72, `${d.h} deferral is bounded by revalidation (${hours.toFixed(1)} h)`);
  }
  console.log("PASS coverage: 2 redundant collections skipped (3 -> 1 requests), cards 1-3 refreshed, unfetched card 4 not marked fresh, deferrals end within 72 h");

  // 4. Revalidation keeps discovery: once deferrals end both collections are fetched again; card 4
  //    and a new product 5 that only new-arrivals lists are found.
  collections["pokemon-new-arrivals"] = [card(1), card(2), card(5)];
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET coverage_deferred_until = now() - interval '1 minute' WHERE coverage_decision = 'DEFER_REDUNDANT'`);
  await makeDue();
  log.length = 0;
  const t4 = new Date().toISOString();
  await run(t4, true);
  assert.ok(log.some(p => p.includes("pokemon-new-arrivals")) && log.some(p => p.includes("pokemon-singles-in-stock")), "revalidation fetches deferred collections");
  l = await checked();
  assert.equal(l.get("4")!.t.toISOString(), t4, "card 4 observed again at revalidation");
  assert.ok(l.has("5") && l.get("5")!.active, "new product 5 found only in a deferred collection is discovered");
  console.log("PASS revalidation: deferred collections fetched again, card 4 re-observed and new product 5 discovered");
  console.log("ALL collection overlap tests passed");
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
}
