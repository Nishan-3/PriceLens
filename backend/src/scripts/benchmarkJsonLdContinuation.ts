/**
 * Offline before/after benchmark for FRESH-FIX-1221 Task 1 (JSON-LD checkpoint continuation).
 *
 * Simulates the three largest live JSON-LD catalogs by size (620, 135 and 44 product URLs, from the
 * FRESH-1221 inventory) behind a mock HTTP server, and runs the real catalog runner for N budgeted
 * passes (5 product URLs per pass, scheduler page size 250, as the live daemon). Runs unchanged in
 * the P2 tree (before) and the P3 tree (after), each against its own disposable schema built from
 * that tree's migrations. No network; DATABASE_URL must be a disposable database.
 *
 * Usage: DATABASE_URL=... node --import tsx src/scripts/benchmarkJsonLdContinuation.ts <label> <out.json> [passes]
 */
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { ShopifyAdapter } from "../ingestion/shopifyAdapter.js";
import { PoliteHttpClient } from "../ingestion/tcgHttpClient.js";
import { runRetailerCatalogIngestion } from "../ingestion/tcgCatalogRunner.js";

const [label = "run", out = "jsonld-benchmark.json", passesArg = "150"] = process.argv.slice(2);
const passes = Number(passesArg);
const baseUrl = new URL(process.env.DATABASE_URL!);
if (/pricelens_db$/.test(baseUrl.pathname)) throw new Error("Refusing to run against the production database name");
const schema = `pricelens_bench_${randomUUID().replaceAll("-", "")}`;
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

const stores = [
  { slug: "bench-atlanta", products: 620 },
  { slug: "bench-showtime", products: 135 },
  { slug: "bench-nostalgium", products: 44 },
];

await pool.query(`CREATE SCHEMA ${schema}`);
const results: Array<Record<string, unknown>> = [];
try {
  applyMigrations();
  for (const store of stores) {
    const host = `${store.slug}.invalid`;
    const endpoint = `https://${host}/sitemap.xml`;
    let requests = 0;
    const productFetches = new Map<number, number>();
    const fetcher: typeof fetch = async input => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\n");
      requests++;
      if (url === endpoint) {
        const locs = Array.from({ length: store.products }, (_, i) => `<url><loc>https://${host}/shop/card-${String(i + 1).padStart(4, "0")}</loc></url>`);
        return new Response(`<urlset>${locs.join("")}</urlset>`);
      }
      const m = /\/shop\/card-(\d+)$/.exec(url);
      if (!m) return new Response("Not Found", { status: 404 });
      const n = Number(m[1]);
      productFetches.set(n, (productFetches.get(n) ?? 0) + 1);
      return new Response(`<html><head><script type="application/ld+json">${JSON.stringify({
        "@context": "https://schema.org", "@type": "Product", name: `Mana Vault ${n}`, sku: `SGL-MTG-SPG-${String(n).padStart(3, "0")}-ENN1`,
        offers: { "@type": "Offer", price: "1.99", priceCurrency: "USD", availability: "https://schema.org/InStock" },
      })}</script></head></html>`);
    };
    const { rows: [r] } = await pool.query<{ id: string }>(
      `INSERT INTO retailers (name, slug, base_url, is_active, platform, discovery_status, discovery_endpoint,
                              discovery_currency, retailer_lifecycle_status, refresh_interval_hours, country_code)
       VALUES ($1, $1, $2, TRUE, 'JSON_LD_SITEMAP', 'ADAPTER_INDEXABLE', $3, 'USD', 'DISCOVERED', 24, 'US') RETURNING id::text AS id`,
      [store.slug, `https://${host}`, endpoint]);
    const http = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1, fetcher });
    const entry = { sourceRowNumber: null, sourceFile: "bench", name: store.slug, slug: store.slug, normalizedDomain: host,
      homepageUrl: `https://${host}/`, catalogUrl: null, exactProductUrl: null, feedUrl: null, feedNote: null };
    let passesToComplete: number | null = null;
    let invalidations = 0;
    const started = performance.now();
    for (let p = 1; p <= passes; p++) {
      const res = await runRetailerCatalogIngestion(entry, http, new ShopifyAdapter(http), {
        retailerId: r!.id, pool, maxPages: 5, pageSize: 250, skipDiscoveryIfCached: true,
        cachedDiscovery: { retailerId: r!.id, slug: store.slug, discoveryStatus: "ADAPTER_INDEXABLE", discoveryEndpoint: endpoint,
          discoveryCurrency: "USD", discoveryReason: null, preferredPageSize: null },
        collectOffers: false,
      });
      if (res.checkpointInvalidated) invalidations++;
      if (passesToComplete === null && res.paginationStatus === "EXHAUSTED") passesToComplete = p;
    }
    const ms = performance.now() - started;
    const { rows: [l] } = await pool.query<{ active: number }>(`SELECT count(*)::int active FROM listings WHERE retailer_id = $1 AND is_active`, [r!.id]);
    const { rows: [cp] } = await pool.query<{ gen: number; next: number; size: number }>(
      `SELECT scan_generation::int gen, next_page::int next, page_size::int size FROM catalog_scan_checkpoints WHERE retailer_id = $1`, [r!.id]);
    const fetches = [...productFetches.values()].reduce((a, b) => a + b, 0);
    const row = {
      store: store.slug, catalogProducts: store.products, passes,
      distinctProductsObserved: productFetches.size,
      coverage: +(productFetches.size / store.products).toFixed(4),
      productFetches: fetches, requests, activeListings: l!.active,
      passesToFirstCompletion: passesToComplete, checkpointInvalidations: invalidations,
      finalCheckpoint: cp, ms: Math.round(ms),
    };
    results.push(row);
    console.log(JSON.stringify({ label, ...row }));
  }
  writeFileSync(out, JSON.stringify({ label, generatedAt: new Date().toISOString(), budgetUrlsPerPass: 5, schedulerPageSize: 250, results }, null, 2));
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
}
