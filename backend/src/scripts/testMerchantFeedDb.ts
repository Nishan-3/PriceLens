import assert from "node:assert/strict";
import { pool, shutdownPool } from "../config/database.js";
import { persistMerchantFeedInTransaction } from "../services/merchantFeedPersistence.js";
import { getOrCreateRetailer } from "../repositories/retailerRepository.js";
import { createScrapeJob, claimNextScrapeJob } from "../repositories/scrapeJobRepository.js";
import { finalizeScrapeJob } from "../services/tcgPersistenceService.js";

assert.ok(["/pricelens_feed_test", "/pricelens_test"].includes(new URL(process.env.DATABASE_URL!).pathname), "Requires disposable pricelens_feed_test");
const db = await pool.connect();
try {
  await db.query("BEGIN");
  const retailer = {
    name: "Test Cards", slug: "fixture-cards", homepageUrl: "https://merchant.invalid",
    normalizedDomain: "merchant.invalid", catalogUrl: null, feedUrl: null, exactProductUrl: null,
    sourceFile: "fixture", sourceRowNumber: null, feedNote: null,
  };
  const { id } = await getOrCreateRetailer({
    name: retailer.name, slug: retailer.slug, baseUrl: retailer.homepageUrl, isActive: true,
  }, db);
  const url = retailer.homepageUrl + "/card";
  const csv = "id,title,price,url,availability\n1,Pokemon Charizard ex (223/197) (OBF),0.01," + url + ",in_stock";
  const xml = "<feed><item><id>1</id><title>Pokemon Charizard ex (223/197) (OBF)</title><price>0.01</price><link>" + url +
    "</link><availability>in_stock</availability></item></feed>";
  for (const [i, data] of [csv, csv, xml, xml.replace("0.01", "0.25"), csv.replace("0.01", "0.25")].entries()) {
    const time = new Date(Date.UTC(2025, 0, i + 1));
    const job = await createScrapeJob({ retailerId: id, targetUrl: url, scheduledAt: time }, db);
    const claim = await claimNextScrapeJob({ jobId: job.id, workerId: "feed-fixture" }, db);
    assert.ok(claim);
    if (!i) {
      await assert.rejects(persistMerchantFeedInTransaction(data, {
        retailer: { ...retailer, slug: "other" }, extractedAt: time.toISOString(),
      }, claim, 1, db), /claim mismatch/);
    }
    const result = await persistMerchantFeedInTransaction(data, { retailer, extractedAt: time.toISOString() }, claim, i + 1, db);
    assert.equal(result.acceptedCount, 1);
    assert.equal(result.priceHistoryWritten, i === 0 || i === 3 ? 1 : 0);
    await finalizeScrapeJob(claim, db);
  }
  const { rows } = await db.query(
    `SELECT l.latest_price_cents::int cents, l.is_active, array_agg(h.price_cents::int ORDER BY h.id) history
       FROM listings l LEFT JOIN price_history h ON h.listing_id=l.id WHERE l.retailer_id=$1 GROUP BY l.id`, [id]);
  assert.deepEqual(rows, [{ cents: 25, is_active: true, history: [1, 25] }]);
  console.log("PASS five feed imports, one active listing, two valid historical prices");
} finally {
  await db.query("ROLLBACK");
  db.release();
  await shutdownPool();
}
