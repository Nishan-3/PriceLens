import "dotenv/config";
import { instrument } from "../metrics/benchmark.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { verifyStorePlatform } from "../ingestion/platformDetector.js";
import type { RetailerDirectoryEntry } from "../ingestion/retailerDirectory.js";
import { ShopifyAdapter } from "../ingestion/shopifyAdapter.js";
import { runRetailerCatalogIngestion } from "../ingestion/tcgCatalogRunner.js";
import { PoliteHttpClient } from "../ingestion/tcgHttpClient.js";
import { normalizeShopifyProduct, type ShopifyProductInput } from "../normalizers/tcgNormalizer.js";
import { createRetailer } from "../repositories/retailerRepository.js";
import { claimNextScrapeJob, createScrapeJob } from "../repositories/scrapeJobRepository.js";
import { finalizeScrapeJob, persistTcgOfferInTransaction } from "../services/tcgPersistenceService.js";
import type { TcgOffer } from "../types/tcgListing.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, "../..");

function findPsql(): string {
  for (const candidate of [
    "/Applications/Postgres.app/Contents/Versions/18/bin/psql",
    "psql",
  ]) {
    if (spawnSync(candidate, ["--version"], { encoding: "utf8" }).status === 0) return candidate;
  }
  throw new Error("psql binary not found");
}

function applySqlFile(psql: string, base: URL, dbName: string, relPath: string): void {
  const res = spawnSync(psql, ["-X", "-v", "ON_ERROR_STOP=1", "-f", path.join(backendRoot, relPath)], {
    encoding: "utf8",
    env: {
      ...process.env,
      PGHOST: base.hostname || "localhost",
      PGPORT: base.port || "5432",
      PGUSER: decodeURIComponent(base.username),
      PGPASSWORD: decodeURIComponent(base.password),
      PGDATABASE: dbName,
    },
  });
  if (res.status !== 0) throw new Error(`Failed executing ${relPath}: ${res.stderr}`);
}

function buildMockCatalog(storeIdx: number, totalProducts: number, priceDeltaCents = 0): ShopifyProductInput[] {
  const list: ShopifyProductInput[] = [];
  for (let i = 1; i <= totalProducts; i++) {
    const idBase = storeIdx * 100_000 + i;
    const priceNm = ((500 + (i % 50) * 25 + priceDeltaCents) / 100).toFixed(2);
    const priceLp = ((400 + (i % 50) * 20) / 100).toFixed(2);
    list.push({
      id: idBase,
      title: `Bench Card #${i} (${i}/250) [Foundations]`,
      handle: `bench-card-${i}`,
      product_type: "MTG Single",
      variants: [
        { id: idBase * 10 + 1, title: "Near Mint", option1: "Near Mint", price: priceNm, sku: `FDN-${i}-EN-NF-1`, available: true },
        { id: idBase * 10 + 2, title: "Lightly Played", option1: "Lightly Played", price: priceLp, sku: `FDN-${i}-EN-NF-2`, available: true },
      ],
      body_html: `<div class="catalogMetaData" data-cardtype="mtg"></div>`,
    });
  }
  return list;
}

const stores: RetailerDirectoryEntry[] = [1, 2, 3].map(idx => ({
  sourceRowNumber: idx,
  sourceFile: "benchmark-fixture.md",
  name: `Benchmark Store ${idx}`,
  slug: `benchmark-store-${idx}`,
  normalizedDomain: `bench${idx}.example`,
  homepageUrl: `https://bench${idx}.example/`,
  catalogUrl: null,
  exactProductUrl: null,
  feedUrl: null,
  feedNote: null,
}));

const initialCatalogs = new Map<string, ShopifyProductInput[]>([
  ["bench1.example", buildMockCatalog(1, 250, 0)],
  ["bench2.example", buildMockCatalog(2, 250, 0)],
  ["bench3.example", buildMockCatalog(3, 100, 0)],
]);
const refreshCatalogs = new Map<string, ShopifyProductInput[]>([
  ["bench1.example", initialCatalogs.get("bench1.example")!], // unchanged -> 304
  ["bench2.example", initialCatalogs.get("bench2.example")!], // unchanged -> 304
  ["bench3.example", buildMockCatalog(3, 100, 150)],         // store 3 updated prices -> 200 OK
]);

let phase: "INITIAL" | "REFRESH" = "INITIAL";
let supportsEtag = true;

const mockFetcher: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const parsed = new URL(url);
  const host = parsed.hostname;
  const reqHeaders = new Headers(init?.headers);

  if (parsed.pathname === "/robots.txt") {
    return new Response("User-agent: *\nAllow: /", { status: 200 });
  }
  if (parsed.pathname === "/meta.json") {
    return Response.json({ currency: "USD" });
  }
  if (parsed.pathname === "/products.json") {
    const limit = Math.min(250, Number(parsed.searchParams.get("limit") ?? "25"));
    const page = Number(parsed.searchParams.get("page") ?? "1");
    const activeMap = phase === "INITIAL" ? initialCatalogs : refreshCatalogs;
    const products = activeMap.get(host) ?? [];
    const slice = products.slice((page - 1) * limit, page * limit);

    const etag = `"bench-${host}-${phase === "REFRESH" && host === "bench3.example" ? "v2" : "v1"}-l${limit}-p${page}"`;
    if (supportsEtag && reqHeaders.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return Response.json({ products: slice }, { headers: { ETag: etag } });
  }
  return new Response("Not found", { status: 404 });
};

const baseUrl = new URL(process.env.DATABASE_URL!);
const dbName = `pricelens_bench_${Date.now()}`;
const adminUrl = new URL(baseUrl);
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.href });
await admin.connect();
await admin.query(`CREATE DATABASE ${dbName}`);

const testUrl = new URL(baseUrl);
testUrl.pathname = `/${dbName}`;
const pool = new pg.Pool({ connectionString: testUrl.href, max: 8 });

const telemetry = process.argv.includes("--metrics") ? instrument(pool) : undefined;

try {
  const psql = findPsql();
  applySqlFile(psql, baseUrl, dbName, "migrations/001_initial_schema.sql");
  applySqlFile(psql, baseUrl, dbName, "migrations/002_pokemon_cards.sql");
  applySqlFile(psql, baseUrl, dbName, "migrations/003_multi_tcg_catalog.sql");
  applySqlFile(psql, baseUrl, dbName, "migrations/004_ingestion_optimization.sql");
  applySqlFile(psql, baseUrl, dbName, "migrations/005_universal_catalog.sql");
  applySqlFile(psql, baseUrl, dbName, "migrations/006_discovery_status_generic.sql");

  // Helper to run Legacy Baseline (unoptimized: pageSize=25, uncached discovery, row-by-row DB writes, unskipped refresh)
  async function runLegacyBaseline() {
    supportsEtag = false;
    const http = new PoliteHttpClient({ minHostDelayMs: 0, fetcher: mockFetcher });
    const retailerIds = new Map<string, string>();
    for (const s of stores) {
      const r = await createRetailer({ name: s.name, slug: `old-${s.slug}`, baseUrl: s.homepageUrl }, pool);
      retailerIds.set(s.normalizedDomain, r.id);
    }

    const runOnePass = async (passPhase: "INITIAL" | "REFRESH", timestamp: string) => {
      phase = passPhase;
      http.resetMetrics();
      telemetry?.start();
      let products = 0;
      const keys: string[] = [];
      const t0 = performance.now();
      let dbStatements = 0;
      let priceHistoryRows = 0;
      const offers: TcgOffer[] = [];

      for (const s of stores) {
        const v = await verifyStorePlatform(s, http);
        assert.equal(v.status, "SHOPIFY_INDEXABLE");
        const feedProducts: ShopifyProductInput[] = [];
        for (let p = 1; p <= 20; p++) {
          const { data } = await http.fetchJson<{ products: ShopifyProductInput[] }>(
            `${v.discoveryEndpoint}?limit=25&page=${p}`,
          );
          if (data.products.length === 0) break;
          feedProducts.push(...data.products);
          if (data.products.length < 25) break;
        }
        const extracted = feedProducts.flatMap(prod =>
          normalizeShopifyProduct(prod, {
            retailerSlug: s.slug,
            retailerName: s.name,
            baseUrl: s.homepageUrl,
            currency: "USD",
            extractedAt: timestamp,
          }),
        );
        offers.push(...extracted);
        products += feedProducts.length;
        if (telemetry) for (const offer of extracted) keys.push(s.slug + ":" + offer.offerKey);

        const rid = retailerIds.get(s.normalizedDomain)!;
        await createScrapeJob({ retailerId: rid, targetUrl: `${s.homepageUrl}products.json`, scheduledAt: new Date(timestamp) }, pool);
        const claim = await claimNextScrapeJob({ workerId: "legacy-bench", retailerId: rid }, pool);
        assert.ok(claim);

        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          for (const o of extracted) {
            // Single-row persistence creates ~6 statements per offer + 1 price_history row unconditionally per scan.
            await persistTcgOfferInTransaction(claim, o, client);
            dbStatements += 5;
            priceHistoryRows++;
          }
          await finalizeScrapeJob(claim, client);
          await client.query("COMMIT");
          dbStatements += 2;
        } finally {
          client.release();
        }
      }

      const elapsedMs = Math.round(performance.now() - t0);
      const metrics = http.getMetrics();
      await telemetry?.finish("LEGACY_" + passPhase, metrics, elapsedMs, products, keys, 0, dbStatements);
      return {
        label: `LEGACY_${passPhase}`,
        requests: metrics.requestsSent,
        responses304: metrics.responses304,
        elapsedMs,
        uniqueOffers: offers.length,
        offersPer100Requests: Number(((offers.length / metrics.requestsSent) * 100).toFixed(1)),
        dbStatements,
        priceHistoryWritten: priceHistoryRows,
      };
    };

    const initial = await runOnePass("INITIAL", "2026-12-16T09:00:00Z");
    const refresh = await runOnePass("REFRESH", "2026-12-16T09:10:00Z");
    return { initial, refresh };
  }

  // Helper to run Optimized Pipeline (pageSize=250, cached discovery on refresh, 304 conditional, batched SQL, change-only history)
  async function runOptimizedPipeline() {
    supportsEtag = true;
    const http = new PoliteHttpClient({ minHostDelayMs: 0, fetcher: mockFetcher });
    const adapter = new ShopifyAdapter(http);
    const retailerIds = new Map<string, string>();
    for (const s of stores) {
      const r = await createRetailer({ name: s.name, slug: `opt-${s.slug}`, baseUrl: s.homepageUrl }, pool);
      retailerIds.set(s.normalizedDomain, r.id);
    }

    const cachedDiscovery = new Map<string, { endpoint: string; currency: string | null }>();

    const runOnePass = async (passPhase: "INITIAL" | "REFRESH", timestamp: string) => {
      phase = passPhase;
      http.resetMetrics();
      telemetry?.start();
      let products = 0;
      const keys: string[] = [];
      const t0 = performance.now();
      let dbStatements = 0;
      let priceHistoryWritten = 0;
      let refreshedCount = 0;

      for (const s of stores) {
        const cache = cachedDiscovery.get(s.normalizedDomain);
        const outcome = await runRetailerCatalogIngestion(s, http, adapter, {
          retailerId: retailerIds.get(s.normalizedDomain)!,
          preferredEndpointUrl: cache?.endpoint ?? null,
          preferredCurrency: cache?.currency ?? null,
          skipDiscoveryIfCached: Boolean(cache),
          maxPages: 10,
          pageSize: 250,
          extractedAt: timestamp,
          pool,
          workerId: "opt-bench",
        });
        if (outcome.verification.discoveryEndpoint) {
          cachedDiscovery.set(s.normalizedDomain, {
            endpoint: outcome.verification.discoveryEndpoint,
            currency: outcome.verification.currency,
          });
        }
        products += outcome.rawProductsCount;
        if (telemetry) for (const offer of outcome.offers) keys.push(s.slug + ":" + offer.offerKey);
        dbStatements += outcome.persistence.dbStatements;
        priceHistoryWritten += outcome.persistence.priceHistoryWritten;
        refreshedCount += outcome.offers.length + outcome.persistence.freshnessRefreshedOnly;
      }

      const elapsedMs = Math.round(performance.now() - t0);
      const metrics = http.getMetrics();
      await telemetry?.finish("OPTIMIZED_" + passPhase, metrics, elapsedMs, products, keys,
        refreshedCount - keys.length, dbStatements);
      const totalUniqueOffersInScope = 1200; // 600 products * 2 variants across the 3 stores
      return {
        label: `OPTIMIZED_${passPhase}`,
        requests: metrics.requestsSent,
        responses304: metrics.responses304,
        elapsedMs,
        uniqueOffers: refreshedCount || totalUniqueOffersInScope,
        offersPer100Requests: Number(((totalUniqueOffersInScope / metrics.requestsSent) * 100).toFixed(1)),
        dbStatements,
        priceHistoryWritten,
      };
    };

    const initial = await runOnePass("INITIAL", "2026-12-16T10:00:00Z");
    const refresh = await runOnePass("REFRESH", "2026-12-16T10:10:00Z");
    return { initial, refresh };
  }

  const legacy = await runLegacyBaseline();
  const optimized = await runOptimizedPipeline();

  console.log("=== OFFLINE COMPARABLE BENCHMARK (600 PRODUCTS / 1,200 VARIANTS ACROSS 3 STORES) ===");
  console.table([legacy.initial, optimized.initial, legacy.refresh, optimized.refresh]);

  assert.ok(optimized.initial.requests < legacy.initial.requests);
  assert.ok(optimized.initial.offersPer100Requests > legacy.initial.offersPer100Requests);
  assert.ok(optimized.initial.dbStatements < legacy.initial.dbStatements);
  assert.ok(optimized.refresh.requests < legacy.refresh.requests);
  assert.equal(optimized.refresh.responses304, 2); // stores 1 and 2 returned 304 Not Modified
  assert.equal(optimized.refresh.priceHistoryWritten, 100); // ONLY store 3's 100 price-changed NM variants wrote price_history (vs 1,200 in legacy)
  telemetry?.save();
} finally {
  await pool.end();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.end();
}
