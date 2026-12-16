import "dotenv/config";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { importRetailerDirectoryToDb, loadRetailerDirectory } from "../ingestion/retailerDirectory.js";
import { normalizeShopifyProduct, type ShopifyProductInput } from "../normalizers/tcgNormalizer.js";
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

// Offline fixtures captured from the verified live pair:
// Nick Wilde - Persistent Investigator (Enchanted) (239/204) [Whispers in the Well]
const zuluProduct: ShopifyProductInput = {
  id: 8912345001,
  title: "Nick Wilde - Persistent Investigator (Enchanted) (239/204) [Whispers in the Well]",
  handle: "nick-wilde-persistent-investigator-enchanted-239-204-whispers-in-the-well",
  vendor: "Disney",
  product_type: "Lorcana Single",
  tags: ["BinderPOS", "In-Stock", "Single", "TCGPlayer"],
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

const tabletopProduct: ShopifyProductInput = {
  id: 8822110002,
  title: "Nick Wilde - Persistent Investigator (Enchanted) (239/204) [Whispers in the Well]",
  handle: "nick-wilde-persistent-investigator-enchanted-239-204-whispers-in-the-well",
  vendor: "Disney",
  product_type: "Lorcana Single",
  tags: [],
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

const baseUrl = new URL(process.env.DATABASE_URL!);
const dbName = `pricelens_demo_tcg_${Date.now()}`;
const adminUrl = new URL(baseUrl);
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.href });
await admin.connect();
await admin.query(`CREATE DATABASE ${dbName}`);

const demoUrl = new URL(baseUrl);
demoUrl.pathname = `/${dbName}`;
const pool = new pg.Pool({ connectionString: demoUrl.href });

try {
  const psql = findPsql();
  applySqlFile(psql, baseUrl, dbName, "migrations/001_initial_schema.sql");
  applySqlFile(psql, baseUrl, dbName, "migrations/002_pokemon_cards.sql");
  applySqlFile(psql, baseUrl, dbName, "migrations/003_multi_tcg_catalog.sql");

  const expectedUnique = loadRetailerDirectory([retailerSourcePath]).deduplicatedCount;
  const imported = await importRetailerDirectoryToDb([retailerSourcePath], pool);
  assert.equal(imported.persistedCount, expectedUnique);

  const zulu = imported.retailers.find(r => r.slug === "zulus-board-games")!;
  const tabletop = imported.retailers.find(r => r.slug === "tabletop-gaming-center")!;
  const extractedAt = "2026-01-01T10:00:00Z";

  const zuluOffers = normalizeShopifyProduct(zuluProduct, {
    retailerSlug: zulu.slug,
    retailerName: zulu.name,
    baseUrl: zulu.baseUrl!,
    currency: "USD",
    extractedAt,
  });
  const tabletopOffers = normalizeShopifyProduct(tabletopProduct, {
    retailerSlug: tabletop.slug,
    retailerName: tabletop.name,
    baseUrl: tabletop.baseUrl!,
    currency: "USD",
    extractedAt,
  });

  for (const [retailer, offers] of [
    [zulu, zuluOffers],
    [tabletop, tabletopOffers],
  ] as const) {
    await createScrapeJob(
      { retailerId: retailer.id, targetUrl: offers[0]!.productUrl, scheduledAt: new Date(extractedAt) },
      pool,
    );
    const claim = await claimNextScrapeJob({ workerId: "demo-tcg-worker" }, pool);
    assert.ok(claim);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const offer of offers) {
        const res = await persistTcgOfferInTransaction(claim, offer, client);
        assert.equal(res.status, "SAVED");
      }
      await finalizeScrapeJob(claim, client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  // Query persisted offers back from PostgreSQL (simulating card search before /api/cards exists).
  const { rows } = await pool.query<{
    retailerSlug: string;
    retailerName: string;
    offerKey: string;
    externalVariantId: string | null;
    title: string;
    game: TcgOffer["game"];
    category: TcgOffer["category"];
    cardName: string | null;
    setCode: string | null;
    setName: string | null;
    collectorNumber: string | null;
    language: string | null;
    finish: string | null;
    isGraded: boolean;
    condition: TcgOffer["condition"];
    gradingCompany: TcgOffer["gradingCompany"];
    grade: string | null;
    priceCents: string;
    shippingCents: string | null;
    currency: string;
    inStock: boolean | null;
    url: string;
    imageUrl: string | null;
    observedAt: Date;
  }>(`
    SELECT
      r.slug AS "retailerSlug",
      r.name AS "retailerName",
      l.offer_key AS "offerKey",
      l.external_offer_id AS "externalVariantId",
      l.title,
      l.game,
      l.product_category AS category,
      l.card_name AS "cardName",
      l.set_code AS "setCode",
      l.set_name AS "setName",
      l.collector_number AS "collectorNumber",
      l.language,
      l.finish,
      l.is_graded AS "isGraded",
      l.card_condition AS condition,
      l.grading_company AS "gradingCompany",
      l.grade,
      ph.price_cents AS "priceCents",
      ph.shipping_cents AS "shippingCents",
      ph.currency,
      ph.in_stock AS "inStock",
      l.url,
      l.image_url AS "imageUrl",
      ph.observed_at AS "observedAt"
    FROM listings l
    JOIN retailers r ON r.id = l.retailer_id
    CROSS JOIN LATERAL (
      SELECT * FROM price_history p
      WHERE p.listing_id = l.id
      ORDER BY p.observed_at DESC, p.id DESC
      LIMIT 1
    ) ph
    WHERE l.is_active AND l.match_status = 'MATCH'
      AND l.game = 'LORCANA' AND l.collector_number = '239/204'
    ORDER BY ph.price_cents ASC
  `);

  const persistedOffers: TcgOffer[] = rows.map(row => ({
    retailerSlug: row.retailerSlug,
    retailerName: row.retailerName,
    offerKey: row.offerKey,
    externalProductId: null,
    externalVariantId: row.externalVariantId,
    sku: null,
    title: row.title,
    category: row.category,
    game: row.game,
    cardName: row.cardName,
    setName: row.setName,
    setCode: row.setCode,
    collectorNumber: row.collectorNumber,
    language: row.language,
    finish: row.finish,
    isGraded: row.isGraded,
    condition: row.condition,
    gradingCompany: row.gradingCompany,
    grade: row.grade,
    priceCents: Number(row.priceCents),
    currency: row.currency,
    shippingCents: row.shippingCents === null ? null : Number(row.shippingCents),
    inStock: row.inStock,
    productUrl: row.url.split("?")[0]!,
    variantUrl: row.url,
    imageUrl: row.imageUrl,
    extractedAt: row.observedAt.toISOString(),
  }));

  const reference = persistedOffers.find(o => o.condition === "NM")!;
  const comparison = compareTcgOffers(reference, persistedOffers);

  console.log("=== PRICELENS CLI TCG COMPARISON DEMO (Disposable PostgreSQL 001-003) ===");
  console.log("Note: Public HTTP /api/cards route remains pending; querying persisted DB records directly.");
  console.log(`Card: ${reference.cardName} | Set: ${reference.setName} (${reference.collectorNumber}) | ${reference.language} | ${reference.finish} | ${reference.condition}`);
  console.table(
    comparison.matchedOffers.map(o => ({
      Store: o.retailerName,
      Condition: o.condition,
      Price: `$${(o.priceCents / 100).toFixed(2)} ${o.currency}`,
      Shipping: o.shippingCents === null ? "Unknown" : `$${(o.shippingCents / 100).toFixed(2)}`,
      InStock: o.inStock,
      DirectLink: o.variantUrl,
    })),
  );
  console.log(
    `Matched NM offers: ${comparison.matchedOffers.length} | Rejected (e.g. LP variant kept separate): ${comparison.rejectedOffers.length} | Ranked with known shipping: ${comparison.rankedOffers.length}`,
  );
  console.log(
    "Note: Shipping is unknown for both Shopify feeds, so item prices are shown without claiming a lowest delivered total.",
  );
} finally {
  await pool.end();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.end();
}
