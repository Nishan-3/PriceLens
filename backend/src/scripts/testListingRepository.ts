import assert from "node:assert/strict";
import type { CreateListingInput, Listing } from "../repositories/listingRepository.js";
import { inRollbackTransaction, pool, runRepositoryTests, schema, withClients } from "./repositoryTest.js";

const { createProduct } = await import("../repositories/productRepository.js");
const { createProductVariant } = await import("../repositories/productVariantRepository.js");
const { createRetailer } = await import("../repositories/retailerRepository.js");
const {
  createListing, findListingById, findListingByOfferKey, findListingsByVariantId,
  findListingsByRetailerId, upsertListing, updateListingMatchStatus, setListingActiveStatus,
  DuplicateListingError, ListingValidationError,
} = await import("../repositories/listingRepository.js");

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));
const maxId = "9223372036854775807";

async function setup() {
  await pool.query(`CREATE TABLE ${schema}.retailers (
    LIKE public.retailers INCLUDING ALL EXCLUDING INDEXES,
    PRIMARY KEY (id), CONSTRAINT uq_retailers_slug UNIQUE (slug)
  );
  CREATE TABLE ${schema}.product_variants (
    LIKE public.product_variants INCLUDING ALL EXCLUDING INDEXES,
    PRIMARY KEY (id), FOREIGN KEY (product_id) REFERENCES ${schema}.products(id) ON DELETE RESTRICT,
    CONSTRAINT uq_product_variants_identity UNIQUE (product_id, normalized_color)
  );
  CREATE TABLE ${schema}.listings (
    LIKE public.listings INCLUDING ALL EXCLUDING INDEXES,
    PRIMARY KEY (id),
    FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT,
    FOREIGN KEY (variant_id) REFERENCES ${schema}.product_variants(id) ON DELETE RESTRICT,
    FOREIGN KEY (reference_listing_id) REFERENCES ${schema}.listings(id) ON DELETE RESTRICT,
    CONSTRAINT uq_listings_retailer_offer UNIQUE (retailer_id, offer_key),
    CONSTRAINT uq_listings_id_retailer UNIQUE (id, retailer_id)
  )`);
  for (const table of ["retailers", "product_variants", "listings"]) {
    const result = await pool.query("SELECT to_regclass($1) = to_regclass($2) AS isolated",
      [table, schema + "." + table]);
    assert.equal(result.rows[0]?.isolated, true);
  }
}

async function testConstraints(input: CreateListingInput, row: Listing, variantId: string) {
  await assert.rejects(createListing(input), DuplicateListingError);
  for (const change of [
    { url: "file:///invalid" }, { imageUrl: "invalid" }, { condition: "INVALID" },
    { matchStatus: "INVALID" }, { matchStatus: "MATCH" }, { variantId },
    { matchStatus: "UNCERTAIN" }, { matchStatus: "NO_MATCH" }, { referenceListingId: row.id },
    { matchStatus: "MATCH", variantId, color: null }, { offerKey: " " },
  ]) {
    await assert.rejects(createListing({ ...input, ...change } as CreateListingInput), ListingValidationError);
  }
  await assert.rejects(updateListingMatchStatus(row.id, {
    matchStatus: "MATCH", variantId, referenceListingId: row.id,
  }), ListingValidationError);
  await assert.rejects(createListing({ ...input, retailerId: maxId }),
    { code: "23503", constraint: "listings_retailer_id_fkey" });
  await assert.rejects(updateListingMatchStatus(row.id, { matchStatus: "MATCH", variantId: maxId }),
    { code: "23503", constraint: "listings_variant_id_fkey" });
  await assert.rejects(updateListingMatchStatus(row.id, { matchStatus: "NO_MATCH", referenceListingId: maxId }),
    { code: "23503", constraint: "listings_reference_listing_id_fkey" });
  await assert.rejects(createListing({ ...input, offerKey: "bad-time", firstSeenAt: at(20) }), { code: "23514" });
  console.log("PASS duplicate, input, match, self-reference, time and foreign key constraints");
}

async function testTransactions(input: CreateListingInput, row: Listing) {
  await inRollbackTransaction(async client => {
    await assert.rejects(createListing(input, client), DuplicateListingError);
    await setListingActiveStatus(row.id, false, client);
    const updated = await upsertListing({ ...input, title: "Temporary", lastSeenAt: at(30) }, client);
    assert.equal(updated.isActive, false);
    assert.equal(updated.title, "Temporary");
    await client.query(
      `INSERT INTO listings (id, retailer_id, offer_key, title, url, first_seen_at, last_seen_at)
       OVERRIDING SYSTEM VALUE VALUES ($1,$2,'large','Large',$3,now(),now())`,
      [maxId, input.retailerId, input.url],
    );
    assert.equal((await findListingById(maxId, client))?.id, maxId);
    assert.equal((await setListingActiveStatus(maxId, false, client))?.id, maxId);
  });
  assert.equal(await findListingById(maxId), null);
  await assert.rejects(inRollbackTransaction(async client => {
    await setListingActiveStatus(row.id, false, client);
    await createListing({ ...input, retailerId: maxId }, client);
  }), { code: "23503" });
  assert.deepEqual(await findListingById(row.id), row);
  console.log("PASS BIGINT, duplicate-safe transaction, rollback and failed transaction recovery");
}

async function testObservations(input: CreateListingInput, row: Listing, variantId: string, referenceListingId: string) {
  const decision = { matchStatus: "MATCH", variantId, referenceListingId } as const;
  await updateListingMatchStatus(row.id, decision);
  assert.equal((await setListingActiveStatus(row.id, false))?.isActive, false);
  const refreshed = await upsertListing({
    ...input, brand: "SONY", model: "wh‑1000 xm5/B", color: "BLACK", title: "Updated",
    firstSeenAt: at(2), lastSeenAt: at(3), isActive: true, imageUrl: "https://example.invalid/image",
  });
  assert.equal(refreshed.title, "Updated");
  assert.equal(refreshed.isActive, false);
  assert.deepEqual(refreshed.firstSeenAt, row.firstSeenAt);
  assert.deepEqual(refreshed.lastSeenAt, at(3));
  assert.equal(refreshed.matchStatus, "MATCH");
  assert.equal(refreshed.variantId, variantId);
  assert.equal(refreshed.referenceListingId, referenceListingId);
  assert.deepEqual(await findListingsByVariantId(variantId), [refreshed]);
  for (const second of [2, 3]) {
    assert.deepEqual(await upsertListing({ ...input, color: "Silver", lastSeenAt: at(second) }), refreshed);
  }
  assert.equal((await setListingActiveStatus(row.id, true))?.isActive, true);
  console.log("PASS normalized identity, first seen, stale and equal timestamps, explicit activation only");

  let second = 4;
  for (const change of [{ brand: "Other" }, { model: "WH1000XM5/S" }, { color: null }, { condition: "USED" }] as const) {
    await upsertListing({ ...input, lastSeenAt: at(second++) });
    await updateListingMatchStatus(row.id, decision);
    const reset = await upsertListing({ ...input, ...change, lastSeenAt: at(second++) });
    assert.equal(reset.matchStatus, "PENDING");
    assert.equal(reset.variantId, null);
    assert.equal(reset.referenceListingId, null);
  }
  for (const matchStatus of ["NO_MATCH", "UNCERTAIN"] as const) {
    await updateListingMatchStatus(row.id, { matchStatus, referenceListingId });
    const same = await upsertListing({ ...input, condition: "USED", lastSeenAt: at(second++) });
    assert.equal(same.matchStatus, matchStatus);
    assert.equal(same.referenceListingId, referenceListingId);
  }
  console.log("PASS identity resets clear both links and unchanged decisions survive");
}

async function runTests() {
  await setup();
  const product = await createProduct({ name: "Sony WH-1000XM5", brand: "Sony", model: "WH1000XM5/B" });
  const variant = await createProductVariant({ productId: product.id, color: "Black" });
  const retailer = await createRetailer({ name: "Aspen Dial", slug: "aspen" });
  const other = await createRetailer({ name: "Cedar Loop", slug: "cedar" });
  const input: CreateListingInput = {
    retailerId: retailer.id, offerKey: "XM5 'Black' $1", title: product.name,
    brand: product.brand, model: product.model, color: variant.color, condition: "NEW",
    url: "https://example.invalid/sony", firstSeenAt: at(0), lastSeenAt: at(1),
  };
  const control = await createListing({ ...input, retailerId: other.id });
  const row = await createListing(input);
  assert.equal(row.matchStatus, "PENDING");
  assert.deepEqual(await findListingById(row.id), row);
  assert.deepEqual(await findListingByOfferKey(retailer.id, input.offerKey), row);
  assert.deepEqual(await findListingsByRetailerId(retailer.id), [row]);
  assert.deepEqual(await findListingsByVariantId(variant.id), []);
  console.log("PASS creation, retrieval and retailer-scoped offer keys");

  await testConstraints(input, row, variant.id);
  await testTransactions(input, row);
  await testObservations(input, row, variant.id, control.id);

  const results = await withClients(6, (client, index) => upsertListing({
    ...input, offerKey: "race", title: "Revision " + index, color: "Color " + index,
    lastSeenAt: at(index + 1),
  }, client));
  assert.equal(new Set(results.map(item => item.id)).size, 1);
  const winner = await findListingByOfferKey(retailer.id, "race");
  assert.ok(winner);
  assert.equal(winner.title, "Revision 5");
  assert.equal(winner.color, "Color 5");
  assert.deepEqual(winner.lastSeenAt, at(6));
  assert.equal((await findListingsByRetailerId(retailer.id)).length, 2);
  console.log("PASS six concurrent upserts retain one newest observation");

  await pool.query(`DELETE FROM ${schema}.listings WHERE id = ANY($1::bigint[])`, [[row.id, winner.id]]);
  assert.deepEqual(await findListingById(control.id), control);
  assert.deepEqual(await findListingsByRetailerId(retailer.id), []);
  console.log("PASS unrelated listing preserved");
}

await runRepositoryTests(runTests);
console.log("Listing repository integration tests passed.");
