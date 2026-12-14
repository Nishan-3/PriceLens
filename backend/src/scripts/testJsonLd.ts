import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractJsonLd } from "../extractors/jsonLdExtractor.js";

const fixture = new URL("../../fixtures/sony-wh1000xm5.html", import.meta.url);
const values = extractJsonLd(readFileSync(fixture, "utf8"));
assert.equal(values.length, 1);
const product = values[0];
assert(product && typeof product === "object");
assert("@type" in product && product["@type"] === "Product");
assert("name" in product && product.name === "Sony WH-1000XM5");

assert.deepEqual(extractJsonLd("<script type='application/json'>{}</script>"), []);
assert.deepEqual(extractJsonLd(`
  <script type="application/ld+json">{"id":1}</script>
  <main>
    <script type="application/ld+json">{broken}</script>
    <section><script type="application/ld+json">[2,3]</script></section>
  </main>
  <script type="application/ld+json">null</script>
`), [{ id: 1 }, [2, 3], null]);

console.log(JSON.stringify(values, null, 2));
