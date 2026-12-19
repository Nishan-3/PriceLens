import "dotenv/config";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { importRetailerDirectoryToDb, loadRetailerDirectory } from "../ingestion/retailerDirectory.js";
import { normalizeShopifyProduct, type ShopifyProductInput } from "../normalizers/tcgNormalizer.js";
import { findListingsByRetailerId } from "../repositories/listingRepository.js";
import { findPriceHistoryByListingId } from "../repositories/priceHistoryRepository.js";
import { claimNextScrapeJob, createScrapeJob } from "../repositories/scrapeJobRepository.js";
import { compareTcgOffers } from "../services/tcgComparison.js";
import { finalizeScrapeJob, persistTcgOfferInTransaction } from "../services/tcgPersistenceService.js";
import type { TcgOffer } from "../types/tcgListing.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, "../..");
const retailerSourcePath = path.join(backendRoot, "docs", "retailer_source.md");

function findPsql(): string {
  for (const candidate of [
    "/Applications/Postgres.app/Contents/Versions/18/bin/psql",
    "psql",
  ]) {
    if (spawnSync(candidate, ["--version"], { encoding: "utf8" }).status === 0) return candidate;
  }
  throw new Error("psql binary not found");
}

function applySqlFile(psql: string, base: URL, schema: string, relPath: string): void {
  const dbName = decodeURIComponent(base.pathname.slice(1));
  const res = spawnSync(psql, ["-X", "-v", "ON_ERROR_STOP=1", "-f", path.join(backendRoot, relPath)], {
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
  if (res.status !== 0) throw new Error(`Failed executing ${relPath}: ${res.stderr}`);
}

const zuluFixture: ShopifyProductInput = {
  id: 8912345001,
  title: "Nick Wilde - Persistent Investigator (Enchanted) (239/204) [Whispers in the Well]",
  handle: "nick-wilde-persistent-investigator-enchanted-239-204-whispers-in-the-well",
  vendor: "Disney",
  product_type: "Lorcana Single",
  variants: [
    {
      id: 46008616878245,
      title: "Near Mint Holofoil",
      option1: "Near Mint Holofoil",
      price: "139.00",
      sku: "10-239/204-ENC-EN-HF-1",
      available: true,
    },
    {
      id: 46008616911013,
      title: "Lightly Played Holofoil",
      option1: "Lightly Played Holofoil",
      price: "118.15",
      sku: "10-239/204-ENC-EN-HF-2",
      available: true,
    },
  ],
  body_html: `<table class="singles-description-table"><tbody>
    <tr><td>Set Name:</td><td>Whispers in the Well</td></tr>
    <tr><td>Rarity:</td><td>Enchanted</td></tr>
  </tbody></table><div class="catalogMetaData" data-cardtype="lor"></div>`,
};

const tabletopFixture: ShopifyProductInput = {
  id: 8822110002,
  title: "Nick Wilde - Persistent Investigator (Enchanted) (239/204) [Whispers in the Well]",
  handle: "nick-wilde-persistent-investigator-enchanted-239-204-whispers-in-the-well",
  vendor: "Disney",
  product_type: "Lorcana Single",
  variants: [
    {
      id: 44654909259967,
      title: "Near Mint Holofoil",
      option1: "Near Mint Holofoil",
      price: "150.00",
      sku: "10-239/204-ENC-EN-HF-1",
      available: true,
    },
  ],
  body_html: `<table class="singles-description-table"><tbody>
    <tr><td>Set Name:</td><td>Whispers in the Well</td></tr>
    <tr><td>Rarity:</td><td>Enchanted</td></tr>
  </tbody></table><div class="catalogMetaData" data-cardtype="lor"></div>`,
};

const t1 = "2026-01-01T10:00:00Z";
const t2 = "2026-01-01T11:00:00Z";

const zuluOffers = normalizeShopifyProduct(zuluFixture, {
  retailerSlug: "zulus-board-games",
  retailerName: "Zulu's Board Games",
  baseUrl: "https://zulusgames.com/",
  currency: "USD",
  extractedAt: t1,
});
const tabletopOffers = normalizeShopifyProduct(tabletopFixture, {
  retailerSlug: "tabletop-gaming-center",
  retailerName: "Tabletop Gaming Center",
  baseUrl: "https://www.tabletopgamingcenter.com/",
  currency: "USD",
  extractedAt: t1,
});

const zuluNm = zuluOffers[0]!;
const zuluLp = zuluOffers[1]!;
const tabletopNm = tabletopOffers[0]!;

// 1. Offline comparison assertions on the verified pair + negative controls.
assert.equal(zuluNm.priceCents, 13900);
assert.equal(tabletopNm.priceCents, 15000);
assert.equal(zuluNm.shippingCents, null);
assert.equal(tabletopNm.shippingCents, null);
assert.equal(
  zuluNm.variantUrl,
  "https://zulusgames.com/products/nick-wilde-persistent-investigator-enchanted-239-204-whispers-in-the-well?variant=46008616878245",
);
assert.equal(
  tabletopNm.variantUrl,
  "https://www.tabletopgamingcenter.com/products/nick-wilde-persistent-investigator-enchanted-239-204-whispers-in-the-well?variant=44654909259967",
);

const normalFinishVariant: TcgOffer = { ...tabletopNm, finish: "Normal", offerKey: "shopify:88:1" };
const japaneseVariant: TcgOffer = { ...tabletopNm, language: "Japanese", offerKey: "shopify:88:2" };
const differentPrinting: TcgOffer = { ...tabletopNm, setName: "The First Chapter", setCode: "TFC", offerKey: "shopify:88:3" };
const outOfStockMatch: TcgOffer = { ...tabletopNm, inStock: false, offerKey: "shopify:88:4", shippingCents: 0 };
const unknownStockMatch: TcgOffer = { ...tabletopNm, inStock: null, offerKey: "shopify:88:5", shippingCents: 0 };
const unknownCurrencyMatch: TcgOffer = { ...tabletopNm, currency: "UNKNOWN", offerKey: "shopify:88:6", shippingCents: 0 };
const accessoryOffer: TcgOffer = { ...tabletopNm, category: "ACCESSORY", condition: null, offerKey: "shopify:88:7" };

const cmpNoShipping = compareTcgOffers(zuluNm, [
  zuluNm,
  zuluLp,
  tabletopNm,
  normalFinishVariant,
  japaneseVariant,
  differentPrinting,
  outOfStockMatch,
  unknownStockMatch,
  unknownCurrencyMatch,
  accessoryOffer,
]);
assert.deepEqual(
  cmpNoShipping.matchedOffers.map(o => o.offerKey),
  [
    zuluNm.offerKey,
    tabletopNm.offerKey,
    outOfStockMatch.offerKey,
    unknownStockMatch.offerKey,
    unknownCurrencyMatch.offerKey,
  ],
);
assert.equal(cmpNoShipping.rankedOffers.length, 0);
assert.equal(cmpNoShipping.excludedOffers.length, 5);
assert.deepEqual(cmpNoShipping.excludedOffers[0]?.reasons, ["UNKNOWN_SHIPPING"]);
assert.deepEqual(cmpNoShipping.excludedOffers[1]?.reasons, ["UNKNOWN_SHIPPING"]);
assert.deepEqual(cmpNoShipping.excludedOffers[2]?.reasons, ["OUT_OF_STOCK"]);
assert.deepEqual(cmpNoShipping.excludedOffers[3]?.reasons, ["UNKNOWN_AVAILABILITY"]);
assert.deepEqual(cmpNoShipping.excludedOffers[4]?.reasons, ["UNKNOWN_CURRENCY"]);
assert.equal(cmpNoShipping.rejectedOffers.length, 5); // LP, Normal, Japanese, diff printing, accessory

// When shipping is confirmed on both in-stock NM offers, they rank strictly in integer cents.
const cmpWithShipping = compareTcgOffers(
  { ...zuluNm, shippingCents: 0 },
  [
    { ...tabletopNm, shippingCents: 0 },
    { ...zuluNm, shippingCents: 0 },
    outOfStockMatch,
    unknownStockMatch,
    unknownCurrencyMatch,
  ],
);
assert.deepEqual(
  cmpWithShipping.rankedOffers.map(o => [o.retailerSlug, o.totalCents, o.variantUrl]),
  [
    ["zulus-board-games", 13900, zuluNm.variantUrl],
    ["tabletop-gaming-center", 15000, tabletopNm.variantUrl],
  ],
);
assert.equal(cmpWithShipping.lowestTotalCents, 13900);
console.log("PASS offline comparison assertions on verified pair and negative controls");

// 2. Disposable schema persistence integration: same canonical printing/variant, page separation, idempotent re-ingestion.
const baseUrl = new URL(process.env.DATABASE_URL!);
const schema = `pricelens_cmp_int_${randomUUID().replaceAll("-", "")}`;
const testUrl = new URL(baseUrl);
testUrl.searchParams.set("options", `-c search_path=${schema}`);
const pool = new pg.Pool({ connectionString: testUrl.href });
await pool.query(`CREATE SCHEMA ${schema}`);

try {
  const psql = findPsql();
  applySqlFile(psql, baseUrl, schema, "migrations/001_initial_schema.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/002_pokemon_cards.sql");
  applySqlFile(psql, baseUrl, schema, "migrations/003_multi_tcg_catalog.sql");

  const expectedUnique = loadRetailerDirectory([retailerSourcePath]).deduplicatedCount;
  const imported = await importRetailerDirectoryToDb([retailerSourcePath], pool);
  assert.equal(imported.persistedCount, expectedUnique);
  const zulu = imported.retailers.find(r => r.slug === "zulus-board-games")!;
  const tabletop = imported.retailers.find(r => r.slug === "tabletop-gaming-center")!;

  await createScrapeJob({ retailerId: zulu.id, targetUrl: zuluNm.productUrl, scheduledAt: new Date(t1) }, pool);
  const zClaim1 = await claimNextScrapeJob({ workerId: "int-worker" }, pool);
  assert.ok(zClaim1);
  const zResNm1 = await persistTcgOfferInTransaction(zClaim1, zuluNm, pool);
  const zResLp1 = await persistTcgOfferInTransaction(zClaim1, zuluLp, pool);
  await finalizeScrapeJob(zClaim1, pool);

  await createScrapeJob({ retailerId: tabletop.id, targetUrl: tabletopNm.productUrl, scheduledAt: new Date(t1) }, pool);
  const tClaim1 = await claimNextScrapeJob({ workerId: "int-worker" }, pool);
  assert.ok(tClaim1);
  const tResNm1 = await persistTcgOfferInTransaction(tClaim1, tabletopNm, pool);
  await finalizeScrapeJob(tClaim1, pool);

  assert.equal(zResNm1.status, "SAVED");
  assert.equal(zResLp1.status, "SAVED");
  assert.equal(tResNm1.status, "SAVED");

  // Both retailers resolve to the exact same canonical printing and variant.
  assert.equal(zResNm1.productId, tResNm1.productId);
  assert.equal(zResNm1.variantId, tResNm1.variantId);
  // Two variants on Zulu's product page remain separate rows in listings.
  assert.notEqual(zResNm1.listingId, zResLp1.listingId);

  // Re-ingest Zulu's NM at an updated price ($135.00) and verify no duplicate listing is created.
  const zuluUpdated = { ...zuluNm, priceCents: 13500, extractedAt: t2 };
  await createScrapeJob({ retailerId: zulu.id, targetUrl: zuluNm.productUrl, scheduledAt: new Date(t2) }, pool);
  const zClaim2 = await claimNextScrapeJob({ workerId: "int-worker" }, pool);
  assert.ok(zClaim2);
  const zResNm2 = await persistTcgOfferInTransaction(zClaim2, zuluUpdated, pool);
  await finalizeScrapeJob(zClaim2, pool);
  assert.equal(zResNm2.status, "SAVED");
  assert.equal(zResNm2.listingId, zResNm1.listingId);

  const zuluListings = await findListingsByRetailerId(zulu.id, pool);
  assert.equal(zuluListings.length, 2);
  const nmHistory = await findPriceHistoryByListingId(zResNm1.listingId, pool);
  assert.equal(nmHistory.length, 2);
  assert.equal(nmHistory[0]?.priceCents, 13500);
  assert.equal(nmHistory[1]?.priceCents, 13900);
  assert.equal(nmHistory[0]?.shippingCents, null);

  console.log("PASS disposable DB resolution, variant separation, and idempotent re-ingestion");
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
}

console.log("All TCG comparison integration tests passed.");
