import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractJsonLd } from "../extractors/jsonLdExtractor.js";
import { findProducts } from "../extractors/productFinder.js";
import { normalizeProduct } from "../normalizers/productNormalizer.js";

const extractedAt = "2026-12-15T10:00:00Z";
const fixture = new URL("../../fixtures/sony-wh1000xm5.html", import.meta.url);
const products = findProducts(extractJsonLd(readFileSync(fixture, "utf8")));
const original = structuredClone(products);
const listings = products.flatMap((product) => normalizeProduct(product, extractedAt));
assert.deepEqual(listings, [{
  title: "Sony WH-1000XM5",
  brand: "Sony",
  model: "WH1000XM5/B",
  color: "Black",
  priceCents: 29999,
  currency: "USD",
  shippingCents: null,
  inStock: true,
  retailer: "Alderwave Audio",
  url: "https://example.com/products/sony-wh1000xm5-black",
  condition: "NEW",
  imageUrl: "https://example.com/images/sony-wh1000xm5-black.jpg",
  extractedAt,
}]);
assert.deepEqual(products, original);

const offer = {
  "@type": "Offer",
  seller: { name: "Audio Shop" },
  price: "0.29",
  priceCurrency: "USD",
  url: "https://example.com/headphones",
};
const product = {
  name: "Headphones",
  brand: "Sony",
  image: ["bad", "https://example.com/image.jpg"],
  offers: offer,
};

const withoutColor = normalizeProduct({ ...product, name: "Black Headphones" }, extractedAt);
assert.deepEqual(withoutColor.map(listing => listing.color), [null]);

for (const color of ["", "   ", undefined, null, 123, {}, []]) {
  const normalized = normalizeProduct({ ...product, color }, extractedAt);
  assert.deepEqual(normalized.map(listing => listing.color), [null], `Color: ${JSON.stringify(color)}`);
}

function withOffer(changes: Record<string, unknown>) {
  return normalizeProduct({ ...product, offers: { ...offer, ...changes } }, extractedAt);
}

const free = { shippingRate: { value: 0, currency: "USD" } };
const paid = { shippingRate: { value: "4.50", currency: "USD" } };
const shippingDestination = { "@type": "DefinedRegion", addressCountry: "US" };

assert.equal(withOffer({})[0]?.shippingCents, null);
assert.equal(withOffer({ shippingDetails: free })[0]?.shippingCents, 0);
assert.equal(withOffer({ shippingDetails: paid })[0]?.shippingCents, 450);
assert.equal(withOffer({ shippingDetails: [free, paid] })[0]?.shippingCents, null);
for (const option of [free, paid]) {
  const shippingDetails = { ...option, shippingDestination };
  assert.equal(withOffer({ shippingDetails })[0]?.shippingCents, null);
}
assert.deepEqual(withOffer({
  shippingDetails: { shippingDestination, shippingRate: { value: "-1" } },
}), []);

const mixed = normalizeProduct({
  ...product,
  color: "  Silver  ",
  offers: [
    { ...offer, shippingDetails: { shippingRate: { value: 0, currency: "USD" } },
      availability: "http://schema.org/OutOfStock", itemCondition: "UsedCondition" },
    null, false, { ...offer, price: -2 }, { ...offer, url: "invalid" },
    { ...offer, price: 25, seller: { name: "Second Shop" },
      shippingDetails: [{ shippingRate: { value: "4.50" } }],
      availability: "Unclear", itemCondition: "https://schema.org/RefurbishedCondition" },
  ],
}, extractedAt);
assert.deepEqual(mixed.map((listing) => [
  listing.retailer, listing.priceCents, listing.shippingCents, listing.inStock, listing.condition,
]), [
  ["Audio Shop", 29, 0, false, "USED"],
  ["Second Shop", 2500, 450, null, "REFURBISHED"],
]);
assert.deepEqual(mixed.map(listing => listing.color), ["Silver", "Silver"]);
assert.equal(mixed[0]?.brand, "Sony");
assert.equal(mixed[0]?.imageUrl, "https://example.com/image.jpg");
assert.equal(withOffer({ itemCondition: "DamagedCondition" })[0]?.condition, "UNKNOWN");
assert.equal(withOffer({ price: 1.05 })[0]?.priceCents, 105);
assert.equal(withOffer({ price: "3.2" })[0]?.priceCents, 320);
assert.equal(withOffer({ price: "0" })[0]?.priceCents, 0);
assert.equal(withOffer({ price: "90071992547409.91" })[0]?.priceCents, Number.MAX_SAFE_INTEGER);

for (const price of [
  undefined, null, false, {}, "", " ", "-1", -0.01, "1.001", 0.005, "1e2",
  "$5", "4.", "1,000", "90071992547409.92", Number.MAX_VALUE, NaN, Infinity,
]) {
  assert.deepEqual(withOffer({ price }), [], String(price));
}

for (const invalid of [
  { seller: undefined }, { seller: { name: " " } }, { url: undefined },
  { url: "ftp://example.com" }, { priceCurrency: "EUR" }, { priceCurrency: undefined },
  { "@type": "AggregateOffer" },
  { shippingDetails: { shippingRate: { value: "-1" } } },
  { shippingDetails: { shippingRate: { value: "2.555" } } },
  { shippingDetails: { shippingRate: { value: 5, currency: "CAD" } } },
]) {
  assert.deepEqual(withOffer(invalid), []);
}

assert.deepEqual(normalizeProduct({ offers: offer }, extractedAt), []);
assert.deepEqual(normalizeProduct({ name: "Headphones" }, extractedAt), []);
assert.deepEqual(normalizeProduct({ ...product, offers: [] }, extractedAt), []);
assert.deepEqual(normalizeProduct(product, "invalid"), []);
console.log("Product normalization tests passed.");
