import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractJsonLd } from "../extractors/jsonLdExtractor.js";
import { findProducts } from "../extractors/productFinder.js";
import { normalizeProduct } from "../normalizers/productNormalizer.js";
import { compareListings } from "../services/priceComparison.js";

const fixtures = [
  "sony-wh1000xm5.html",
  "sony-wh1000xm5-aspen.html",
  "sony-wh1000xm5-baytone.html",
  "sony-wh1000xm5-cedar.html",
  "sony-wh1000xm5-driftwave.html",
];
const extractedAt = new Date().toISOString();
const listings = fixtures.flatMap((file) => {
  const path = new URL(`../../fixtures/${file}`, import.meta.url);
  const products = findProducts(extractJsonLd(readFileSync(path, "utf8")));
  assert.equal(products.length, 1, file);
  const product = products[0];
  assert(product, file);
  assert.equal(product.color, "Black", file);

  const offers = normalizeProduct(product, extractedAt);
  assert.equal(offers.length, 1, file);
  const listing = offers[0];
  assert(listing, file);
  assert.equal(listing.brand, "Sony", file);
  assert.equal(listing.title, "Sony WH-1000XM5", file);
  assert.equal(listing.model, "WH1000XM5/B", file);
  assert.equal(listing.color, "Black", file);
  assert.equal(listing.condition, "NEW", file);
  return offers;
});

assert.equal(listings.length, 5);
const { rankedListings, excludedListings, cheapestListings, lowestTotalCents } =
  compareListings(listings);

assert.deepEqual(rankedListings.map(({ retailer, totalCents }) => [retailer, totalCents]), [
  ["Driftwave Sound", 29500],
  ["Baytone Audio", 30500],
  ["Aspen Dial", 31400],
]);
assert.deepEqual(excludedListings.map(({ listing, reasons }) => [listing.retailer, reasons]), [
  ["Alderwave Audio", ["UNKNOWN_SHIPPING"]],
  ["Cedar Loop", ["OUT_OF_STOCK"]],
]);
assert.equal(lowestTotalCents, 29500);
assert.deepEqual(cheapestListings.map(({ retailer }) => retailer), ["Driftwave Sound"]);

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
function money(cents: number | null): string {
  return cents === null ? "Unknown" : usd.format(cents / 100);
}

console.log(`Sony WH-1000XM5 · Black · New · ${listings.length} normalized listings`);
console.log("Ranked offers");
console.table(rankedListings.map((listing, index) => ({
  Rank: index + 1,
  Retailer: listing.retailer,
  Price: money(listing.priceCents),
  Shipping: money(listing.shippingCents),
  Total: money(listing.totalCents),
})));
console.log("Excluded offers");
console.table(excludedListings.map(({ listing, reasons }) => ({
  Retailer: listing.retailer,
  Price: money(listing.priceCents),
  Shipping: money(listing.shippingCents),
  Reasons: reasons.join(", "),
})));
for (const winner of cheapestListings) {
  console.log(`Cheapest confirmed available offer: ${winner.retailer} — ${money(winner.totalCents)}`);
}
