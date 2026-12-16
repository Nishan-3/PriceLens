import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { extractJsonLd } from "../extractors/jsonLdExtractor.js";
import { findProducts } from "../extractors/productFinder.js";
import { normalizeProduct } from "../normalizers/productNormalizer.js";
import type { ProductListing } from "../types/productListing.js";
import { pool, runRepositoryTests, schema } from "./repositoryTest.js";

// Import repositories only after repositoryTest sets the private search path.
const { claimNextScrapeJob, createScrapeJob } = await import("../repositories/scrapeJobRepository.js");
const {
  comparePersistedVariant, persistClaimedOffer, resolveCatalog, resolveRetailer,
} = await import("../services/productPersistenceService.js");

export async function setupComparison() {
  await pool.query(`
    CREATE TABLE ${schema}.product_variants (
      LIKE public.product_variants INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id), FOREIGN KEY (product_id) REFERENCES ${schema}.products(id) ON DELETE RESTRICT,
      CONSTRAINT uq_product_variants_identity UNIQUE (product_id, normalized_color)
    );
    CREATE TABLE ${schema}.retailers (
      LIKE public.retailers INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id), CONSTRAINT uq_retailers_slug UNIQUE (slug)
    );
    CREATE TABLE ${schema}.listings (
      LIKE public.listings INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id), UNIQUE (id, retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT,
      FOREIGN KEY (variant_id) REFERENCES ${schema}.product_variants(id) ON DELETE RESTRICT,
      FOREIGN KEY (reference_listing_id) REFERENCES ${schema}.listings(id) ON DELETE RESTRICT,
      CONSTRAINT uq_listings_retailer_offer UNIQUE (retailer_id, offer_key)
    );
    CREATE TABLE ${schema}.scrape_jobs (
      LIKE public.scrape_jobs INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id), UNIQUE (id, retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT,
      CONSTRAINT uq_scrape_jobs_schedule UNIQUE (retailer_id, target_url, scheduled_at)
    );
    CREATE TABLE ${schema}.price_history (
      LIKE public.price_history INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      FOREIGN KEY (listing_id, retailer_id) REFERENCES ${schema}.listings(id, retailer_id) ON DELETE RESTRICT,
      FOREIGN KEY (scrape_job_id, retailer_id) REFERENCES ${schema}.scrape_jobs(id, retailer_id) ON DELETE RESTRICT,
      CONSTRAINT uq_price_history_listing_job UNIQUE (listing_id, scrape_job_id)
    )`);
  for (const table of ["products", "product_variants", "retailers", "listings", "scrape_jobs", "price_history"]) {
    const result = await pool.query("SELECT to_regclass($1) = to_regclass($2) AS isolated",
      [table, schema + "." + table]);
    assert.equal(result.rows[0]?.isolated, true);
  }
}

export function loadFixtures(extractedAt: string): ProductListing[] {
  return ["", "-aspen", "-baytone", "-cedar", "-driftwave"].map(suffix => {
    const file = new URL(`../../fixtures/sony-wh1000xm5${suffix}.html`, import.meta.url);
    const products = findProducts(extractJsonLd(readFileSync(file, "utf8")));
    assert.equal(products.length, 1);
    const [product] = products;
    assert.ok(product);
    const offers = normalizeProduct(product, extractedAt);
    assert.equal(offers.length, 1);
    const [offer] = offers;
    assert.ok(offer);
    return offer;
  });
}

export async function claimFixture(offer: ProductListing, scheduledAt: Date) {
  const retailer = await resolveRetailer(offer.retailer);
  const scheduled = await createScrapeJob({ retailerId: retailer.id, targetUrl: offer.url, scheduledAt });
  const claim = await claimNextScrapeJob({ workerId: "fixture-ingestion", leaseSeconds: 300 });
  assert.equal(claim?.id, scheduled.id);
  return claim;
}

export async function ingestFixtures(offers: readonly ProductListing[], scheduledAt: Date) {
  const [reference] = offers;
  assert.ok(reference);
  const catalog = await resolveCatalog(reference);
  let referenceId: string | null = null;
  const ingested = [];
  for (const offer of offers) {
    const claim = await claimFixture(offer, scheduledAt);
    const observation = await persistClaimedOffer(claim, offer, catalog, referenceId);
    referenceId ??= observation.listingId;
    ingested.push({ claim, observation });
  }
  assert.ok(referenceId);
  return { catalog, referenceId, ingested };
}

export async function recordCounts() {
  const { rows } = await pool.query<Record<string, string>>(`SELECT
    (SELECT count(*) FROM products) AS "Products",
    (SELECT count(*) FROM product_variants) AS "Product variants",
    (SELECT count(*) FROM retailers) AS "Retailers",
    (SELECT count(*) FROM listings) AS "Listings",
    (SELECT count(*) FROM scrape_jobs WHERE status = 'SUCCEEDED') AS "Completed scrape jobs",
    (SELECT count(*) FROM price_history) AS "Price observations"`);
  assert.ok(rows[0]);
  return rows[0];
}

async function demo() {
  await setupComparison();
  const now = new Date();
  const { catalog, referenceId } = await ingestFixtures(loadFixtures(now.toISOString()), now);
  const result = await comparePersistedVariant(catalog.variant.id, referenceId);
  for (const [name, count] of Object.entries(await recordCounts())) console.log(`${name}: ${count}`);
  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  console.log("Ranked");
  result.rankedListings.forEach(({ retailer, totalCents }, index) => {
    console.log(`${index + 1}. ${retailer} — ${usd.format(totalCents / 100)}`);
  });
  console.log("Excluded");
  for (const { listing, reasons } of result.excludedListings) {
    console.log(`${listing.retailer} — ${reasons.join(", ")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runRepositoryTests(demo);
}
