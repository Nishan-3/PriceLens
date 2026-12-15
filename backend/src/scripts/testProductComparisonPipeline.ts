import assert from "node:assert/strict";
import { compareProductListings } from "../services/productComparisonPipeline.js";
import type { ProductListing } from "../types/productListing.js";

const reference: ProductListing = {
  title: "Sony WH-1000XM5",
  brand: "Sony",
  model: "WH1000XM5/B",
  color: "Black",
  condition: "NEW",
  priceCents: 100,
  shippingCents: 0,
  currency: "USD",
  inStock: true,
  retailer: "Reference",
  url: "https://example.com/reference",
  imageUrl: null,
  extractedAt: "2026-12-15T10:00:00Z",
};

function offer(retailer: string, changes: Partial<ProductListing> = {}): ProductListing {
  return { ...reference, retailer, ...changes };
}

const first = offer("First", { priceCents: 29500 });
const second = offer("Second", { priceCents: 29000, shippingCents: 500 });
const tied = compareProductListings(reference, [first, second]);
assert.deepEqual(tied.matchedListings, [first, second]);
assert.deepEqual(tied.rejectedListings, []);
assert.deepEqual(tied.uncertainListings, []);
assert.equal(tied.lowestTotalCents, 29500);
assert.deepEqual(tied.cheapestListings.map(item => item.retailer), ["First", "Second"]);
assert.equal(compareProductListings(reference, [first, reference]).lowestTotalCents, 100);

const silver = offer("Silver", { color: "Silver" });
const older = offer("Older", { model: "WH1000XM4/B" });
const used = offer("Used", { condition: "USED" });
const unknown = offer("Unknown", { color: null });
const soldOut = offer("Sold out", { inStock: false });
const shipping = offer("Shipping", { shippingCents: null });
const candidates = [silver, first, soldOut, older, unknown, shipping, used];
const snapshot = structuredClone({ reference, candidates });
const result = compareProductListings(reference, candidates);
assert.deepEqual({ reference, candidates }, snapshot);
assert.deepEqual(result.matchedListings, [first, soldOut, shipping]);
assert.deepEqual(result.rejectedListings, [
  { listing: silver, reasons: ["COLOR_MISMATCH"] },
  { listing: older, reasons: ["MODEL_MISMATCH"] },
  { listing: used, reasons: ["CONDITION_MISMATCH"] },
]);
assert.deepEqual(result.uncertainListings, [{ listing: unknown, reasons: ["MISSING_COLOR"] }]);
assert.deepEqual(result.excludedListings, [
  { listing: soldOut, reasons: ["OUT_OF_STOCK"] },
  { listing: shipping, reasons: ["UNKNOWN_SHIPPING"] },
]);
assert.deepEqual(result.rankedListings, [{ ...first, totalCents: 29500 }]);
assert.deepEqual(result.cheapestListings, result.rankedListings);
assert.equal(result.lowestTotalCents, 29500);

const empty = compareProductListings(reference, []);
assert.deepEqual(empty, {
  matchedListings: [], rejectedListings: [], uncertainListings: [],
  rankedListings: [], excludedListings: [], cheapestListings: [], lowestTotalCents: null,
});
assert.deepEqual(compareProductListings(reference, [silver, unknown]), {
  ...empty,
  rejectedListings: [{ listing: silver, reasons: ["COLOR_MISMATCH"] }],
  uncertainListings: [{ listing: unknown, reasons: ["MISSING_COLOR"] }],
});

assert.deepEqual(compareProductListings(reference, [soldOut, shipping]), {
  ...empty,
  matchedListings: [soldOut, shipping],
  excludedListings: result.excludedListings,
});
const incomplete = { ...reference, color: null, model: null };
assert.deepEqual(compareProductListings(incomplete, [first]), {
  ...empty,
  uncertainListings: [{ listing: first, reasons: ["MISSING_MODEL", "MISSING_COLOR"] }],
});

// Mutate every output group after comparison, including the wrapped listings.
for (const listing of [
  ...result.matchedListings,
  ...result.rejectedListings.map(item => item.listing),
  ...result.uncertainListings.map(item => item.listing),
  ...result.rankedListings,
  ...result.cheapestListings,
  ...result.excludedListings.map(item => item.listing),
]) {
  listing.priceCents = 0;
  listing.retailer = "Edited";
}
assert.deepEqual({ reference, candidates }, snapshot);

console.log("Product comparison pipeline tests passed.");
