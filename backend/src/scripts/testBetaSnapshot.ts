/**
 * Beta publisher test. Needs two disposable databases on a local server:
 *   BETA_TEST_SOURCE_URL (empty) and BETA_TEST_TARGET_URL (empty). Never point these at real data.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { init, publish, setApiRole, status, targetUrl } from "./betaSnapshot.js";

const sourceUrl = new URL(process.env.BETA_TEST_SOURCE_URL!);
const adminUrl = new URL(process.env.BETA_TEST_TARGET_URL!);
for (const u of [sourceUrl, adminUrl]) {
  assert.ok(["localhost", "127.0.0.1"].includes(u.hostname) && u.port !== "5432", "test databases must be disposable local ones");
}
const source = new pg.Client({ connectionString: sourceUrl.href });
const target = new pg.Client({ connectionString: adminUrl.href });
await source.connect();
await target.connect();
const eligible = [{ slug: "good-store", baseUrl: "https://good.example" }];
const count = async (sql: string) => Number((await target.query<{ n: string }>(`SELECT count(*) AS n FROM ${sql}`)).rows[0]!.n);

try {
  // Target URL rules.
  process.env.BETA_ADMIN_DATABASE_URL = "postgresql://u@localhost:5432/local_source";
  assert.throws(targetUrl, /local database/);
  process.env.BETA_ADMIN_DATABASE_URL = "postgresql://u@db.example/x?sslmode=require";
  assert.throws(targetUrl, /verify-full/);
  process.env.BETA_ADMIN_DATABASE_URL = "postgresql://u@ep-a-pooler.example/x?sslmode=verify-full";
  assert.throws(targetUrl, /direct host/);
  console.log("PASS refuses local, unverified-TLS and pooled targets");

  // An unmarked database is never written.
  await assert.rejects(publish(source, target, eligible), /not created by/);
  await init(source); // same schema as production
  await init(target);
  await assert.rejects(init(target), /needs an empty database/);
  console.log("PASS init builds the schema once and refuses a database with tables");

  // One product carried by an eligible and an ineligible store; the canonical image is the ineligible store's.
  await source.query(`
    INSERT INTO retailers (name, slug, base_url, country_code, last_refresh_error) VALUES
      ('Good', 'good-store', 'https://good.example', 'US', 'internal note'), ('Bad', 'bad-store', 'https://bad.example', 'US', NULL);
    INSERT INTO products (name, product_type) VALUES ('Shared Box', 'TCG'), ('Only Bad Box', 'TCG');
    INSERT INTO tcg_items (product_id, product_type, game, product_category, name, normalized_name, collectible_domain)
      SELECT id, 'TCG', 'POKEMON', 'SEALED', name, lower(name), 'TCG' FROM products;
    INSERT INTO product_variants (product_id, product_type, image_url) SELECT id, 'TCG', 'https://bad.example/i.jpg' FROM products;
    INSERT INTO tcg_item_variants (variant_id, product_id, product_type, language, normalized_language, finish, normalized_finish)
      SELECT id, product_id, 'TCG', 'English', 'english', 'Sealed', 'sealed' FROM product_variants;
    INSERT INTO scrape_jobs (retailer_id, target_url, status, scheduled_at, next_attempt_at, started_at, finished_at, attempt_count, error_message)
      SELECT id, base_url, 'SUCCEEDED', now(), now(), now(), now(), 1, 'internal' FROM retailers;
    INSERT INTO listings (retailer_id, variant_id, offer_key, title, url, image_url, match_status, listing_domain, first_seen_at, last_seen_at,
        last_checked_at, card_name, card_condition, game, product_category, collectible_domain, language, finish,
        latest_price_cents, latest_currency, latest_in_stock)
      SELECT r.id, v.id, 'k' || v.id, p.name, r.base_url || '/p', r.base_url || '/i.jpg', 'MATCH', 'TCG', now(), now(), now(),
        p.name, 'SEALED', 'POKEMON', 'SEALED', 'TCG', 'English', 'Sealed', 1000 + r.id, 'USD', TRUE
      FROM product_variants v JOIN products p ON p.id = v.product_id JOIN retailers r ON r.slug = 'bad-store' OR p.name = 'Shared Box';
    INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents, currency, in_stock, observed_at)
      SELECT l.retailer_id, l.id, s.id, l.latest_price_cents, 'USD', TRUE, now() FROM listings l JOIN scrape_jobs s USING (retailer_id);`);

  await source.query("UPDATE retailers SET retailer_lifecycle_status='COMPLETED'");
  const counts = await publish(source, target, eligible);
  assert.equal(counts.listings, 1);
  assert.equal(counts.products, 1);
  assert.equal(counts.price_history, 1);
  assert.equal(await count("listings l JOIN retailers r ON r.id = l.retailer_id WHERE r.slug <> 'good-store'"), 0);
  assert.equal(await count("product_variants WHERE image_url IS NOT NULL"), 0, "ineligible store's image is dropped");
  assert.equal(await count("retailers WHERE last_refresh_error IS NOT NULL"), 0);
  assert.equal(await count("scrape_jobs WHERE error_message IS NOT NULL"), 0);
  assert.equal(await count("tcg_item_market_rollups WHERE us_active_offer_count = 1"), 1, "rollups rebuilt by trigger");
  assert.equal((await publish(source,target,eligible)).changed, 0);
  await source.query("UPDATE listings SET latest_price_cents=25 WHERE retailer_id=(SELECT id FROM retailers WHERE slug='good-store')");
  assert.equal((await publish(source,target,eligible)).changed, 1);
  assert.equal(await count("listings WHERE latest_price_cents=25"),1);
  await source.query("UPDATE listings SET last_checked_at=now()-interval '25 hours'");
  assert.equal((await publish(source,target,eligible)).listings,0);
  await source.query("UPDATE listings SET last_checked_at=now()");
  await publish(source,target,eligible);
  assert.equal((await status(target)).fresh, 1);
  console.log("PASS publishes only eligible data, blanks internal fields, and can be repeated");

  console.log("PASS unchanged replay wrote zero data rows, 25-cent change wrote one, stale offer expired");
  await source.query("UPDATE listings SET available_quantity=0 WHERE latest_price_cents=25");
  assert.equal((await publish(source,target,eligible)).changed,1);
  assert.equal(await count("listings WHERE available_quantity=0"),1);
  await source.query("UPDATE listings SET available_quantity=1");
  await publish(source,target,eligible);

  // Withdrawals are authoritative, including a catalog with no remaining sellers.
  assert.equal((await publish(source, target, [{ slug: "good-store", baseUrl: "https://other.example" }])).listings,0);
  await publish(source,target,eligible);
  await source.query(`UPDATE retailers SET retailer_lifecycle_status = 'REQUIRES_AUTHORIZED_ACCESS' WHERE slug = 'good-store'`);
  assert.equal((await publish(source,target,eligible)).listings,0);
  assert.equal(await count("listings"),0);
  assert.equal(await count("price_history"),0);
  await source.query(`UPDATE retailers SET retailer_lifecycle_status = 'COMPLETED' WHERE slug = 'good-store'`);
  await publish(source,target,eligible);
  await source.query("UPDATE price_history SET price_cents=37");
  await target.query(`ALTER TABLE price_history ADD CONSTRAINT boom CHECK (price_cents < 0) NOT VALID`);
  await assert.rejects(publish(source, target, eligible), /boom/);
  await target.query(`ALTER TABLE price_history DROP CONSTRAINT boom`);
  assert.equal(await count("price_history"), 1, "failed publish rolled back");
  console.log("PASS withdrawal on suspension or URL drift, rollback on failed write");

  // The API role can read and nothing else, even if it switches off its read-only default.
  const out = join(mkdtempSync(join(tmpdir(), "beta-role-")), "env");
  await setApiRole(target, adminUrl, out);
  assert.equal(statSync(out).mode & 0o777, 0o600);
  const api = new pg.Client({ connectionString: readFileSync(out, "utf8").trim().replace(/^DATABASE_URL=/, "") });
  await api.connect();
  try {
    assert.equal((await api.query("SELECT 1 FROM listings")).rowCount, 1);
    await assert.rejects(api.query("DELETE FROM price_history"), /read-only|permission denied/);
    await api.query("SET default_transaction_read_only = off");
    for (const sql of ["DELETE FROM price_history", "CREATE TABLE x (a int)", "UPDATE retailers SET name = 'x'"]) {
      await assert.rejects(api.query(sql), /permission denied/);
    }
  } finally {
    await api.end();
  }
  console.log("PASS API role is read-only");

  // Two synthetic sellers of one printing. Neither has a known shipping price.
  process.env.DATABASE_URL = adminUrl.href;
  const { findCardOfferCandidates } = await import("../repositories/cardRepository.js");
  const { buildCardOffersComparison } = await import("../services/cardComparisonService.js");
  const { cardOffersQuerySchema } = await import("../schemas/cardQuerySchema.js");
  const query = cardOffersQuerySchema.parse({});
  async function comparison() {
    const result = await findCardOfferCandidates("1",query,target);
    assert(result);
    return buildCardOffersComparison(result.card,result.candidates,query).summary;
  }
  const both = [...eligible,{slug:"bad-store",baseUrl:"https://bad.example"}];
  await publish(source,target,both);
  const shared = await comparison();
  assert.equal(shared.comparableGroupCount,1);
  assert.equal(shared.lowestItemPriceCents,25);
  assert.equal(shared.lowestDeliveredPriceCents,null);
  await target.query("UPDATE listings SET last_checked_at=now()-interval '25 hours' WHERE latest_price_cents=25");
  const expired = await comparison();
  assert.equal(expired.comparableGroupCount,0);
  assert.equal(expired.lowestItemPriceCents,1002);
  console.log("PASS two-seller comparison, unknown shipping and expiry between publishes");
} finally {
  await source.end();
  await target.end();
}
