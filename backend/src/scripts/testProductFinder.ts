import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractJsonLd } from "../extractors/jsonLdExtractor.js";
import { findProducts } from "../extractors/productFinder.js";

const fixture = new URL("../../fixtures/sony-wh1000xm5.html", import.meta.url);
const values = extractJsonLd(readFileSync(fixture, "utf8"));
const sony = findProducts(values);
assert.equal(sony.length, 1);
assert.equal(sony[0]?.name, "Sony WH-1000XM5");
assert.strictEqual(sony[0], values[0]);

const first = { "@type": "Product", name: "First" };
const second = { "@type": ["Thing", "Product"], name: "Second" };
const third = { "@type": "Product", name: "Third" };
const fourth = { "@type": "Product", name: "Fourth" };
const products = findProducts([
  first,
  { "@graph": [
    { "@type": "Organization" },
    [[second]],
    { "@graph": { "@graph": [null, third] } },
  ] },
  fourth,
]);

assert.equal(products.length, 4);
assert.strictEqual(products[0], first);
assert.strictEqual(products[1], second);
assert.strictEqual(products[2], third);
assert.strictEqual(products[3], fourth);

assert.deepEqual(findProducts([]), []);
assert.deepEqual(findProducts([
  null, undefined, false, 42, "Product", {},
  { "@type": "ProductGroup" },
  { "@type": ["Offer", "Thing"] },
  { "@type": null },
  { "@type": { name: "Product" } },
  { "@graph": 123 },
]), []);

console.log("Product finder tests passed.");
