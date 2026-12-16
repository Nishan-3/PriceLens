import assert from "node:assert/strict";
import { pool, runRepositoryTests, schema } from "./repositoryTest.js";
import { claimFixture, ingestFixtures, loadFixtures, recordCounts, setupComparison } from "./demoDatabaseComparison.js";

const { comparePersistedVariant, persistClaimedOffer } = await import("../services/productPersistenceService.js");
const { findListingById, findListingByOfferKey } = await import("../repositories/listingRepository.js");
const { findPriceHistoryByListingId, findPriceObservationsByJobId } = await import("../repositories/priceHistoryRepository.js");
const { findScrapeJobById, ScrapeJobStateError } = await import("../repositories/scrapeJobRepository.js");
const { createRetailer, findRetailerById } = await import("../repositories/retailerRepository.js");

const day = (n: number) => new Date(Date.UTC(2020, 0, n));
const initialCounts = {
  Products: "1", "Product variants": "1", Retailers: "5", Listings: "5",
  "Completed scrape jobs": "5", "Price observations": "5",
};

async function testPersistence() {
  await setupComparison();
  const offers = loadFixtures(day(1).toISOString());
  const { catalog, referenceId, ingested } = await ingestFixtures(offers, day(1));
  const compare = () => comparePersistedVariant(catalog.variant.id, referenceId);
  assert.deepEqual(await recordCounts(), initialCounts);
  const first = ingested[0];
  const reference = offers[0];
  assert.ok(first && reference);
  const replay = await persistClaimedOffer(first.claim, {
    ...reference, priceCents: 1, extractedAt: day(10).toISOString(),
  }, catalog, referenceId);
  assert.deepEqual(replay, first.observation);
  assert.deepEqual(await recordCounts(), initialCounts);
  console.log("PASS initial counts and immutable completed-job retry");

  for (const offer of offers) {
    offer.priceCents = 1;
    offer.shippingCents = 0;
    offer.inStock = true;
    offer.color = "Silver";
  }
  const result = await compare();
  assert.equal(result.matchedListings.length, 5);
  assert.deepEqual(result.rankedListings.map(row => [row.retailer, row.totalCents]), [
    ["Driftwave Sound", 29500], ["Baytone Audio", 30500], ["Aspen Dial", 31400],
  ]);
  assert.deepEqual(result.excludedListings.map(row => [row.listing.retailer, row.reasons]), [
    ["Alderwave Audio", ["UNKNOWN_SHIPPING"]], ["Cedar Loop", ["OUT_OF_STOCK"]],
  ]);
  assert.equal(result.lowestTotalCents, 29500);
  console.log("PASS database-only ranking and exclusions after mutating source offers");

  const next = loadFixtures(day(2).toISOString());
  const repeated = await ingestFixtures(next, day(2));
  assert.equal(repeated.catalog.product.id, catalog.product.id);
  assert.equal(repeated.catalog.variant.id, catalog.variant.id);
  assert.deepEqual(repeated.ingested.map(item => item.observation.listingId),
    ingested.map(item => item.observation.listingId));
  assert.deepEqual(await recordCounts(), {
    ...initialCounts, "Completed scrape jobs": "10", "Price observations": "10",
  });
  const history = await findPriceHistoryByListingId(referenceId);
  assert.equal(history.length, 2);
  assert.deepEqual(history[1], first.observation);
  console.log("PASS repeated ingestion reuses identities and preserves prior observations");

  const control = await createRetailer({ name: "Unrelated", slug: "unrelated" });
  const aspen = next.find(row => row.retailer === "Aspen Dial");
  assert.ok(aspen);
  const changed = { ...aspen, priceCents: 22000, shippingCents: 0, extractedAt: day(5).toISOString() };
  const claim = await claimFixture(changed, day(3));
  const price = await persistClaimedOffer(claim, changed, catalog, referenceId);
  const current = await findListingById(price.listingId);
  assert.ok(current);
  const stale = { ...aspen, color: "Silver", title: "Outdated", priceCents: 1, extractedAt: day(4).toISOString() };
  await persistClaimedOffer(await claimFixture(stale, day(4)), stale, catalog, referenceId);
  assert.deepEqual(await findListingById(price.listingId), current);
  const updated = await compare();
  assert.equal(updated.cheapestListings[0]?.retailer, "Aspen Dial");
  assert.equal(updated.lowestTotalCents, 22000);
  assert.equal((await findPriceHistoryByListingId(price.listingId)).length, 4);
  console.log("PASS latest price changes winner and stale observation cannot replace newer data");

  const unknown = { ...aspen, inStock: null, shippingCents: null, extractedAt: day(6).toISOString() };
  await persistClaimedOffer(await claimFixture(unknown, day(5)), unknown, catalog, referenceId);
  const excluded = (await compare()).excludedListings.find(item => item.listing.retailer === aspen.retailer);
  assert.deepEqual(excluded?.reasons, ["UNKNOWN_AVAILABILITY", "UNKNOWN_SHIPPING"]);
  assert.equal(excluded.listing.inStock, null);
  assert.equal(excluded.listing.shippingCents, null);
  console.log("PASS nullable stock and shipping round trip");

  const bad = { ...aspen, url: "https://example.invalid/rollback" };
  const broken = await claimFixture(bad, day(6));
  const invalidCatalog = { ...catalog, variant: { ...catalog.variant, id: "9223372036854775807" } };
  await assert.rejects(persistClaimedOffer(broken, bad, invalidCatalog, referenceId),
    { code: "23503", constraint: "listings_variant_id_fkey" });
  assert.equal(await findListingByOfferKey(broken.retailerId, bad.url), null);
  assert.deepEqual(await findPriceObservationsByJobId(broken.id), []);
  assert.equal((await findScrapeJobById(broken.id))?.status, "RUNNING");
  console.log("PASS simulated failure rolls back listing and job writes");

  const expired = await claimFixture(changed, day(7));
  await pool.query(`UPDATE ${schema}.scrape_jobs SET started_at = now() - interval '2 hours',
    lease_expires_at = now() - interval '1 hour' WHERE id = $1`, [expired.id]);
  const before = await findListingById(price.listingId);
  await assert.rejects(persistClaimedOffer(expired, {
    ...changed, title: "Must roll back", extractedAt: day(8).toISOString(),
  }, catalog, referenceId), ScrapeJobStateError);
  assert.deepEqual(await findListingById(price.listingId), before);
  assert.deepEqual(await findPriceObservationsByJobId(expired.id), []);
  assert.equal((await findScrapeJobById(expired.id))?.status, "RUNNING");
  assert.deepEqual(await findRetailerById(control.id), control);
  assert.equal(pool.idleCount, pool.totalCount);
  console.log("PASS expired lease rolls back listing and price, unrelated data preserved, clients returned");
}

await runRepositoryTests(testPersistence);
