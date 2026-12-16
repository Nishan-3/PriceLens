import assert from "node:assert/strict";
import type { QueryExecutor } from "../repositories/productRepository.js";
import type { RecordPriceObservationInput } from "../repositories/priceHistoryRepository.js";
import { inRollbackTransaction, pool, runRepositoryTests, schema, withClients } from "./repositoryTest.js";

const { createRetailer } = await import("../repositories/retailerRepository.js");
const { createListing } = await import("../repositories/listingRepository.js");
const { createScrapeJob } = await import("../repositories/scrapeJobRepository.js");
const {
  recordPriceObservation, findPriceObservationById, findLatestPriceByListingId,
  findPriceHistoryByListingId, findPriceObservationsByJobId, findLatestPricesByListingIds,
  findLowestHistoricalPrice, PriceHistoryValidationError,
} = await import("../repositories/priceHistoryRepository.js");

const at = (day: number) => new Date(Date.UTC(2026, 0, day));
const maxId = "9223372036854775807";
const maxCents = Number.MAX_SAFE_INTEGER;

async function setup() {
  await pool.query(`
    CREATE TABLE ${schema}.retailers (
      LIKE public.retailers INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id), CONSTRAINT uq_retailers_slug UNIQUE (slug)
    );
    CREATE TABLE ${schema}.listings (
      LIKE public.listings INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id), UNIQUE (id, retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id),
      CONSTRAINT uq_listings_retailer_offer UNIQUE (retailer_id, offer_key)
    );
    CREATE TABLE ${schema}.scrape_jobs (
      LIKE public.scrape_jobs INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id), UNIQUE (id, retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id),
      CONSTRAINT uq_scrape_jobs_schedule UNIQUE (retailer_id, target_url, scheduled_at)
    );
    CREATE TABLE ${schema}.price_history (
      LIKE public.price_history INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT fk_price_history_listing_retailer FOREIGN KEY (listing_id, retailer_id)
        REFERENCES ${schema}.listings(id, retailer_id) ON DELETE RESTRICT,
      CONSTRAINT fk_price_history_job_retailer FOREIGN KEY (scrape_job_id, retailer_id)
        REFERENCES ${schema}.scrape_jobs(id, retailer_id) ON DELETE RESTRICT,
      CONSTRAINT uq_price_history_listing_job UNIQUE (listing_id, scrape_job_id)
    )`);
  for (const table of ["retailers", "listings", "scrape_jobs", "price_history"]) {
    const result = await pool.query("SELECT to_regclass($1) = to_regclass($2) AS isolated",
      [table, schema + "." + table]);
    assert.equal(result.rows[0]?.isolated, true);
  }
}

async function listing(retailerId: string, offerKey: string) {
  return createListing({
    retailerId, offerKey, title: "Sony WH-1000XM5", url: "https://example.invalid/sony", lastSeenAt: at(1),
  });
}

async function job(retailerId: string, day: number) {
  return (await createScrapeJob({
    retailerId, scheduledAt: at(day), targetUrl: "https://example.invalid/sony",
  })).id;
}

async function testValidation(input: RecordPriceObservationInput, otherRetailer: string, otherJob: string) {
  for (const change of [
    { priceCents: -1 }, { shippingCents: -1 }, { priceCents: 1.5 }, { shippingCents: 0.01 },
    { priceCents: maxCents + 1 }, { shippingCents: maxCents + 1 }, { priceCents: NaN },
    { currency: "usd" }, { currency: "US" }, { currency: "US1" }, { currency: "USDX" },
    { observedAt: new Date(NaN) }, { listingId: "9223372036854775808" },
  ]) {
    await assert.rejects(recordPriceObservation({ ...input, ...change }), PriceHistoryValidationError);
  }
  for (const listingId of [maxId, input.listingId]) {
    await assert.rejects(recordPriceObservation({
      ...input, listingId, retailerId: otherRetailer, scrapeJobId: otherJob,
    }), { code: "23503", constraint: "fk_price_history_listing_retailer" });
  }
  for (const scrapeJobId of [maxId, otherJob]) {
    await assert.rejects(recordPriceObservation({ ...input, scrapeJobId }),
      { code: "23503", constraint: "fk_price_history_job_retailer" });
  }
  await assert.rejects(findLowestHistoricalPrice(input.listingId, ""), PriceHistoryValidationError);
  await assert.rejects(findLowestHistoricalPrice(input.listingId, "usd"), PriceHistoryValidationError);
  console.log("PASS monetary, currency and date validation, invalid keys and both retailer constraints");
}

async function testTransactions(input: RecordPriceObservationInput) {
  await inRollbackTransaction(async client => {
    const saved = await recordPriceObservation(input, client);
    assert.deepEqual(await recordPriceObservation({ ...input, priceCents: 0 }, client), saved);
    assert.deepEqual(await findPriceHistoryByListingId(input.listingId, client), [saved]);
    assert.deepEqual(await findPriceObservationsByJobId(input.scrapeJobId, {}, client), [saved]);
    assert.deepEqual(await findLatestPriceByListingId(input.listingId, client), saved);
    assert.deepEqual(await findLatestPricesByListingIds([input.listingId], client), [saved]);
    assert.equal((await findLowestHistoricalPrice(input.listingId, "USD", client))?.totalCents, 29500n);
  });
  assert.equal(await findLatestPriceByListingId(input.listingId), null);
  await assert.rejects(inRollbackTransaction(async client => {
    await recordPriceObservation(input, client);
    await recordPriceObservation({ ...input, scrapeJobId: maxId }, client);
  }), { code: "23503" });
  assert.deepEqual(await findPriceHistoryByListingId(input.listingId), []);
  console.log("PASS injected client, duplicate safety, rollback and failed transaction recovery");
}

async function testBoundaries(input: RecordPriceObservationInput) {
  await inRollbackTransaction(async client => {
    await client.query(`INSERT INTO price_history
      (id, retailer_id, listing_id, scrape_job_id, price_cents, shipping_cents, currency, in_stock, observed_at)
      OVERRIDING SYSTEM VALUE VALUES ($1,$2,$3,$4,$5,$6,'USD',true,$7)`,
      [maxId, input.retailerId, input.listingId, input.scrapeJobId, maxCents, maxCents - 1, input.observedAt]);
    const large = await findPriceObservationById(maxId, client);
    assert.equal(large?.id, maxId);
    assert.equal(large.priceCents, maxCents);
    assert.equal(large.shippingCents, maxCents - 1);
    const low = await findLowestHistoricalPrice(input.listingId, "USD", client);
    assert.equal(low?.totalCents, 18014398509481981n);
  });
  assert.equal(await findPriceObservationById(maxId), null);
  console.log("PASS BIGINT IDs, maximum safe cents and exact above-safe total");
}

async function runTests() {
  await setup();
  const { id: retailerId } = await createRetailer({ name: "Aspen Dial", slug: "aspen" });
  const other = await createRetailer({ name: "Cedar Loop", slug: "cedar" });
  const { id: listingId } = await listing(retailerId, "black");
  const second = await listing(retailerId, "silver");
  const unrelated = await listing(other.id, "control");
  const otherJob = await job(other.id, 1);
  const input = {
    retailerId, listingId, scrapeJobId: await job(retailerId, 1), priceCents: 29000,
    shippingCents: 500, inStock: true, currency: "USD", observedAt: at(1),
  };
  const control = await recordPriceObservation({
    ...input, retailerId: other.id, listingId: unrelated.id, scrapeJobId: otherJob,
  });
  assert.equal(await findPriceObservationById(maxId), null);
  assert.equal(await findLatestPriceByListingId(listingId), null);
  assert.equal(await findLowestHistoricalPrice(listingId, "USD"), null);
  assert.deepEqual(await findPriceHistoryByListingId(listingId), []);
  assert.deepEqual(await findPriceObservationsByJobId(input.scrapeJobId), []);
  assert.deepEqual(await findLatestPricesByListingIds([]), []);
  assert.deepEqual(await findLatestPricesByListingIds([maxId]), []);
  console.log("PASS empty results");

  await testValidation(input, other.id, otherJob);
  await testTransactions(input);
  await testBoundaries(input);

  const submissions = await withClients(6, client => recordPriceObservation(input, client));
  const [original] = submissions;
  assert.ok(original);
  for (const saved of submissions) assert.deepEqual(saved, original);
  assert.deepEqual(await findPriceHistoryByListingId(listingId), [original]);
  assert.equal(original.priceCents, 29000);
  assert.equal(original.shippingCents, 500);
  assert.deepEqual(await recordPriceObservation({
    ...input, priceCents: 1, observedAt: at(9), inStock: false, currency: "EUR",
  }), original);
  await assert.rejects(recordPriceObservation({ ...input, retailerId: other.id }), PriceHistoryValidationError);
  console.log("PASS six concurrent submissions, one immutable observation and retailer-safe retries");

  const free = await recordPriceObservation({
    ...input, listingId: second.id, priceCents: 0, shippingCents: 0, observedAt: at(2),
  });
  assert.equal((await findLowestHistoricalPrice(second.id, "USD"))?.totalCents, 0n);
  assert.deepEqual(await findPriceObservationsByJobId(input.scrapeJobId), [free, original]);
  const add = async (day: number, changes: Partial<RecordPriceObservationInput>) =>
    recordPriceObservation({ ...input, scrapeJobId: await job(retailerId, day), observedAt: at(day), ...changes });

  const unknownShipping = await add(2, { shippingCents: null, priceCents: 1 });
  const unknownStock = await add(3, { inStock: null, priceCents: 2 });
  const unavailable = await add(4, { inStock: false, priceCents: 3 });
  const euros = await add(5, { currency: "EUR", priceCents: 4, shippingCents: 0 });
  const best = await add(6, { priceCents: 29100, shippingCents: 100 });
  const tie = await add(7, { priceCents: 29200, shippingCents: 0, observedAt: at(6) });
  const late = await add(8, { priceCents: 31000, observedAt: at(2) });
  assert.equal(unknownShipping.shippingCents, null);
  assert.equal(unknownStock.inStock, null);
  assert.deepEqual(await findLatestPriceByListingId(listingId), tie);
  assert.deepEqual(await findPriceHistoryByListingId(listingId),
    [tie, best, euros, unavailable, unknownStock, late, unknownShipping, original]);
  assert.deepEqual(await findLowestHistoricalPrice(listingId, "USD"), { ...tie, totalCents: 29200n });
  assert.deepEqual(await findLowestHistoricalPrice(listingId, "EUR"), { ...euros, totalCents: 4n });
  assert.equal(await findLowestHistoricalPrice(listingId, "CAD"), null);
  console.log("PASS job history, zero price, free shipping, nulls, timestamp ties and currency-specific minima");

  assert.deepEqual(await findPriceHistoryByListingId(listingId, { from: at(2), to: at(4) }),
    [unknownStock, late, unknownShipping]);
  assert.deepEqual(await findPriceHistoryByListingId(listingId, { offset: 1, limit: 2 }), [best, euros]);
  assert.deepEqual(await findPriceObservationsByJobId(input.scrapeJobId, { limit: 1 }), [free]);
  for (const options of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 100001 },
    { limit: 1.5 }, { from: at(5), to: at(4) }]) {
    await assert.rejects(findPriceHistoryByListingId(listingId, options), PriceHistoryValidationError);
  }
  console.log("PASS half-open date ranges and bounded pagination");

  let calls = 0;
  const counted: QueryExecutor = {
    query(text, values) {
      calls++;
      return pool.query(text, values);
    },
  };
  assert.deepEqual(await findLatestPricesByListingIds([second.id, maxId, listingId, second.id], counted),
    [tie, free]);
  assert.equal(calls, 1);
  assert.deepEqual(await findPriceObservationById(original.id), original);
  assert.deepEqual(await findPriceObservationById(control.id), control);
  console.log("PASS single-query batch latest, unchanged historical and unrelated rows");
}

await runRepositoryTests(runTests);
console.log("Price history repository integration tests passed.");
