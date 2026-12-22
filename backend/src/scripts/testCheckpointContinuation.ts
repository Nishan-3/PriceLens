/**
 * Regression suite for FRESH-FIX-1221 Task 1: catalog checkpoint continuation.
 *
 * Production evidence (FRESH-1221): JSON-LD sitemap retailers persisted page_size = URL budget (5)
 * while the scheduler validated against 250, so every pass reset to the first five product URLs.
 * WooCommerce had the same mismatch (stored 100 vs requested 250).
 *
 * Runs against a disposable schema (all migrations applied) in the database named by DATABASE_URL.
 * Never point DATABASE_URL at production.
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
import {
  catalogCheckpointPageSize,
  JSON_LD_CHECKPOINT_UNIT,
  runRetailerCatalogIngestion,
  type CatalogRunOptions,
} from "../ingestion/tcgCatalogRunner.js";
import { initOrValidateCatalogCheckpoint } from "../services/tcgPersistenceService.js";

const baseUrl = new URL(process.env.DATABASE_URL!);
if (/pricelens_db$/.test(baseUrl.pathname)) throw new Error("Refusing to run against the production database name");
const schema = `pricelens_cp_test_${randomUUID().replaceAll("-", "")}`;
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
        PGOPTIONS: `-c search_path=${schema},public`,
        PGCLIENTMIN: "warning",
      },
    });
    if (res.status !== 0) throw new Error(`Failed applying ${file}: ${res.stderr}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Mock catalogs. Every request is logged so tests can assert exactly which products were fetched.
// ---------------------------------------------------------------------------------------------
interface MockCatalog {
  log: string[];
  failOnce: Set<string>;
  etags: boolean;
  products: number;
}

const ldProductUrl = (host: string, n: number) => `https://${host}/shop/card-${String(n).padStart(3, "0")}`;
const ldHtml = (n: number, cents: number) =>
  `<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Product",
    name: `Mana Vault ${n}`,
    sku: `SGL-MTG-SPG-${String(n).padStart(3, "0")}-ENN1`,
    offers: { "@type": "Offer", price: (cents / 100).toFixed(2), priceCurrency: "USD", availability: "https://schema.org/InStock" },
  })}</script></head></html>`;

function ldFetcher(host: string, cat: MockCatalog, sitemapPath = "/sitemap.xml"): typeof fetch {
  return async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\n");
    cat.log.push(url);
    if (url === `https://${host}${sitemapPath}`) {
      const locs = Array.from({ length: cat.products }, (_, i) => `<url><loc>${ldProductUrl(host, i + 1)}</loc></url>`);
      return new Response(`<urlset>${locs.join("")}</urlset>`, { headers: { "content-type": "application/xml" } });
    }
    const m = /\/shop\/card-(\d+)$/.exec(url);
    if (!m) return new Response("Not Found", { status: 404 });
    if (cat.failOnce.delete(url)) return new Response("upstream error", { status: 500 });
    const n = Number(m[1]);
    const etag = `"card-${n}"`;
    if (cat.etags && new Headers(init?.headers).get("if-none-match") === etag) return new Response(null, { status: 304 });
    return new Response(ldHtml(n, 100 + n), { headers: { "content-type": "text/html", ...(cat.etags ? { etag } : {}) } });
  };
}

function wcFetcher(host: string, cat: MockCatalog): typeof fetch {
  return async input => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n");
    cat.log.push(url.href);
    const page = Number(url.searchParams.get("page") ?? "1");
    const per = Number(url.searchParams.get("per_page") ?? "100");
    const items = [];
    for (let i = (page - 1) * per + 1; i <= Math.min(cat.products, page * per); i++) {
      items.push({
        id: i,
        name: `Mana Vault ${i}`,
        permalink: `https://${host}/product/card-${i}`,
        sku: `SGL-MTG-SPG-${String(i).padStart(3, "0")}-ENN1`,
        prices: { price: String(100 + i), currency_code: "USD", currency_minor_unit: 2 },
        categories: [{ name: "Magic: The Gathering Singles" }],
        is_in_stock: true,
      });
    }
    return new Response(JSON.stringify(items), {
      headers: { "content-type": "application/json", "x-wp-total": String(cat.products), "x-wp-totalpages": String(Math.ceil(cat.products / per)) },
    });
  };
}

async function seedRetailer(slug: string, platform: string, endpoint: string, status: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO retailers (name, slug, base_url, is_active, platform, discovery_status, discovery_endpoint,
                            discovery_currency, retailer_lifecycle_status, refresh_interval_hours, country_code)
     VALUES ($1, $1, $2, TRUE, $3, $4, $5, 'USD', 'DISCOVERED', 24, 'US') RETURNING id::text AS id`,
    [slug, `https://${slug}.invalid`, platform, status, endpoint],
  );
  return rows[0]!.id;
}

function entryFor(slug: string) {
  return {
    sourceRowNumber: null, sourceFile: "test", name: slug, slug, normalizedDomain: `${slug}.invalid`,
    homepageUrl: `https://${slug}.invalid/`, catalogUrl: null, exactProductUrl: null, feedUrl: null, feedNote: null,
  };
}

async function pass(slug: string, retailerId: string, endpoint: string, status: string, fetcher: typeof fetch, over: Partial<CatalogRunOptions> = {}) {
  const http = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1, fetcher });
  return runRetailerCatalogIngestion(entryFor(slug), http, new ShopifyAdapter(http), {
    retailerId,
    pool,
    maxPages: 5,
    pageSize: 250,
    skipDiscoveryIfCached: true,
    cachedDiscovery: {
      retailerId, slug, discoveryStatus: status as never, discoveryEndpoint: endpoint,
      discoveryCurrency: "USD", discoveryReason: null, preferredPageSize: null,
    },
    collectOffers: true,
    ...over,
  });
}

async function checkpoint(retailerId: string) {
  const { rows } = await pool.query<{ gen: number; status: string; next: number; size: number; url: string; completed: boolean }>(
    `SELECT scan_generation::int gen, scan_status status, next_page::int next, page_size::int size, catalog_url url,
            completed_at IS NOT NULL completed
     FROM catalog_scan_checkpoints WHERE retailer_id = $1`, [retailerId]);
  return rows[0]!;
}

async function activeListings(retailerId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int n FROM listings WHERE retailer_id = $1 AND is_active`, [retailerId]);
  return rows[0]!.n;
}

async function distinctOfferKeys(retailerId: string): Promise<{ rows: number; keys: number }> {
  const { rows } = await pool.query<{ rows: number; keys: number }>(
    `SELECT count(*)::int rows, count(DISTINCT offer_key)::int keys FROM listings WHERE retailer_id = $1`, [retailerId]);
  return rows[0]!;
}

const productFetches = (log: string[]) => log.filter(u => /\/shop\/card-\d+$/.test(u)).map(u => Number(/(\d+)$/.exec(u)![1]));

// ---------------------------------------------------------------------------------------------
await pool.query(`CREATE SCHEMA ${schema}`);
try {
  applyMigrations();

  // Unit: checkpoint identity is independent of the request budget.
  assert.equal(catalogCheckpointPageSize("https://a.invalid/sitemap.xml", 250), JSON_LD_CHECKPOINT_UNIT);
  assert.equal(catalogCheckpointPageSize("https://a.invalid/sitemap.xml", 100), JSON_LD_CHECKPOINT_UNIT);
  assert.equal(catalogCheckpointPageSize("https://a.invalid/wp-json/wc/store/v1/products", 250), 100);
  assert.equal(catalogCheckpointPageSize("https://a.invalid/wp-json/wc/store/v1/products", 40), 40);
  assert.equal(catalogCheckpointPageSize("https://a.invalid/products.json", 250), 250);
  console.log("PASS checkpoint identity: sitemap unit is one product URL, WooCommerce capped at 100, Shopify unchanged");

  // 1. Consecutive passes continue from the correct checkpoint.
  {
    const host = "ld1.invalid";
    const endpoint = `https://${host}/sitemap.xml`;
    const cat: MockCatalog = { log: [], failOnce: new Set(), etags: false, products: 12 };
    const id = await seedRetailer("ld1", "JSON_LD_SITEMAP", endpoint, "ADAPTER_INDEXABLE");
    const r1 = await pass("ld1", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    assert.equal(r1.paginationStatus, "CAPPED");
    let cp = await checkpoint(id);
    assert.deepEqual([cp.next, cp.size, cp.status], [6, JSON_LD_CHECKPOINT_UNIT, "CAPPED"]);
    const r2 = await pass("ld1", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    assert.equal(r2.checkpointInvalidated, false, "second pass must not invalidate the checkpoint");
    cp = await checkpoint(id);
    assert.equal(cp.next, 11);
    const r3 = await pass("ld1", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    assert.equal(r3.paginationStatus, "EXHAUSTED");
    cp = await checkpoint(id);
    assert.equal(cp.status, "EXHAUSTED");
    assert.equal(cp.completed, true);
    assert.deepEqual(productFetches(cat.log), Array.from({ length: 12 }, (_, i) => i + 1), "each product fetched exactly once, in order");
    assert.equal(await activeListings(id), 12);
    const d = await distinctOfferKeys(id);
    assert.equal(d.rows, d.keys, "no duplicate listings");
    console.log("PASS JSON-LD: three passes cover products 1-5, 6-10, 11-12 with no restart (pre-fix: always 1-5)");
  }

  // 2. Request-budget changes do not reset progress.
  {
    const host = "ld2.invalid";
    const endpoint = `https://${host}/sitemap.xml`;
    const cat: MockCatalog = { log: [], failOnce: new Set(), etags: false, products: 20 };
    const id = await seedRetailer("ld2", "JSON_LD_SITEMAP", endpoint, "ADAPTER_INDEXABLE");
    await pass("ld2", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat), { maxPages: 3 });
    assert.equal((await checkpoint(id)).next, 4);
    const r = await pass("ld2", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat), { maxPages: 7, pageSize: 100 });
    assert.equal(r.checkpointInvalidated, false);
    assert.equal((await checkpoint(id)).next, 11);
    await pass("ld2", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat), { maxPages: 2 });
    assert.equal((await checkpoint(id)).next, 13);
    assert.deepEqual(productFetches(cat.log), Array.from({ length: 12 }, (_, i) => i + 1));
    console.log("PASS JSON-LD: URL budget 3 -> 7 -> 2 and scheduler page size 250 -> 100 keep progress (1-3, 4-10, 11-12)");
  }

  // 3. Legitimate configuration changes still invalidate.
  {
    const host = "ld3.invalid";
    const endpoint = `https://${host}/sitemap.xml`;
    const moved = `https://${host}/sitemap_products_1.xml`;
    const cat: MockCatalog = { log: [], failOnce: new Set(), etags: false, products: 12 };
    const id = await seedRetailer("ld3", "JSON_LD_SITEMAP", endpoint, "ADAPTER_INDEXABLE");
    await pass("ld3", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    const before = await checkpoint(id);
    assert.equal(before.next, 6);
    const r = await pass("ld3", id, moved, "ADAPTER_INDEXABLE", ldFetcher(host, cat, "/sitemap_products_1.xml"));
    assert.equal(r.checkpointInvalidated, true, "a new catalog endpoint is a new catalog identity");
    const after = await checkpoint(id);
    assert.equal(after.url, moved);
    assert.equal(after.next, 6, "the new endpoint scan starts from its first product");
    assert.deepEqual(productFetches(cat.log), [1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
    const forced = await pass("ld3", id, moved, "ADAPTER_INDEXABLE", ldFetcher(host, cat, "/sitemap_products_1.xml"), { forceRestart: true });
    assert.equal(forced.checkpointInvalidated, true, "operator forceRestart still invalidates");

    // Shopify page size is part of the page numbering identity and must still invalidate.
    const shopId = await seedRetailer("shop3", "SHOPIFY", "https://shop3.invalid/products.json", "SHOPIFY_INDEXABLE");
    const a = await initOrValidateCatalogCheckpoint({ retailerId: shopId, catalogUrl: "https://shop3.invalid/products.json", pageSize: 250 }, pool);
    await pool.query(`UPDATE catalog_scan_checkpoints SET scan_status='CAPPED', next_page=9 WHERE retailer_id=$1`, [shopId]);
    const b = await initOrValidateCatalogCheckpoint({ retailerId: shopId, catalogUrl: "https://shop3.invalid/products.json", pageSize: 250 }, pool);
    assert.equal(b.invalidated, false);
    assert.equal(b.nextPage, 9);
    const c = await initOrValidateCatalogCheckpoint({ retailerId: shopId, catalogUrl: "https://shop3.invalid/products.json", pageSize: 100 }, pool);
    assert.equal(c.invalidated, true);
    assert.equal(c.nextPage, 1);
    assert.ok(c.scanGeneration > a.scanGeneration);
    console.log("PASS invalidation: endpoint change, forceRestart and Shopify page-size change still reset; budget does not");
  }

  // 4. Interrupted scans resume without losing or duplicating products.
  {
    const host = "ld4.invalid";
    const endpoint = `https://${host}/sitemap.xml`;
    const cat: MockCatalog = { log: [], failOnce: new Set([ldProductUrl(host, 8)]), etags: false, products: 12 };
    const id = await seedRetailer("ld4", "JSON_LD_SITEMAP", endpoint, "ADAPTER_INDEXABLE");
    await pass("ld4", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    const r2 = await pass("ld4", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    assert.equal(r2.paginationStatus, "INTERRUPTED");
    const cp = await checkpoint(id);
    assert.deepEqual([cp.status, cp.next], ["INTERRUPTED", 8], "resume point is the failed product");
    assert.equal(await activeListings(id), 7, "products 1-7 persisted before the failure");
    await pass("ld4", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    assert.equal((await checkpoint(id)).status, "EXHAUSTED");
    assert.deepEqual(productFetches(cat.log), [1, 2, 3, 4, 5, 6, 7, 8, 8, 9, 10, 11, 12], "only the failed product is retried");
    assert.equal(await activeListings(id), 12);
    const d = await distinctOfferKeys(id);
    assert.deepEqual([d.rows, d.keys], [12, 12]);
    console.log("PASS JSON-LD interruption: HTTP 500 on product 8 resumes at 8; 12 listings, no loss, no duplicates");
  }

  // 5. Full completion and subsequent refresh cycles.
  {
    const host = "ld5.invalid";
    const endpoint = `https://${host}/sitemap.xml`;
    const cat: MockCatalog = { log: [], failOnce: new Set(), etags: true, products: 7 };
    const id = await seedRetailer("ld5", "JSON_LD_SITEMAP", endpoint, "ADAPTER_INDEXABLE");
    await pass("ld5", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    await pass("ld5", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    const done = await checkpoint(id);
    assert.equal(done.status, "EXHAUSTED");
    const { rows: [t0] } = await pool.query<{ t: Date }>(`SELECT min(last_checked_at) t FROM listings WHERE retailer_id=$1`, [id]);
    cat.log.length = 0;
    // Refresh cycle 2: restarts from the first product with a new generation; unchanged pages answer 304.
    await new Promise(r => setTimeout(r, 15));
    const r1 = await pass("ld5", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat), { extractedAt: new Date().toISOString() });
    assert.equal(r1.checkpointInvalidated, false);
    assert.equal(r1.notModifiedPages, 5);
    let cp = await checkpoint(id);
    assert.ok(cp.gen > done.gen);
    assert.equal(cp.next, 6);
    await pass("ld5", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat), { extractedAt: new Date().toISOString() });
    cp = await checkpoint(id);
    assert.equal(cp.status, "EXHAUSTED");
    assert.deepEqual(productFetches(cat.log), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(await activeListings(id), 7, "a fully 304 refresh cycle delists nothing");
    const { rows: [t1] } = await pool.query<{ t: Date }>(`SELECT min(last_checked_at) t FROM listings WHERE retailer_id=$1`, [id]);
    assert.ok(t1!.t.getTime() > t0!.t.getTime(), "every listing was re-observed in the refresh cycle");
    // A product removed from the sitemap is delisted only after a complete pass.
    cat.products = 6;
    await pass("ld5", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    assert.equal(await activeListings(id), 7, "no delisting mid-pass");
    await pass("ld5", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    assert.equal(await activeListings(id), 6, "removed product delisted after the complete pass");
    console.log("PASS JSON-LD completion: EXHAUSTED -> new generation from product 1, 304 reuse, delist only after full pass");
  }

  // 5b. Legacy traversal (begun before migration 020, traversal_generation NULL): a multi-pass
  //     completion must not delist products observed in earlier passes.
  {
    const host = "ld5b.invalid";
    const endpoint = `https://${host}/sitemap.xml`;
    const cat: MockCatalog = { log: [], failOnce: new Set(), etags: false, products: 8 };
    const id = await seedRetailer("ld5b", "JSON_LD_SITEMAP", endpoint, "ADAPTER_INDEXABLE");
    await pass("ld5b", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    await pool.query(`UPDATE catalog_scan_checkpoints SET traversal_generation = NULL WHERE retailer_id = $1`, [id]);
    const r = await pass("ld5b", id, endpoint, "ADAPTER_INDEXABLE", ldFetcher(host, cat));
    assert.equal(r.paginationStatus, "EXHAUSTED");
    assert.equal(r.persistence.delistedCount, 0);
    assert.equal(await activeListings(id), 8, "unknown traversal start never mass-delists");
    console.log("PASS JSON-LD legacy traversal: NULL traversal_generation skips multi-pass delisting (8/8 stay active)");
  }

  // 6. WooCommerce continuation (stored 100 vs requested 250 also reset every pass).
  {
    const host = "wc6.invalid";
    const endpoint = `https://${host}/wp-json/wc/store/v1/products`;
    const cat: MockCatalog = { log: [], failOnce: new Set(), etags: false, products: 250 };
    const id = await seedRetailer("wc6", "WOOCOMMERCE", endpoint, "ADAPTER_INDEXABLE");
    await pass("wc6", id, endpoint, "ADAPTER_INDEXABLE", wcFetcher(host, cat), { maxPages: 1 });
    let cp = await checkpoint(id);
    assert.deepEqual([cp.next, cp.size], [2, 100]);
    const r = await pass("wc6", id, endpoint, "ADAPTER_INDEXABLE", wcFetcher(host, cat), { maxPages: 1 });
    assert.equal(r.checkpointInvalidated, false);
    cp = await checkpoint(id);
    assert.equal(cp.next, 3);
    await pass("wc6", id, endpoint, "ADAPTER_INDEXABLE", wcFetcher(host, cat), { maxPages: 1 });
    const pages = cat.log.map(u => new URL(u).searchParams.get("page"));
    // Pages 1-3 across passes, then the existing numbered-page reconciliation re-observes 1-2 before
    // completion-time delisting (unchanged behaviour).
    assert.deepEqual(pages, ["1", "2", "3", "1", "2"]);
    assert.equal((await checkpoint(id)).status, "EXHAUSTED");
    assert.equal(await activeListings(id), 250);
    console.log("PASS WooCommerce: pages 1, 2, 3 across passes at per_page=100, then reconciliation (pre-fix: page 1 every pass)");
  }

  console.log("ALL checkpoint continuation tests passed");
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
}
