import "dotenv/config";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { importRetailerDirectoryToDb, loadRetailerDirectory } from "../ingestion/retailerDirectory.js";
import { ShopifyAdapter } from "../ingestion/shopifyAdapter.js";
import { runRetailerCatalogIngestion, runShopifyCollectionSubfeedsIngestion } from "../ingestion/tcgCatalogRunner.js";
import {
  applyPlaceholderRemediation,
  planPlaceholderRemediation,
  rollbackPlaceholderRemediation,
} from "./remediatePlaceholderListings.js";
import { PoliteHttpClient } from "../ingestion/tcgHttpClient.js";
import { normalizeShopifyProduct, type ShopifyProductInput } from "../normalizers/tcgNormalizer.js";
import { findLatestPricesByListingIds, findPriceHistoryByListingId } from "../repositories/priceHistoryRepository.js";
import { findListingsByRetailerId } from "../repositories/listingRepository.js";
import { claimNextScrapeJob, createScrapeJob } from "../repositories/scrapeJobRepository.js";
import {
  finalizeScrapeJob,
  initOrValidateCatalogCheckpoint,
  loadAllCatalogCheckpoints,
  updateCatalogSubfeedCheckpointInTransaction,
  persistTcgOfferInTransaction,
  isCandidateTcgItemCompatible,
  isEligibleTcgCollectionFeed,
  loadCatalogSubfeeds,
  persistTcgOfferBatchInTransaction,
  upsertCatalogSubfeeds,
  selectCompatibleTcgItem,
} from "../services/tcgPersistenceService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, "../..");
const batch1Path = path.join(backendRoot, "docs", "retailer_source.md");

function findPsql(): string {
  for (const candidate of [
    "/Applications/Postgres.app/Contents/Versions/18/bin/psql",
    "psql",
  ]) {
    const check = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (check.status === 0) return candidate;
  }
  throw new Error("psql binary not found");
}

function applySqlFile(psql: string, base: URL, schema: string, relPath: string): void {
  const dbName = decodeURIComponent(base.pathname.slice(1));
  const rawSql = readFileSync(path.join(backendRoot, relPath), "utf8");
  const scopedSql = relPath.startsWith("tests/database/")
    ? rawSql.replace(/SET LOCAL search_path\s*=\s*public\s*,\s*pg_catalog\s*;/gi, `SET LOCAL search_path = ${schema}, pg_catalog;`)
    : rawSql;
  const res = spawnSync(psql, ["-X", "-v", "ON_ERROR_STOP=1", "-f", "-"], {
    input: scopedSql,
    encoding: "utf8",
    env: {
      ...process.env,
      PGHOST: base.searchParams.get("host") || base.hostname || "localhost",
      PGPORT: base.port || "5432",
      PGUSER: decodeURIComponent(base.username),
      PGPASSWORD: decodeURIComponent(base.password),
      PGDATABASE: dbName,
      PGOPTIONS: `-c search_path=${schema}`,
    },
  });
  if (res.status !== 0) {
    throw new Error(`Failed executing ${relPath}: ${res.stderr}`);
  }
}

const baseUrl = new URL(process.env.DATABASE_URL!);
const schema = `pricelens_tcg_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = new URL(baseUrl);
testUrl.searchParams.set("options", `-c search_path=${schema}`);
const pool = new pg.Pool({ connectionString: testUrl.href });
await pool.query(`CREATE SCHEMA ${schema}`);
const tempDir = mkdtempSync(path.join(tmpdir(), "pricelens-db-batch-"));

try {
  const psql = findPsql();
  applySqlFile(psql, baseUrl, schema, "migrations/001_initial_schema.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/002_pokemon_cards.sql");

  // Seed legacy electronics + 002 Pokémon rows before applying 003 to prove preservation.
  await pool.query(`
    WITH ep AS (
      INSERT INTO products (name, brand, model, normalized_brand, normalized_model)
      VALUES ('Sony WH-1000XM5', 'Sony', 'WH1000XM5/B', 'sony', 'wh1000xm5/b') RETURNING id
    ), ev AS (
      INSERT INTO product_variants (product_id, color, normalized_color)
      SELECT id, 'Black', 'black' FROM ep RETURNING id
    ), pp AS (
      INSERT INTO products (product_type, name) VALUES ('POKEMON_CARD', 'Pikachu') RETURNING id
    ), pcp AS (
      INSERT INTO pokemon_card_prints (
        product_id, card_name, normalized_card_name, set_code, normalized_set_code,
        set_name, collector_number, normalized_collector_number
      ) SELECT id, 'Pikachu', 'pikachu', 'BASE', 'base', 'Base Set', '58/102', '58/102' FROM pp RETURNING product_id
    ), pv AS (
      INSERT INTO product_variants (product_id, product_type) SELECT product_id, 'POKEMON_CARD' FROM pcp RETURNING id, product_id
    ), pcv AS (
      INSERT INTO pokemon_card_variants (variant_id, product_id, language, normalized_language, finish, normalized_finish)
      SELECT id, product_id, 'English', 'en', 'Normal', 'normal' FROM pv RETURNING variant_id
    ), r AS (
      INSERT INTO retailers (name, slug, base_url) VALUES ('Legacy Dual Store', 'legacy-dual-store', 'https://legacy.invalid') RETURNING id
    )
    INSERT INTO listings (
      retailer_id, variant_id, listing_domain, offer_key, title,
      brand, model, color, condition,
      card_name, set_name, collector_number, language, finish, is_graded, card_condition,
      url, match_status, first_seen_at, last_seen_at
    )
    SELECT r.id, ev.id, 'ELECTRONICS', 'legacy-sony', 'Sony WH-1000XM5',
           'Sony', 'WH1000XM5/B', 'Black', 'NEW',
           NULL, NULL, NULL, NULL, NULL, FALSE, NULL,
           'https://legacy.invalid/sony', 'MATCH', NOW(), NOW()
    FROM r, ev
    UNION ALL
    SELECT r.id, pcv.variant_id, 'POKEMON_CARD', 'legacy-pikachu', 'Pikachu 58/102',
           NULL, NULL, NULL, 'UNKNOWN',
           'Pikachu', 'Base Set', '58/102', 'English', 'Normal', FALSE, 'NM',
           'https://legacy.invalid/pikachu', 'MATCH', NOW(), NOW()
    FROM r, pcv;
  `);

  applySqlFile(psql, baseUrl, schema, "migrations/003_multi_tcg_catalog.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/004_ingestion_optimization.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/005_universal_catalog.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/006_discovery_status_generic.sql");
  applySqlFile(psql, baseUrl, schema, "tests/database/test_pokemon_schema.sql");
  applySqlFile(psql, baseUrl, schema, "tests/database/test_multi_tcg_schema.sql");
  applySqlFile(psql, baseUrl, schema, "tests/database/test_ingestion_optimization.sql");
  applySqlFile(psql, baseUrl, schema, "tests/database/test_universal_catalog.sql");

  applySqlFile(psql, baseUrl, schema, "migrations/010_retailer_country_market.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/011_shipping_policies.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/012_checkpoint_pages_subfeeds_and_safeguards.sql");

  applySqlFile(psql, baseUrl, schema, "migrations/013_serialize_market_rollup_refresh.sql");
  // Code from 016 on requires its columns (scan deadlines, learned page size, placeholder registry).
  applySqlFile(psql, baseUrl, schema, "migrations/016_refresh_deadlines_page_size_and_price_placeholders.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/017_rate_limit_cooldowns.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/018_collection_coverage_plan.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/019_listing_index_reduction.sql");

  const { rows: preservedRows } = await pool.query<{ listing_domain: string; game: string | null; product_category: string | null }>(
    `SELECT listing_domain, game, product_category FROM listings ORDER BY listing_domain`,
  );
  assert.deepEqual(preservedRows, [
    { listing_domain: "ELECTRONICS", game: null, product_category: null },
    { listing_domain: "POKEMON_CARD", game: "POKEMON", product_category: "SINGLE" },
  ]);
  console.log("PASS 003 migration preserves existing ELECTRONICS and POKEMON_CARD rows + SQL test suites pass");

  // 1. Import all stores from retailer_source.md, then re-import with an added batch file without duplicates.
  const expectedUnique = loadRetailerDirectory([batch1Path]).deduplicatedCount;
  const firstImport = await importRetailerDirectoryToDb([batch1Path], pool);
  assert.equal(firstImport.persistedCount, expectedUnique);

  const batch2Path = path.join(tempDir, "retailer_batch_2.md");
  writeFileSync(
    batch2Path,
    `| # | Store Name | Homepage URL | Catalog URL | Exact Product-Page URL | Feed / API URL |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 998 | **Smoke and Mirrors Hobby** | https://www.smokeandmirrorshobby.com/ | UNKNOWN | UNKNOWN | UNKNOWN |
| 999 | **Batch 2 Card Vault** | https://batch2vault.invalid/ | UNKNOWN | UNKNOWN | UNKNOWN |
`,
  );
  const secondImport = await importRetailerDirectoryToDb([batch1Path, batch2Path], pool);
  assert.equal(secondImport.persistedCount, expectedUnique + 1);
  const { rows: retailerCountRows } = await pool.query<{ total: string }>("SELECT count(*)::text AS total FROM retailers");
  assert.equal(retailerCountRows[0]?.total, String(expectedUnique + 2)); // +1 legacy store +1 new store
  console.log(`PASS ${expectedUnique} retailers imported and future batch file adds 1 new store without duplicates`);

  const smokeRetailer = firstImport.retailers.find(r => r.slug === "smoke-and-mirrors-hobby");
  assert.ok(smokeRetailer);

  // 2. Persist two variants (NM and LP) from one product page URL, then re-ingest NM at a new price.
  const charizard: ShopifyProductInput = {
    id: 8609161216199,
    title: "Charizard ex (223/197) (OBF)",
    handle: "charizard-ex-223-197-obf",
    vendor: "Pokemon",
    product_type: "Pokemon Single",
    variants: [
      { id: 46150616023239, title: "Near Mint - Holofoil", option1: "Near Mint - Holofoil", price: "91.40", sku: "7337363-EN", available: true },
      { id: 46150616056007, title: "Lightly Played - Holofoil", option1: "Lightly Played - Holofoil", price: "73.10", sku: "7337364-EN", available: true },
    ],
    body_html: `<table class="singles-description-table"><tbody>
      <tr><td>Set:</td><td>SV03: Obsidian Flames</td></tr>
      <tr><td>Number:</td><td>223/197</td></tr>
    </tbody></table><div class="catalogMetaData" data-cardtype="pokemon"></div>`,
  };

  const t1 = "2026-12-16T11:00:00Z";
  const t2 = "2026-12-16T12:00:00Z";
  const offersT1 = normalizeShopifyProduct(charizard, {
    retailerSlug: smokeRetailer.slug,
    retailerName: smokeRetailer.name,
    baseUrl: smokeRetailer.baseUrl!,
    currency: "USD",
    extractedAt: t1,
  });

  const job1 = await createScrapeJob(
    { retailerId: smokeRetailer.id, targetUrl: offersT1[0]!.productUrl, scheduledAt: new Date(t1) },
    pool,
  );
  const claim1 = await claimNextScrapeJob({ workerId: "tcg-test-worker" }, pool);
  assert.equal(claim1?.id, job1.id);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r1 = await persistTcgOfferInTransaction(claim1, offersT1[0]!, client);
    const r2 = await persistTcgOfferInTransaction(claim1, offersT1[1]!, client);
    await finalizeScrapeJob(claim1, client);
    await client.query("COMMIT");
    assert.equal(r1.status, "SAVED");
    assert.equal(r2.status, "SAVED");
    assert.notEqual(r1.listingId, r2.listingId);
    assert.equal(r1.productId, r2.productId);
    assert.equal(r1.variantId, r2.variantId);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  // Repeated ingestion of NM at $89.50 updates listing without duplicating it.
  const updatedCharizard: ShopifyProductInput = {
    ...charizard,
    variants: [{ ...charizard.variants![0]!, price: "89.50" }],
  };
  const [nmOfferT2] = normalizeShopifyProduct(updatedCharizard, {
    retailerSlug: smokeRetailer.slug,
    retailerName: smokeRetailer.name,
    baseUrl: smokeRetailer.baseUrl!,
    currency: "USD",
    extractedAt: t2,
  });
  assert.ok(nmOfferT2);

  await createScrapeJob(
    { retailerId: smokeRetailer.id, targetUrl: nmOfferT2.productUrl, scheduledAt: new Date(t2) },
    pool,
  );
  const claim2 = await claimNextScrapeJob({ workerId: "tcg-test-worker" }, pool);
  assert.ok(claim2);

  const client2 = await pool.connect();
  try {
    await client2.query("BEGIN");
    const r3 = await persistTcgOfferInTransaction(claim2, nmOfferT2, client2);
    await finalizeScrapeJob(claim2, client2);
    await client2.query("COMMIT");
    assert.equal(r3.status, "SAVED");
  } catch (error) {
    await client2.query("ROLLBACK");
    throw error;
  } finally {
    client2.release();
  }

  const listings = await findListingsByRetailerId(smokeRetailer.id, pool);
  assert.equal(listings.length, 2);
  const nmListing = listings.find(l => l.offerKey === offersT1[0]!.offerKey);
  const lpListing = listings.find(l => l.offerKey === offersT1[1]!.offerKey);
  assert.ok(nmListing && lpListing);
  const nmHistory = await findPriceHistoryByListingId(nmListing.id, pool);
  assert.equal(nmHistory.length, 2);
  assert.equal(nmHistory[0]?.priceCents, 8950);
  assert.equal(nmHistory[1]?.priceCents, 9140);
  const latestAll = await findLatestPricesByListingIds([nmListing.id, lpListing.id], pool);
  assert.equal(latestAll.length, 2);
  console.log("PASS multi-variant separation, idempotent listing updates, and price history updates");

  // 3. Multi-TCG persistence: Lorcana SAVED, unknown currency PENDING, accessory EXCLUDED.
  const [lorcanaOffer] = normalizeShopifyProduct(
    {
      id: 777,
      title: "Buzz Lightyear - On the Way (56) [Promo Cards]",
      handle: "buzz-lightyear",
      product_type: "Lorcana Single",
      variants: [{ id: 7771, title: "Near Mint Holofoil", price: "58.65", sku: "PROMO-56-EN-HF-1", available: true }],
      body_html: `<div class="catalogMetaData" data-cardtype="lor"></div>`,
    },
    {
      retailerSlug: "zulus-board-games",
      retailerName: "Zulu's Board Games",
      baseUrl: "https://zulusgames.com/",
      currency: "USD",
      extractedAt: t2,
    },
  );
  const [unknownCurrencyOffer] = normalizeShopifyProduct(
    {
      id: 778,
      title: "Charizard ex (223/197) (OBF)",
      handle: "charizard-unknown-curr",
      product_type: "Pokemon Single",
      variants: [{ id: 7781, title: "Near Mint - Holofoil", price: "90.00", sku: "7337363-EN", available: true }],
      body_html: charizard.body_html ?? null,
    },
    {
      retailerSlug: "zulus-board-games",
      retailerName: "Zulu's Board Games",
      baseUrl: "https://zulusgames.com/",
      currency: null,
      extractedAt: t2,
    },
  );
  const [accessoryOffer] = normalizeShopifyProduct(
    {
      id: 779,
      title: "Katana Sleeves 100ct",
      handle: "katana-sleeves",
      variants: [{ id: 7791, title: "Black", price: "11.99", available: true }],
    },
    {
      retailerSlug: "zulus-board-games",
      retailerName: "Zulu's Board Games",
      baseUrl: "https://zulusgames.com/",
      currency: "USD",
      extractedAt: t2,
    },
  );
  assert.ok(lorcanaOffer && unknownCurrencyOffer && accessoryOffer);

  const zulu = firstImport.retailers.find(r => r.slug === "zulus-board-games")!;
  const zJob = await createScrapeJob(
    { retailerId: zulu.id, targetUrl: "https://zulusgames.com/products.json", scheduledAt: new Date(t2) },
    pool,
  );
  const zClaim = await claimNextScrapeJob({ workerId: "tcg-test-worker" }, pool);
  assert.equal(zClaim?.id, zJob.id);

  const lorRes = await persistTcgOfferInTransaction(zClaim, lorcanaOffer, pool);
  const unkCurrRes = await persistTcgOfferInTransaction(zClaim, unknownCurrencyOffer, pool);
  const accRes = await persistTcgOfferInTransaction(zClaim, accessoryOffer, pool);
  await finalizeScrapeJob(zClaim, pool);

  assert.equal(lorRes.status, "SAVED");
  assert.equal(unkCurrRes.status, "PENDING");
  assert.ok(unkCurrRes.reasons.includes("unknown_currency"));
  assert.equal(accRes.status, "EXCLUDED");

  const { rows: unkRows } = await pool.query<{ currency: string }>(
    "SELECT currency FROM price_history WHERE id = $1::bigint",
    [unkCurrRes.priceObservationId],
  );
  assert.equal(unkRows[0]?.currency, "UNKNOWN");
  console.log("PASS multi-TCG SAVED, UNKNOWN currency retained as PENDING, and ACCESSORY marked EXCLUDED");

  // 4. Interruption/resume, mutable-page reconciliation, checkpoint invalidation,
  //    unchanged price-history dedup vs price change, and safe complete-scan delisting.
  const baxterEntry = loadRetailerDirectory([batch1Path]).entries.find(e => e.slug === "baxters-cards-games-baxters-realm")!;
  const baxterRetailer = firstImport.retailers.find(r => r.slug === baxterEntry.slug)!;

  let scenario: "PHASE1_CAP" | "PHASE2_RESUME_SHIFTED" | "PHASE3_UNCHANGED_304" | "PHASE4_CHANGED_DELIST" = "PHASE1_CAP";
  const page1CardA = {
    id: 50001,
    title: "Lightning Bolt [Collector's Edition]",
    handle: "lightning-bolt-ce",
    product_type: "MTG Single",
    variants: [{ id: 500011, title: "Near Mint", price: "10.00", sku: "CED-10-EN-NF-1", available: true }],
    body_html: `<div class="catalogMetaData" data-cardtype="mtg"></div>`,
  };
  const page2CardB = {
    id: 50002,
    title: "Dark Ritual [Collector's Edition]",
    handle: "dark-ritual-ce",
    product_type: "MTG Single",
    variants: [{ id: 500021, title: "Near Mint", price: "5.00", sku: "CED-11-EN-NF-1", available: true }],
    body_html: `<div class="catalogMetaData" data-cardtype="mtg"></div>`,
  };
  const page2CardC = {
    id: 50003,
    title: "Giant Growth [Collector's Edition]",
    handle: "giant-growth-ce",
    product_type: "MTG Single",
    variants: [{ id: 500031, title: "Near Mint", price: "2.00", sku: "CED-12-EN-NF-1", available: true }],
    body_html: `<div class="catalogMetaData" data-cardtype="mtg"></div>`,
  };

  const mockFetcher: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
    if (url.endsWith("/meta.json")) return Response.json({ currency: "USD" });

    const parsedUrl = new URL(url);
    const page = parsedUrl.searchParams.get("page") ?? "1";
    const limit = parsedUrl.searchParams.get("limit") ?? "1";

    if (scenario === "PHASE1_CAP") {
      if (page === "1") return Response.json({ products: [page1CardA] }, { headers: { ETag: '"p1-v1"' } });
      return new Response("Temp 503", { status: 503 });
    }
    if (scenario === "PHASE2_RESUME_SHIFTED") {
      // Simulate item B moving from page 2 to page 1 during mutable pagination.
      if (page === "1") return Response.json({ products: [page2CardB] }, { headers: { ETag: '"p1-v2"' } });
      if (page === "2") return Response.json({ products: [page2CardC] }, { headers: { ETag: '"p2-v2"' } });
      return Response.json({ products: [] });
    }
    if (scenario === "PHASE3_UNCHANGED_304") {
      if (limit === "2" && page === "1" && headers.get("if-none-match") === '"full-v1"') {
        return new Response(null, { status: 304, headers: { ETag: '"full-v1"' } });
      }
      if (limit === "2" && page === "1") {
        return Response.json(
          { products: [page1CardA, page2CardB, page2CardC] },
          { headers: { ETag: '"full-v1"' } },
        );
      }
      return Response.json({ products: [] });
    }
    // PHASE4_CHANGED_DELIST: card C disappeared completely & card A price changed from 10.00 -> 11.50
    const updatedA = {
      ...page1CardA,
      variants: [{ ...page1CardA.variants[0]!, price: "11.50", available: false }],
    };
    if (limit === "2" && page === "1") {
      return Response.json({ products: [updatedA, page2CardB] }, { headers: { ETag: '"full-v2"' } });
    }
    return Response.json({ products: [] });
  };

  const simHttp = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, fetcher: mockFetcher });
  const simAdapter = new ShopifyAdapter(simHttp);
  const endpointUrl = "https://baxtersrealm.com/products.json";

  // Phase 1: Interruption after committing page 1 -> must NOT delist anything and saves next_page = 2.
  const unrelatedJob = await createScrapeJob({
    retailerId: baxterRetailer.id, targetUrl: endpointUrl + "?unrelated", scheduledAt: new Date(0),
  }, pool);
  const run1 = await runRetailerCatalogIngestion(baxterEntry, simHttp, simAdapter, {
    retailerId: baxterRetailer.id,
    preferredEndpointUrl: endpointUrl,
    preferredCurrency: "USD",
    skipDiscoveryIfCached: true,
    maxPages: 1,
    pageSize: 1,
    extractedAt: "2026-12-16T10:00:00Z",
    pool,
  });
  assert.equal(run1.paginationStatus, "CAPPED");
  assert.equal(run1.nextPage, 2);
  const unrelated = await pool.query("SELECT status FROM scrape_jobs WHERE id = $1", [unrelatedJob.id]);
  assert.equal(unrelated.rows[0].status, "PENDING");
  console.log("PASS page submission preserves an older job for the same retailer");
  assert.equal(run1.persistence.saved, 1);

  // Phase 2: Resume from page 2 -> hits end on page 3 -> runs reconciliation pass on page 1 -> catches shifted cardB!
  scenario = "PHASE2_RESUME_SHIFTED";
  const run2 = await runRetailerCatalogIngestion(baxterEntry, simHttp, simAdapter, {
    retailerId: baxterRetailer.id,
    preferredEndpointUrl: endpointUrl,
    preferredCurrency: "USD",
    skipDiscoveryIfCached: true,
    maxPages: 5,
    pageSize: 1,
    extractedAt: "2026-12-16T10:10:00Z",
    pool,
  });
  assert.equal(run2.resumedFromPage, 2);
  assert.equal(run2.reconciliationRan, true);
  assert.equal(run2.paginationStatus, "EXHAUSTED");

  // Card A was deleted by shop in Phase 2 shifting, so reconciliation complete scan delisted Card A!
  const baxterListingsAfterRun2 = await findListingsByRetailerId(baxterRetailer.id, pool);
  assert.equal(baxterListingsAfterRun2.find(l => l.offerKey === "shopify:50001:500011")?.isActive, false);
  assert.equal(baxterListingsAfterRun2.find(l => l.offerKey === "shopify:50002:500021")?.isActive, true);
  assert.equal(baxterListingsAfterRun2.find(l => l.offerKey === "shopify:50003:500031")?.isActive, true);

  // Phase 3: Changing pageSize (1 -> 2) invalidates checkpoint cleanly and refreshes without duplicating price_history for unchanged Card B & C!
  scenario = "PHASE3_UNCHANGED_304";
  const run3a = await runRetailerCatalogIngestion(baxterEntry, simHttp, simAdapter, {
    retailerId: baxterRetailer.id,
    preferredEndpointUrl: endpointUrl,
    preferredCurrency: "USD",
    skipDiscoveryIfCached: true,
    maxPages: 5,
    pageSize: 2,
    extractedAt: "2026-12-16T10:20:00Z",
    pool,
  });
  assert.equal(run3a.checkpointInvalidated, true);
  // Card A is reactivated while (price, shipping, currency, in_stock) matches prior snapshots on A, B, and C -> 0 duplicate price_history rows!
  assert.equal(run3a.persistence.unchangedSnapshotsSkipped, 3);
  assert.equal(run3a.persistence.priceHistoryWritten, 0);

  // Conditional 304 Not Modified pass -> 0 price_history writes and updates freshness last_checked_at!
  const run3b = await runRetailerCatalogIngestion(baxterEntry, simHttp, simAdapter, {
    retailerId: baxterRetailer.id,
    preferredEndpointUrl: endpointUrl,
    preferredCurrency: "USD",
    skipDiscoveryIfCached: true,
    maxPages: 5,
    pageSize: 2,
    extractedAt: "2026-12-16T10:30:00Z",
    pool,
  });
  assert.equal(run3b.notModifiedPages, 1);
  assert.equal(run3b.persistence.priceHistoryWritten, 0);
  assert.equal(run3b.persistence.freshnessRefreshedOnly, 3);

  // Phase 4: Card A changes price + stock (writes new price_history), Card C vanishes -> delisted!
  scenario = "PHASE4_CHANGED_DELIST";
  const run4 = await runRetailerCatalogIngestion(baxterEntry, simHttp, simAdapter, {
    retailerId: baxterRetailer.id,
    preferredEndpointUrl: endpointUrl,
    preferredCurrency: "USD",
    skipDiscoveryIfCached: true,
    maxPages: 5,
    pageSize: 2,
    extractedAt: "2026-12-16T10:40:00Z",
    pool,
  });
  assert.equal(run4.paginationStatus, "EXHAUSTED");
  assert.equal(run4.persistence.priceHistoryWritten, 1); // ONLY Card A changed
  assert.equal(run4.persistence.delistedCount, 1); // ONLY Card C disappeared

  const listingA = (await findListingsByRetailerId(baxterRetailer.id, pool)).find(l => l.offerKey === "shopify:50001:500011")!;
  const historyA = await findPriceHistoryByListingId(listingA.id, pool);
  assert.equal(historyA[0]?.priceCents, 1150);
  assert.equal(historyA[0]?.inStock, false);

  const latest = run4.offers.find(o=>o.offerKey===listingA.offerKey);
  assert.ok(latest);
  const checkpoint = (await loadAllCatalogCheckpoints(pool)).get(baxterRetailer.id)!;
  const guard = await pool.connect();
  try {
    await guard.query("BEGIN");
    const base = {
      retailerId: baxterRetailer.id, scrapeJobId: unrelatedJob.id,
      catalogScope: endpointUrl, scanGeneration: checkpoint.scanGeneration,
    };
    for (const checkedAt of ["2026-12-16T10:01:00Z", latest.extractedAt]) {
      const result = await persistTcgOfferBatchInTransaction({
        ...base, checkedAt, offers: [{ ...latest, extractedAt: checkedAt, priceCents: 1 }],
      }, guard);
      assert.equal(result.listingsUpserted, 0);
      assert.equal(result.priceHistoryWritten, 0);
      const cached = await persistTcgOfferBatchInTransaction({
        ...base, checkedAt, offers: [], notModifiedOfferKeys: [latest.offerKey],
      }, guard);
      assert.equal(cached.freshnessRefreshedOnly, 0);
    }
    const later = "2026-12-16T11:00:00Z";
    await persistTcgOfferBatchInTransaction({
      ...base, checkedAt: later, offers: [{ ...latest, extractedAt: later, finish: null }],
    }, guard);
    const row = await guard.query("SELECT variant_id, match_status, finish FROM listings WHERE id=$1", [listingA.id]);
    assert.deepEqual(row.rows[0], { variant_id: null, match_status: "PENDING", finish: null });

    // Cross-scope subfeed scan starting at scanGeneration=1 must still refresh newer observations.
    await guard.query(`UPDATE listings SET last_scan_id = 3 WHERE id = $1`, [listingA.id]);
    const crossScopeLater = "2026-12-16T11:05:00Z";
    const crossScopeRes = await persistTcgOfferBatchInTransaction({
      retailerId: baxterRetailer.id,
      scrapeJobId: unrelatedJob.id,
      catalogScope: `${endpointUrl}/subfeed`,
      scanGeneration: 1,
      checkedAt: crossScopeLater,
      offers: [{ ...latest, extractedAt: crossScopeLater, finish: null }],
    }, guard);
    assert.equal(crossScopeRes.listingsUpserted, 1);
    assert.equal(crossScopeRes.priceHistoryWritten, 0);
    assert.equal(crossScopeRes.unchangedSnapshotsSkipped, 1);
    const zeroAt = "2026-12-16T11:06:00Z";
    await persistTcgOfferBatchInTransaction({
      ...base, checkedAt: zeroAt, offers: [{ ...latest, extractedAt: zeroAt, priceCents: 0 }],
    }, guard);
    assert.equal((await guard.query("SELECT is_active FROM listings WHERE id=$1", [listingA.id])).rows[0].is_active, false);
  } finally {
    try { await guard.query("ROLLBACK"); } finally { guard.release(true); }
  }
  console.log("PASS stale and tied batches, stale 304 responses, cross-scope subfeed updates, and unresolved identity reset");

  const sub = await pool.query(
    "INSERT INTO catalog_subfeed_checkpoints (retailer_id,endpoint_url) VALUES ($1,$2) RETURNING id",
    [baxterRetailer.id, endpointUrl],
  );
  const checkpointUpdate = {
    subfeedId: sub.rows[0].id, retailerId: baxterRetailer.id, endpointUrl,
    scanStatus: "CAPPED" as const, nextPage: 2, pageSize: 1, nextCursor: null,
    pagesFetchedDelta: 1, rawProductsDelta: 1, uniqueOffersDelta: 1,
    boundaryProductIds: [], lastError: null,
  };
  const winner = await pool.connect();
  const late = await pool.connect();
  try {
    await winner.query("BEGIN");
    await winner.query("UPDATE catalog_subfeed_checkpoints SET scan_generation=2 WHERE id=$1", [checkpointUpdate.subfeedId]);
    await updateCatalogSubfeedCheckpointInTransaction({ ...checkpointUpdate, scanGeneration: 2 }, winner);
    const rejected = assert.rejects(updateCatalogSubfeedCheckpointInTransaction({
      ...checkpointUpdate, scanGeneration: 1, nextPage: 1,
    }, late), /superseded/);
    await winner.query("COMMIT");
    await rejected;
    const cursor = await late.query("SELECT next_page, pages_fetched FROM catalog_subfeed_checkpoints WHERE id=$1", [checkpointUpdate.subfeedId]);
    assert.deepEqual(cursor.rows[0], { next_page: 2, pages_fetched: 1 });
  } finally {
    winner.release(true);
    late.release(true);
  }
  console.log("PASS concurrent subfeed takeover fences late checkpoint updates");

  scenario = "PHASE1_CAP";
  const forwardOnlyOptions = {
    retailerId: baxterRetailer.id,
    preferredEndpointUrl: endpointUrl,
    preferredCurrency: "USD",
    skipDiscoveryIfCached: true,
    preserveExistingInventory: true,
    pageSize: 1,
    pool,
  };
  const firstSlice = await runRetailerCatalogIngestion(baxterEntry, simHttp, simAdapter, {
    ...forwardOnlyOptions, maxPages: 1, extractedAt: "2026-12-16T11:20:00Z",
  });
  assert.equal(firstSlice.paginationStatus, "CAPPED");
  assert.equal(firstSlice.nextPage, 2);
  const inventoryBeforeResume = await findListingsByRetailerId(baxterRetailer.id, pool);
  const retained = inventoryBeforeResume.find(l => l.offerKey === "shopify:50002:500021")!;
  const retainedHistory = await findPriceHistoryByListingId(retained.id, pool);

  scenario = "PHASE2_RESUME_SHIFTED";
  const continued = await runRetailerCatalogIngestion(baxterEntry, simHttp, simAdapter, {
    ...forwardOnlyOptions, maxPages: 5, extractedAt: "2026-12-16T11:30:00Z",
  });
  assert.equal(continued.resumedFromPage, 2);
  assert.equal(continued.paginationStatus, "EXHAUSTED");
  assert.equal(continued.reconciliationRan, true);
  assert.equal(continued.persistence.delistedCount, 0);
  const retainedAfter = (await findListingsByRetailerId(baxterRetailer.id, pool)).find(l => l.id === retained.id);
  assert.equal(retainedAfter?.isActive, true);
  assert.deepEqual(await findPriceHistoryByListingId(retained.id, pool), retainedHistory);
  console.log("PASS continuation completes from the saved page and preserves earlier inventory and price history");

  const concurrentJobs = await Promise.all([1, 2].map(n => createScrapeJob({
    retailerId: baxterRetailer.id, targetUrl: endpointUrl, scheduledAt: new Date(1700000000000 + n),
  }, pool)));
  const firstWriter = await pool.connect();
  const secondWriter = await pool.connect();
  try {
    const write = (index: 0 | 1, at: string) => persistTcgOfferBatchInTransaction({
      retailerId: baxterRetailer.id, scrapeJobId: concurrentJobs[index]!.id,
      catalogScope: endpointUrl + (index === 0 ? "/root" : "/collection"), scanGeneration: 5-index,
      checkedAt: at, offers: [{ ...latest, extractedAt: at, priceCents: 4321 }],
    }, index === 0 ? firstWriter : secondWriter);
    await firstWriter.query("BEGIN");
    await secondWriter.query("BEGIN");
    assert.equal((await write(0, "2026-12-16T12:00:00Z")).priceHistoryWritten, 1);
    const pid = (await secondWriter.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const competingWrite = write(1, "2026-12-16T12:01:00Z");
    try {
      const deadline = Date.now() + 5000;
      while (!(await pool.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [pid])).rows[0].n) {
        assert.ok(Date.now() < deadline, "overlapping catalog scopes must contend for the listing");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await firstWriter.query("COMMIT");
    } finally {
      await firstWriter.query("ROLLBACK");
    }
    const refreshed = await competingWrite;
    assert.equal(refreshed.listingsUpserted, 1);
    assert.equal(refreshed.priceHistoryWritten, 0);
    const older = await write(1, "2026-12-16T11:59:00Z");
    assert.equal(older.listingsUpserted, 0);
    await secondWriter.query("COMMIT");
  } finally {
    firstWriter.release(true);
    secondWriter.release(true);
  }
  console.log("PASS overlapping root and collection observations write one price change and reject an older response");

  // Two independent listing updates can target the same product rollup.
  await pool.query("UPDATE retailers SET country_code='US' WHERE id=$1", [baxterRetailer.id]);
  const clone = await pool.query(
    `INSERT INTO listings OVERRIDING USER VALUE SELECT (jsonb_populate_record(NULL::listings, to_jsonb(l)
        || jsonb_build_object('offer_key','audit-second-copy','url',l.url || '&copy=2'))).*
     FROM listings l WHERE id=$1 RETURNING id`, [listingA.id],
  );
  const updater = await pool.connect();
  const other = await pool.connect();
  try {
    await updater.query("BEGIN");
    await updater.query("UPDATE listings SET is_active=false WHERE id=$1", [listingA.id]);
    const otherPid = (await other.query("SELECT pg_backend_pid() pid")).rows[0].pid;
    const secondWrite = other.query("UPDATE listings SET is_active=false WHERE id=$1", [clone.rows[0].id]);
    try {
      const deadline = Date.now() + 5000;
      while (!(await pool.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [otherPid])).rows[0].n) {
        assert.ok(Date.now() < deadline, "second writer must overlap the first transaction");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await updater.query("COMMIT");
    } finally {
      await updater.query("ROLLBACK");
      await secondWrite;
    }
    const rollup = await pool.query(
      `SELECT coalesce(m.us_active_offer_count,0) AS actual,
              (SELECT count(*)::int FROM listings l JOIN retailers r ON r.id=l.retailer_id
               JOIN tcg_item_variants v ON v.variant_id=l.variant_id WHERE v.product_id=t.product_id
               AND r.country_code='US' AND r.is_active AND l.is_active AND l.match_status='MATCH'
               AND l.latest_currency='USD' AND l.listing_domain='TCG') AS expected
       FROM listings src JOIN tcg_item_variants t ON t.variant_id=src.variant_id
       LEFT JOIN tcg_item_market_rollups m ON m.product_id=t.product_id WHERE src.id=$1`, [listingA.id],
    );
    assert.equal(rollup.rows[0].actual, rollup.rows[0].expected);
  } finally {
    updater.release(true);
    other.release(true);
  }
  console.log("PASS two overlapping listing transactions preserve the product rollup");

  // Confirmed source placeholders are quarantined at write time; the raw observation is kept.
  await pool.query(
    `INSERT INTO retailer_price_placeholders (retailer_id, currency, price_cents, reason, evidence)
     VALUES ($1::bigint, 'USD', 999999900, 'test placeholder', 'test') ON CONFLICT DO NOTHING`, [baxterRetailer.id],
  );
  const placeholderJobs = await Promise.all([1, 2].map(n => createScrapeJob({
    retailerId: baxterRetailer.id, targetUrl: endpointUrl + "/placeholder", scheduledAt: new Date(1700000100000 + n),
  }, pool)));
  const usRollupFor = async (listingId: string) => (await pool.query(
    `SELECT coalesce(m.us_active_offer_count,0) AS actual,
            (SELECT count(*)::int FROM listings l JOIN retailers r ON r.id=l.retailer_id
             JOIN tcg_item_variants v ON v.variant_id=l.variant_id WHERE v.product_id=t.product_id
             AND r.country_code='US' AND r.is_active AND l.is_active AND l.match_status='MATCH'
             AND l.latest_currency='USD' AND l.listing_domain='TCG') AS expected
     FROM listings src JOIN tcg_item_variants t ON t.variant_id=src.variant_id
     LEFT JOIN tcg_item_market_rollups m ON m.product_id=t.product_id WHERE src.id=$1`, [listingId],
  )).rows[0];
  const placeholderWrite = await persistTcgOfferBatchInTransaction({
    retailerId: baxterRetailer.id, scrapeJobId: placeholderJobs[0]!.id, catalogScope: endpointUrl + "/root",
    scanGeneration: 9, checkedAt: "2026-12-17T12:00:00Z",
    offers: [{ ...latest, extractedAt: "2026-12-17T12:00:00Z", priceCents: 999_999_900 }],
  }, pool);
  assert.equal(placeholderWrite.listingsUpserted, 1);
  const quarantined = (await pool.query(
    `SELECT is_active, latest_price_cents FROM listings WHERE retailer_id=$1 AND offer_key=$2`,
    [baxterRetailer.id, latest.offerKey],
  )).rows[0];
  assert.equal(quarantined.is_active, false, "a confirmed placeholder never becomes a public offer");
  assert.equal(Number(quarantined.latest_price_cents), 999_999_900, "the raw observed value is preserved");
  const quarantinedId = (await pool.query(
    `SELECT id FROM listings WHERE retailer_id=$1 AND offer_key=$2`, [baxterRetailer.id, latest.offerKey],
  )).rows[0].id;
  const rollupQ = await usRollupFor(quarantinedId);
  assert.equal(rollupQ.actual, rollupQ.expected, "rollups exclude the quarantined offer");
  const evidence = await pool.query(
    `SELECT count(*)::int AS n FROM price_history WHERE listing_id=$1 AND price_cents=999999900`, [quarantinedId],
  );
  assert.equal(evidence.rows[0].n, 1, "raw evidence is recorded");
  await persistTcgOfferBatchInTransaction({
    retailerId: baxterRetailer.id, scrapeJobId: placeholderJobs[1]!.id, catalogScope: endpointUrl + "/root",
    scanGeneration: 10, checkedAt: "2026-12-17T13:00:00Z",
    offers: [{ ...latest, extractedAt: "2026-12-17T13:00:00Z", priceCents: 4400 }],
  }, pool);
  const restored = (await pool.query(`SELECT is_active FROM listings WHERE id=$1`, [quarantinedId])).rows[0];
  assert.equal(restored.is_active, true, "a real price re-activates the offer");
  const rollupR = await usRollupFor(quarantinedId);
  assert.equal(rollupR.actual, rollupR.expected);
  console.log("PASS confirmed source placeholders are quarantined at write time with raw evidence preserved");

  // Pre-016 rows: a listing already active at a placeholder is quarantined only by the ledgered,
  // reversible remediation; history is untouched and the run reverts exactly.
  // The 016 guard refuses this activation from every writer...
  await pool.query(`UPDATE listings SET latest_price_cents=999999900 WHERE id=$1`, [quarantinedId]);
  await pool.query(`UPDATE listings SET is_active=TRUE WHERE id=$1`, [quarantinedId]);
  assert.equal((await pool.query(`SELECT is_active FROM listings WHERE id=$1`, [quarantinedId])).rows[0].is_active, false,
    "the database guard keeps a placeholder-priced listing inactive whatever the writer");
  // ...so a pre-016 legacy row can only be simulated with the explicit transaction-local bypass.
  const legacy = await pool.connect();
  try {
    await legacy.query("BEGIN");
    await legacy.query("SET LOCAL pricelens.allow_placeholder_activation = 'on'");
    await legacy.query(`UPDATE listings SET is_active=TRUE WHERE id=$1`, [quarantinedId]);
    await legacy.query("COMMIT");
  } finally {
    legacy.release();
  }
  const placeholderHistoryBefore = await findPriceHistoryByListingId(quarantinedId, pool);
  const plan = await planPlaceholderRemediation(pool);
  assert.deepEqual(plan.map(p => [p.priceCents, p.listings]), [[999_999_900, 1]]);
  await assert.rejects(applyPlaceholderRemediation(pool, 2), /Expected 2 listings but found 1/);
  assert.equal((await pool.query(`SELECT is_active FROM listings WHERE id=$1`, [quarantinedId])).rows[0].is_active, true);
  const run = await applyPlaceholderRemediation(pool, 1);
  assert.equal(run.deactivated, 1);
  assert.equal((await pool.query(`SELECT is_active FROM listings WHERE id=$1`, [quarantinedId])).rows[0].is_active, false);
  assert.equal((await planPlaceholderRemediation(pool)).length, 0, "re-running finds nothing: idempotent");
  const rollupAfterRun = await usRollupFor(quarantinedId);
  assert.equal(rollupAfterRun.actual, rollupAfterRun.expected);
  assert.deepEqual(await findPriceHistoryByListingId(quarantinedId, pool), placeholderHistoryBefore, "price history is never modified");
  const reverted = await rollbackPlaceholderRemediation(pool, run.runId);
  assert.deepEqual(reverted, { restored: 1, leftUnchanged: 0 });
  assert.equal((await pool.query(`SELECT is_active FROM listings WHERE id=$1`, [quarantinedId])).rows[0].is_active, true);
  const rerun = await applyPlaceholderRemediation(pool, 1);
  await pool.query(`UPDATE listings SET latest_price_cents=4400, is_active=TRUE WHERE id=$1`, [quarantinedId]);
  assert.deepEqual(await rollbackPlaceholderRemediation(pool, rerun.runId), { restored: 0, leftUnchanged: 1 },
    "a listing re-observed since the run keeps its newer state");
  console.log("PASS ledgered placeholder remediation is exact, idempotent and reversible without touching history");

  // 5. Conditional ETags must clear when the target scope has 0 listings in DB.
  const allCheckpoints = await loadAllCatalogCheckpoints(pool);
  assert.ok(allCheckpoints.has(baxterRetailer.id));
  await pool.query(`DELETE FROM price_history WHERE retailer_id = $1::bigint`, [baxterRetailer.id]);
  await pool.query(`DELETE FROM listings WHERE retailer_id = $1::bigint`, [baxterRetailer.id]);
  const revalidated = await initOrValidateCatalogCheckpoint(
    { retailerId: baxterRetailer.id, catalogUrl: endpointUrl, pageSize: 2 },
    pool,
  );
  assert.deepEqual(revalidated.pageEtags, {});

  // 6. Collection subfeed page-size changes invalidate partial page cursor safely & interleaved validators remain scoped.
  await pool.query(
    `INSERT INTO catalog_subfeed_checkpoints (retailer_id, endpoint_url, scan_status, next_page, page_size, scan_generation)
     VALUES ($1::bigint, $2, 'CAPPED', 4, 20, 1)
     ON CONFLICT (retailer_id, endpoint_url) DO UPDATE SET scan_status='CAPPED', next_page=4, page_size=20`,
    [baxterRetailer.id, `${endpointUrl}/subfeed-resize`],
  );
  await pool.query(
    `INSERT INTO catalog_checkpoint_pages (retailer_id, catalog_url, page_key, etag)
     VALUES ($1::bigint, $2, 'page=1', '"old-subfeed-etag"'),
            ($1::bigint, $3, 'page=1', '"primary-root-etag"')
     ON CONFLICT (retailer_id, catalog_url, page_key) DO UPDATE SET etag = EXCLUDED.etag`,
    [baxterRetailer.id, `${endpointUrl}/subfeed-resize`, endpointUrl],
  );
  const fetchedUrls: string[] = [];
  const resizeHttp = new PoliteHttpClient({
    minHostDelayMs: 0,
    fetcher: async input => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (u.includes("robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
      fetchedUrls.push(u);
      return Response.json({ products: [] });
    },
  });
  await runShopifyCollectionSubfeedsIngestion(
    baxterEntry,
    resizeHttp,
    new ShopifyAdapter(resizeHttp),
    {
      retailerId: baxterRetailer.id,
      originUrl: `https://${baxterEntry.normalizedDomain}`,
      currency: "USD",
      pool,
      workerId: "test-subfeed-resize",
      pageSize: 50,
      maxPagesPerSubfeed: 1,
      refreshIntervalHours: 24,
    },
  );
  assert.ok(fetchedUrls.some(u => u.includes("/subfeed-resize") && u.includes("page=1")));
  assert.equal(fetchedUrls.some(u => u.includes("/subfeed-resize") && u.includes("page=4")), false);
  const primaryValidatorRow = await pool.query<{ etag: string }>(
    `SELECT etag FROM catalog_checkpoint_pages WHERE retailer_id = $1::bigint AND catalog_url = $2 AND page_key = 'page=1'`,
    [baxterRetailer.id, endpointUrl],
  );
  assert.equal(primaryValidatorRow.rows[0]?.etag, '"primary-root-etag"');

  // 7. Set-collision guard: pre-014 prevents false match (routes to PENDING); post-014 allows separate canonical items.
  await createScrapeJob(
    { retailerId: baxterRetailer.id, targetUrl: `${endpointUrl}/set-collision`, scheduledAt: new Date("2026-12-18T12:00:00Z") },
    pool,
  );
  const collisionClaim = await claimNextScrapeJob({ workerId: "test-collision", retailerId: baxterRetailer.id }, pool);
  assert.ok(collisionClaim);
  const baseMadRatter = {
    retailerSlug: baxterEntry.slug,
    retailerName: baxterEntry.name,
    offerKey: "shopify:mad-ratter-eld:1",
    externalProductId: "9901",
    externalVariantId: "99011",
    sku: null,
    title: "Mad Ratter (130/269) [Throne of Eldraine]",
    collectibleDomain: "TCG" as const,
    category: "SINGLE" as const,
    game: "MTG" as const,
    cardName: "Mad Ratter",
    setName: "Throne of Eldraine",
    setCode: "ELD",
    collectorNumber: "130/269",
    language: "English",
    finish: "Normal",
    isGraded: false,
    condition: "NM" as const,
    gradingCompany: null,
    grade: null,
    certNumber: null,
    series: null,
    edition: null,
    rarity: null,
    artworkVariant: null,
    isPromo: false,
    barcode: null,
    availableQuantity: 2,
    sport: null,
    league: null,
    playerName: null,
    team: null,
    releaseYear: null,
    parallelName: null,
    serialNumbered: null,
    isRookie: false,
    isAutograph: false,
    isMemorabilia: false,
    packCount: null,
    cardsPerPack: null,
    priceCents: 50,
    currency: "USD",
    shippingCents: null,
    inStock: true,
    productUrl: "https://baxtersrealm.com/products/mad-ratter-eld",
    variantUrl: null,
    imageUrl: null,
    extractedAt: "2026-12-18T12:00:00Z",
  };
  const pre014Batch = await persistTcgOfferBatchInTransaction(
    {
      retailerId: baxterRetailer.id,
      scrapeJobId: collisionClaim.id,
      catalogScope: `${endpointUrl}/set-collision`,
      scanGeneration: 1,
      checkedAt: "2026-12-18T12:00:00Z",
      offers: [
        baseMadRatter,
        {
          ...baseMadRatter,
          offerKey: "shopify:mad-ratter-list:1",
          externalProductId: "9902",
          externalVariantId: "99021",
          title: "Mad Ratter [The List]",
          setName: "The List",
          setCode: "ELD",
          productUrl: "https://baxtersrealm.com/products/mad-ratter-list",
        },
      ],
    },
    pool,
  );
  assert.equal(pre014Batch.saved, 1);
  assert.equal(pre014Batch.pending, 1);
  assert.equal(pre014Batch.pendingReasons["ambiguous_set_identity_collision"], 1);

  applySqlFile(psql, baseUrl, schema, "migrations/014_prevent_tcg_set_collisions.sql");

  // 015 only sets listings autovacuum storage parameters; down resets them; up re-applies.
  const listingsOptions = async () => (await pool.query<{ opts: string[] | null }>(
    `SELECT c.reloptions AS opts FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relname = 'listings' AND n.nspname = current_schema()`,
  )).rows[0]?.opts ?? null;
  applySqlFile(psql, baseUrl, schema, "migrations/015_listings_autovacuum.sql");
  assert.ok((await listingsOptions())?.includes("autovacuum_vacuum_scale_factor=0.02"));
  applySqlFile(psql, baseUrl, schema, "migrations/rollback/015_listings_autovacuum.down.sql");
  assert.equal(await listingsOptions(), null);
  applySqlFile(psql, baseUrl, schema, "migrations/015_listings_autovacuum.sql");
  assert.ok((await listingsOptions())?.includes("autovacuum_vacuum_threshold=10000"));
  console.log("PASS migration 015 sets, resets and re-applies listings autovacuum thresholds");

  // 016 is additive: up, down (exact 015 schema), up again; the CardsHQ registry seed is idempotent.
  const columnExists = async (table: string, column: string) => (await pool.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
    [table, column],
  )).rowCount === 1;
  applySqlFile(psql, baseUrl, schema, "migrations/016_refresh_deadlines_page_size_and_price_placeholders.sql");
  assert.ok(await columnExists("catalog_subfeed_checkpoints", "scan_started_at"));
  assert.ok(await columnExists("retailers", "max_response_page_size"));
  applySqlFile(psql, baseUrl, schema, "migrations/rollback/016_refresh_deadlines_page_size_and_price_placeholders.down.sql");
  assert.equal(await columnExists("retailers", "max_response_page_size"), false);
  assert.equal(await columnExists("catalog_subfeed_checkpoints", "scan_started_at"), false);
  assert.equal((await pool.query(`SELECT to_regclass('retailer_price_placeholders') AS t`)).rows[0].t, null);
  applySqlFile(psql, baseUrl, schema, "migrations/016_refresh_deadlines_page_size_and_price_placeholders.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/016_refresh_deadlines_page_size_and_price_placeholders.sql");
  assert.ok(await columnExists("catalog_subfeed_checkpoints", "scan_started_at"));
  console.log("PASS migration 016 applies, rolls back to the 015 schema and re-applies idempotently");

  // 017 is additive: up (already applied), down (exact 016 schema), up twice.
  assert.ok(await columnExists("retailers", "rate_limited_until"));
  const retailerColumnsWith017 = (await pool.query(
    `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'retailers'`,
  )).rows[0].n;
  applySqlFile(psql, baseUrl, schema, "migrations/rollback/017_rate_limit_cooldowns.down.sql");
  assert.equal(await columnExists("retailers", "rate_limited_until"), false);
  assert.equal(await columnExists("retailers", "rate_limit_strikes"), false);
  assert.equal((await pool.query(`SELECT to_regclass('rate_limit_events') AS t`)).rows[0].t, null);
  assert.equal((await pool.query(`SELECT to_regclass('platform_rate_limit_cooldowns') AS t`)).rows[0].t, null);
  applySqlFile(psql, baseUrl, schema, "migrations/017_rate_limit_cooldowns.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/017_rate_limit_cooldowns.sql");
  assert.equal((await pool.query(
    `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'retailers'`,
  )).rows[0].n, retailerColumnsWith017);
  console.log("PASS migration 017 applies, rolls back to the 016 schema and re-applies idempotently");

  // 018 is additive scheduling metadata: down restores the 017 columns exactly, up is idempotent.
  const subfeedColumns = async () => (await pool.query(
    `SELECT string_agg(column_name, ',' ORDER BY column_name) AS c FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'catalog_subfeed_checkpoints'`,
  )).rows[0].c as string;
  const with018 = await subfeedColumns();
  assert.ok(with018.includes("coverage_deferred_until"));
  const subfeedRowsBefore = (await pool.query(`SELECT count(*)::int AS n FROM catalog_subfeed_checkpoints`)).rows[0].n;
  applySqlFile(psql, baseUrl, schema, "migrations/rollback/018_collection_coverage_plan.down.sql");
  assert.equal(await columnExists("catalog_subfeed_checkpoints", "coverage_decision"), false);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM catalog_subfeed_checkpoints`)).rows[0].n, subfeedRowsBefore);
  applySqlFile(psql, baseUrl, schema, "migrations/018_collection_coverage_plan.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/018_collection_coverage_plan.sql");
  assert.equal(await subfeedColumns(), with018);
  assert.equal((await pool.query(
    `SELECT count(*)::int AS n FROM pg_constraint
     WHERE conrelid = 'catalog_subfeed_checkpoints'::regclass AND pg_get_constraintdef(oid) LIKE '%coverage_decision%'`,
  )).rows[0].n, 1, "decisions are limited to the four scheduling values");
  console.log("PASS migration 018 applies, rolls back to the 017 schema and re-applies idempotently");

  // 019 removes index overhead only: rows are untouched; down restores the original indexes.
  const listingIndexes = async () => (await pool.query(
    `SELECT string_agg(indexname || ':' || indexdef, '|' ORDER BY indexname) AS d FROM pg_indexes
     WHERE schemaname = current_schema() AND tablename = 'listings'`,
  )).rows[0].d as string;
  const listingFingerprint = async () => (await pool.query(
    `SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || ':' || offer_key, ',' ORDER BY id), '')) AS h FROM listings`,
  )).rows[0];
  const with019 = await listingIndexes();
  const rowsWith019 = await listingFingerprint();
  assert.ok(!with019.includes("idx_listings_retailer_url:"), "the unused (retailer_id, url) index is gone");
  assert.ok(!with019.includes("idx_listings_reference:"), "the full reference index is replaced");
  assert.match(with019, /idx_listings_reference_not_null:[^|]*WHERE \(reference_listing_id IS NOT NULL\)/);
  assert.equal((await pool.query(
    `SELECT count(*)::int AS n FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname LIKE 'idx_listings_%' AND NOT i.indisvalid`,
  )).rows[0].n, 0, "no INVALID index left by the concurrent build");
  applySqlFile(psql, baseUrl, schema, "migrations/rollback/019_listing_index_reduction.down.sql");
  const after019Down = await listingIndexes();
  assert.ok(after019Down.includes("idx_listings_retailer_url:") && after019Down.includes("idx_listings_reference:"));
  assert.ok(!after019Down.includes("idx_listings_reference_not_null:"));
  applySqlFile(psql, baseUrl, schema, "migrations/019_listing_index_reduction.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/019_listing_index_reduction.sql");
  assert.equal(await listingIndexes(), with019, "019 re-applies idempotently");
  assert.deepEqual(await listingFingerprint(), rowsWith019, "listing ids and offer keys unchanged");
  // The self-referencing foreign key's RESTRICT check looks up "reference_listing_id = $1", which
  // implies NOT NULL, so the partial index serves it (planner forced off sequential scans to prove it).
  const fkPlan = await pool.connect();
  try {
    await fkPlan.query("SET enable_seqscan = off");
    const plan = (await fkPlan.query(`EXPLAIN SELECT 1 FROM listings WHERE reference_listing_id = 42`)).rows
      .map(r => Object.values(r)[0] as string).join("\n");
    assert.match(plan, /idx_listings_reference_not_null/, plan);
    assert.equal((await fkPlan.query(
      `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'listings'::regclass AND contype = 'f'
         AND pg_get_constraintdef(oid) LIKE '%(reference_listing_id) REFERENCES%'`,
    )).rows[0].n, 1, "the self-referencing foreign key is unchanged");
  } finally {
    await fkPlan.query("RESET enable_seqscan");
    fkPlan.release();
  }
  console.log("PASS migration 019 drops only unused index overhead, rolls back and re-applies; rows and FK intact");

  const post014Batch = await persistTcgOfferBatchInTransaction(
    {
      retailerId: baxterRetailer.id,
      scrapeJobId: collisionClaim.id,
      catalogScope: `${endpointUrl}/set-collision`,
      scanGeneration: 1,
      checkedAt: "2026-12-18T12:01:00Z",
      offers: [
        {
          ...baseMadRatter,
          offerKey: "shopify:mad-ratter-list:1",
          externalProductId: "9902",
          externalVariantId: "99021",
          title: "Mad Ratter [The List]",
          setName: "The List",
          setCode: "ELD",
          productUrl: "https://baxtersrealm.com/products/mad-ratter-list",
          extractedAt: "2026-12-18T12:01:00Z",
        },
      ],
    },
    pool,
  );
  assert.equal(post014Batch.saved, 1);
  assert.equal(post014Batch.pending, 0);
  await finalizeScrapeJob(collisionClaim, pool);
  const distinctCanonical = await pool.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM tcg_items WHERE game = 'MTG' AND normalized_name = 'mad ratter'`,
  );
  assert.equal(distinctCanonical.rows[0]?.cnt, 2);
  // Identity guard follows migration 014: a shared specific code identifies the set across name spellings,
  // reprint collections and generic era codes still need compatible names, and duplicates resolve only
  // to the single candidate carrying the offer's own canonical key.
  assert.equal(isCandidateTcgItemCompatible("STA", "Strixhaven: Mystical Archive", "STA", "Strixhaven: School of Mages Mystical Archive"), true);
  assert.equal(isCandidateTcgItemCompatible("ELD", "The List", "ELD", "Throne of Eldraine"), false);
  assert.equal(isCandidateTcgItemCompatible("XY", "Flashfire", "XY", "Furious Fists"), false);
  assert.equal(isCandidateTcgItemCompatible("STX", "Strixhaven", "STA", "Strixhaven: Mystical Archive"), false);
  const dupes = [
    { productId: "1", setCode: null, setName: "Battle for Zendikar" },
    { productId: "2", setCode: "BFZ", setName: "Battle for Zendikar" },
  ];
  assert.deepEqual(selectCompatibleTcgItem("BFZ", "Battle for Zendikar", dupes), { productId: "2", ambiguous: false });
  assert.deepEqual(selectCompatibleTcgItem(null, "Battle for Zendikar", dupes), { productId: "1", ambiguous: false });
  assert.deepEqual(selectCompatibleTcgItem("BFZ", "Battle for Zendikar", [dupes[1]!, { ...dupes[1]!, productId: "3" }]), { ambiguous: true });
  assert.deepEqual(selectCompatibleTcgItem("BFZ", "Battle for Zendikar", []), { ambiguous: false });

  await createScrapeJob(
    { retailerId: baxterRetailer.id, targetUrl: `${endpointUrl}/set-alias`, scheduledAt: new Date("2026-12-18T12:05:00Z") },
    pool,
  );
  const aliasClaim = await claimNextScrapeJob({ workerId: "test-alias", retailerId: baxterRetailer.id }, pool);
  assert.ok(aliasClaim);
  const duressBase = {
    ...baseMadRatter, offerKey: "shopify:duress-sta-a:1", externalProductId: "9911", externalVariantId: "99111",
    title: "Duress [Strixhaven: School of Mages Mystical Archive]", cardName: "Duress", setCode: "STA",
    setName: "Strixhaven: School of Mages Mystical Archive", collectorNumber: "29",
    productUrl: "https://baxtersrealm.com/products/duress-sta-a", extractedAt: "2026-12-18T12:05:00Z",
  };
  const aliasBatch = await persistTcgOfferBatchInTransaction({
    retailerId: baxterRetailer.id, scrapeJobId: aliasClaim.id, catalogScope: `${endpointUrl}/set-alias`, scanGeneration: 1,
    checkedAt: "2026-12-18T12:05:00Z",
    offers: [duressBase, {
      ...duressBase, offerKey: "shopify:duress-sta-b:1", externalProductId: "9912", externalVariantId: "99121",
      title: "Duress [Strixhaven: Mystical Archive]", setName: "Strixhaven: Mystical Archive",
      productUrl: "https://baxtersrealm.com/products/duress-sta-b",
    }],
  }, pool);
  assert.equal(aliasBatch.pending, 0, JSON.stringify(aliasBatch.pendingReasons));
  assert.equal(aliasBatch.saved, 2);
  const duressItems = await pool.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM tcg_items WHERE game = 'MTG' AND normalized_name = 'duress'`,
  );
  assert.equal(duressItems.rows[0]?.cnt, 1, "set-name alias under the same code reuses one canonical item");
  await finalizeScrapeJob(aliasClaim, pool);
  console.log("PASS same-code set-name aliases match one canonical item; duplicates resolve by canonical key");

  // Sub-feeds: merchandise collections are ineligible, and never-synced feeds run largest first.
  for (const handle of ["toys", "plush-1", "puzzles", "fidget-toys", "lego", "scents", "springbok", "word-games"]) {
    assert.equal(isEligibleTcgCollectionFeed(handle, handle), false, handle);
  }
  for (const handle of ["mtg-singles-instock", "pokemon-sealed", "one-piece-single", "yu-gi-oh", "lorcana-singles"]) {
    assert.equal(isEligibleTcgCollectionFeed(handle, handle), true, handle);
  }
  await upsertCatalogSubfeeds(baxterRetailer.id, [5, 4000, null, 600].map((count, i) => ({
    handle: `order-test-${i}`, title: `Order test ${i}`, endpointUrl: `${endpointUrl}/collections/order-test-${i}/products.json`,
    productsCount: count, fitsUnder25kLimit: true,
  })), pool);
  const ordered = (await loadCatalogSubfeeds(baxterRetailer.id, pool))
    .filter(sf => sf.collectionHandle?.startsWith("order-test-"))
    .map(sf => sf.collectionHandle);
  assert.deepEqual(ordered, ["order-test-1", "order-test-3", "order-test-0", "order-test-2"]);
  console.log("PASS sub-feed eligibility excludes merchandise and never-synced feeds run largest first");

  // The 014 down migration refuses (atomically) while distinct List/original items would collide.
  assert.throws(() => applySqlFile(psql, baseUrl, schema, "migrations/rollback/014_prevent_tcg_set_collisions.down.sql"));
  const indexDef = await pool.query<{ def: string }>(
    `SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index WHERE indexrelid = to_regclass('uq_tcg_items_single_identity')`,
  );
  assert.match(indexDef.rows[0]?.def ?? "", /tcg_canonical_set_identity/);
  const pending = await pool.query(
    `UPDATE listings SET variant_id=NULL, match_status='PENDING' WHERE offer_key=$1 RETURNING id::text`,
    [baseMadRatter.offerKey],
  );
  const correctedId = pending.rows[0].id;
  const ledger = path.join(tempDir, "corrected-singles.jsonl");
  writeFileSync(ledger, JSON.stringify({ id: correctedId, action: "SEALED_SINGLE" }) + "\n");
  const historyBefore = await findPriceHistoryByListingId(correctedId, pool);
  const journal = path.join(tempDir, "recovery-journal.jsonl");
  const runRecovery = (...extra: string[]) => spawnSync(process.execPath, [
    "--import", "tsx", "src/scripts/recoverPendingOffers.ts", "--only-recoverable", "--ledger", ledger, ...extra,
  ], { cwd: backendRoot, env: { ...process.env, DATABASE_URL: testUrl.href }, encoding: "utf8" });
  const listingState = async () =>
    (await pool.query("SELECT match_status, variant_id::text AS variant_id FROM listings WHERE id=$1", [correctedId])).rows[0];
  // --execute without a journal is refused.
  assert.notEqual(runRecovery("--execute").status, 0);
  for (const [mode, expected] of [[[], "PENDING"], [["--simulate"], "PENDING"], [["--execute", "--backup", journal], "MATCH"]] as const) {
    const result = runRecovery(...mode);
    assert.equal(result.status, 0, result.stderr);
    if (mode[0] === "--simulate") assert.match(result.stdout, /simulatedMatches: 1/);
    assert.equal((await listingState()).match_status, expected);
  }
  const journalLines = readFileSync(journal, "utf8").trim().split("\n");
  assert.equal(journalLines.length, 2);
  assert.equal(JSON.parse(journalLines[1]!).action, "MATCH");
  // An existing journal is never overwritten.
  assert.notEqual(runRecovery("--execute", "--backup", journal).status, 0);
  const matchedState = await listingState();
  // --include-matched is ledger-only and re-match-only; on an already-correct MATCH row it changes nothing.
  assert.notEqual(spawnSync(process.execPath, ["--import", "tsx", "src/scripts/recoverPendingOffers.ts", "--include-matched", "--ledger", ledger],
    { cwd: backendRoot, env: { ...process.env, DATABASE_URL: testUrl.href }, encoding: "utf8" }).status, 0);
  const idempotent = runRecovery("--include-matched", "--simulate");
  assert.equal(idempotent.status, 0, idempotent.stderr);
  assert.match(idempotent.stdout, /variantChanged: 0/);
  assert.match(idempotent.stdout, /simulatedMatches: 1/);
  assert.deepEqual(await listingState(), matchedState);
  const previewRollback = runRecovery("--rollback", journal);
  assert.match(previewRollback.stdout, /restored: 1/);
  assert.deepEqual(await listingState(), matchedState);
  const rollback = runRecovery("--rollback", journal, "--execute");
  assert.equal(rollback.status, 0, rollback.stderr);
  assert.match(rollback.stdout, /restored: 1, conflicts: 0/);
  assert.deepEqual(await listingState(), { match_status: "PENDING", variant_id: null });
  // A second rollback sees the row no longer in the journaled "after" state and leaves it alone.
  assert.match(runRecovery("--rollback", journal, "--execute").stdout, /restored: 0, conflicts: 1/);
  assert.deepEqual(await findPriceHistoryByListingId(correctedId, pool), historyBefore);
  console.log("PASS scoped corrected single preview, simulation, journaled re-match and guarded rollback preserve price history");
  console.log("PASS checkpoint resume, mutable-page reconciliation, pageSize invalidation, 304/unchanged dedup, safe delisting, and set-collision prevention");
  // Invariant over every scenario above (including concurrent and conflicting canonical inserts): a
  // TCG product always has its tcg_items row. Production has 68 such orphans from before 1d08e1c.
  const orphanProducts = (await pool.query(
    `SELECT count(*)::int AS n FROM products p
     WHERE p.product_type = 'TCG' AND NOT EXISTS (SELECT 1 FROM tcg_items t WHERE t.product_id = p.id)`,
  )).rows[0].n;
  assert.equal(orphanProducts, 0, "no orphan canonical products after all persistence scenarios");
  console.log("PASS no orphan TCG products remain after conflicting canonical inserts");
} finally {
  rmSync(tempDir, { recursive: true, force: true });
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
}

console.log("TCG database persistence tests passed.");
