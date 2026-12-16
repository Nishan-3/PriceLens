import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractJsonLd } from "../extractors/jsonLdExtractor.js";
import { findProducts } from "../extractors/productFinder.js";
import { normalizeProduct } from "../normalizers/productNormalizer.js";
import { compareProductListings } from "../services/productComparisonPipeline.js";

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
const reference = listings[0];
assert(reference);
const available = { ...reference, shippingCents: 0, inStock: true };
const candidates = [
  ...listings,
  { ...available, retailer: "Silver offer", color: "Silver", priceCents: 18000 },
  { ...available, retailer: "Older model", title: "Sony WH-1000XM4", model: "WH1000XM4/B", priceCents: 15000 },
  { ...available, retailer: "Unspecified color", color: null, priceCents: 17000 },
];
const {
  matchedListings, rejectedListings, uncertainListings,
  rankedListings, excludedListings, cheapestListings, lowestTotalCents,
} = compareProductListings(reference, candidates);

assert.equal(candidates.length, 8);
assert.deepEqual(matchedListings, listings);
assert.deepEqual(rejectedListings.map(item => item.reasons), [["COLOR_MISMATCH"], ["MODEL_MISMATCH"]]);
assert.deepEqual(uncertainListings.map(item => item.reasons), [["MISSING_COLOR"]]);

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

console.log(`Sony WH-1000XM5 · Black · New · ${candidates.length} candidates`);
console.log(`${matchedListings.length} matched · ${rejectedListings.length} rejected · ${uncertainListings.length} uncertain`);
console.table([
  ...matchedListings.map(listing => ({ listing, decision: "MATCH", reasons: [] })),
  ...rejectedListings.map(item => ({ ...item, decision: "NO_MATCH" })),
  ...uncertainListings.map(item => ({ ...item, decision: "UNCERTAIN" })),
].map(({ listing, decision, reasons }) => ({
  Retailer: listing.retailer,
  Price: money(listing.priceCents),
  Decision: decision,
  Reasons: reasons.join(", "),
})));
console.log(`${rankedListings.length} ranked offers`);
console.table(rankedListings.map((listing, index) => ({
  Rank: index + 1,
  Retailer: listing.retailer,
  Price: money(listing.priceCents),
  Shipping: money(listing.shippingCents),
  Total: money(listing.totalCents),
})));
console.log(`${excludedListings.length} matched offers excluded by ranking`);
console.table(excludedListings.map(({ listing, reasons }) => ({
  Retailer: listing.retailer,
  Price: money(listing.priceCents),
  Shipping: money(listing.shippingCents),
  Reasons: reasons.join(", "),
})));
for (const winner of cheapestListings) {
  console.log(`Cheapest confirmed available offer: ${winner.retailer} — ${money(winner.totalCents)}`);
}
