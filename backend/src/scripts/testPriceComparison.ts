import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractJsonLd } from "../extractors/jsonLdExtractor.js";
import { findProducts } from "../extractors/productFinder.js";
import { normalizeProduct } from "../normalizers/productNormalizer.js";
import { compareListings } from "../services/priceComparison.js";
import type { ProductListing } from "../types/productListing.js";

const fixture = new URL("../../fixtures/sony-wh1000xm5.html", import.meta.url);
const products = findProducts(extractJsonLd(readFileSync(fixture, "utf8")));
const sony = products.flatMap((product) => normalizeProduct(product, "2026-12-15T10:00:00Z"));
assert.equal(sony.length, 1);
const base = sony[0];
assert(base);
assert.equal(base.title, "Sony WH-1000XM5");

const empty = {
  rankedListings: [],
  cheapestListings: [],
  lowestTotalCents: null,
  excludedListings: [],
};
assert.deepEqual(compareListings([]), empty);
assert.deepEqual(compareListings(sony), {
  ...empty,
  excludedListings: [{ listing: base, reasons: ["UNKNOWN_SHIPPING"] }],
});

const free = { ...base, retailer: "Zeta", priceCents: 10500, shippingCents: 0 };
const tied = { ...base, retailer: "Alpha", priceCents: 10000, shippingCents: 500 };
const lowestItem = { ...base, retailer: "Beta", priceCents: 9500, shippingCents: 1500 };
const input = [lowestItem, free, base, tied];
const snapshot = structuredClone(input);
const result = compareListings(input);
assert.deepEqual(input, snapshot);
const winners = [
  { ...free, totalCents: 10500 },
  { ...tied, totalCents: 10500 },
];
assert.deepEqual(result.rankedListings, [...winners, { ...lowestItem, totalCents: 11000 }]);
assert.deepEqual(result.cheapestListings, winners);
assert.equal(result.lowestTotalCents, 10500);
assert.deepEqual(result.excludedListings, [{ listing: base, reasons: ["UNKNOWN_SHIPPING"] }]);

const excluded: ProductListing[] = [
  { ...free, inStock: false },
  { ...free, inStock: null },
  { ...free, condition: "USED" },
  { ...free, condition: "REFURBISHED" },
  { ...free, condition: "UNKNOWN" },
  { ...free, currency: "EUR" },
  { ...free, priceCents: Number.MAX_SAFE_INTEGER, shippingCents: 1 },
  { ...base, inStock: false, currency: "CAD", condition: "USED" },
];
const rejected = compareListings(excluded);
assert.deepEqual(rejected.excludedListings.map(({ listing }) => listing), excluded);
assert.deepEqual(rejected.excludedListings.map(({ reasons }) => reasons), [
  ["OUT_OF_STOCK"],
  ["UNKNOWN_AVAILABILITY"],
  ["NON_NEW_CONDITION"],
  ["NON_NEW_CONDITION"],
  ["NON_NEW_CONDITION"],
  ["UNSUPPORTED_CURRENCY"],
  ["UNSAFE_TOTAL"],
  ["OUT_OF_STOCK", "UNKNOWN_SHIPPING", "UNSUPPORTED_CURRENCY", "NON_NEW_CONDITION"],
]);
assert.deepEqual(rejected.rankedListings, []);
assert.deepEqual(rejected.cheapestListings, []);
assert.equal(rejected.lowestTotalCents, null);

const maximum = { ...free, priceCents: Number.MAX_SAFE_INTEGER - 1, shippingCents: 1 };
assert.equal(compareListings([maximum]).lowestTotalCents, Number.MAX_SAFE_INTEGER);
assert.equal(compareListings([{ ...free, priceCents: 0 }]).lowestTotalCents, 0);
console.log("Price comparison tests passed.");
