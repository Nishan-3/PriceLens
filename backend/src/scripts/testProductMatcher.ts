import assert from "node:assert/strict";
import { matchProducts, type ProductMatchDecision, type ProductMatchReason } from "../services/productMatcher.js";
import type { ProductListing } from "../types/productListing.js";

const base: ProductListing = {
  title: "Sony WH-1000XM5",
  brand: "Sony",
  model: "WH-1000XM5",
  color: "Black",
  condition: "NEW",
  priceCents: 29500,
  currency: "USD",
  shippingCents: 0,
  retailer: "Store A",
  inStock: true,
  url: "https://example.com/a",
  imageUrl: null,
  extractedAt: "2026-12-15T10:00:00Z",
};

function check(
  changes: Partial<ProductListing>,
  decision: ProductMatchDecision,
  reasons: ProductMatchReason[] = [],
  reference: ProductListing = base,
) {
  const candidate = { ...reference, ...changes };
  const snapshot = structuredClone([reference, candidate]);
  const expected = { decision, reasons };
  assert.deepEqual(matchProducts(reference, candidate), expected);
  assert.deepEqual(matchProducts(candidate, reference), expected);
  assert.deepEqual([reference, candidate], snapshot);
}

check({}, "MATCH");
check({ brand: "SONY", model: "wh-1000xm5", color: "black" }, "MATCH");
check({ brand: " Sony ", model: " WH 1000 XM5 ", color: " Black " }, "MATCH");
check({ model: "WH1000XM5" }, "MATCH");
check({ model: "WH-1000XM4" }, "NO_MATCH", ["MODEL_MISMATCH"]);
const black = { ...base, model: "WH1000XM5/B" };
check({ model: "WH-1000XM5/b" }, "MATCH", [], black);
check({ model: "WH1000XM5/S" }, "NO_MATCH", ["MODEL_MISMATCH"], black);
check({ model: "WH1000XM5B" }, "NO_MATCH", ["MODEL_MISMATCH"], black);
for (const hyphen of ["\u2010", "\u2011"]) {
  check({ model: "WH" + hyphen + "1000XM5/B" }, "MATCH", [], black);
  check({ model: "AB" + hyphen + "12" }, "MATCH", [], { ...base, model: "AB-12" });
  check({ model: hyphen + " - " }, "UNCERTAIN", ["MISSING_MODEL"]);
}
check({ brand: "  Acme\t  Audio ", color: " MIDNIGHT  \nBlue " }, "MATCH", [],
  { ...base, brand: "ACME Audio", color: "Midnight Blue" });
check({ model: "A-B12" }, "NO_MATCH", ["MODEL_MISMATCH"], { ...base, model: "AB-12" });
check({ model: "AB12" }, "NO_MATCH", ["MODEL_MISMATCH"], { ...base, model: "AB 12" });
check({ model: "WH1000XM5" }, "NO_MATCH", ["MODEL_MISMATCH"], { ...base, brand: "Other" });
check({ model: "WH10-00XM5" }, "NO_MATCH", ["MODEL_MISMATCH"]);
check({ model: "WH-1000XM5/S" }, "NO_MATCH", ["MODEL_MISMATCH"], black);
check({ model: "  " }, "UNCERTAIN", ["MISSING_MODEL"]);
check({ model: "" }, "UNCERTAIN", ["MISSING_MODEL"]);
check({ brand: "Bose" }, "NO_MATCH", ["BRAND_MISMATCH"]);
check({ color: "Silver" }, "NO_MATCH", ["COLOR_MISMATCH"]);
check({ condition: "USED" }, "NO_MATCH", ["CONDITION_MISMATCH"]);

check({ brand: null }, "UNCERTAIN", ["MISSING_BRAND"]);
check({ brand: "  " }, "UNCERTAIN", ["MISSING_BRAND"]);
check({ model: null }, "UNCERTAIN", ["MISSING_MODEL"]);
check({ model: " -- - " }, "UNCERTAIN", ["MISSING_MODEL"]);
check({ color: null }, "UNCERTAIN", ["MISSING_COLOR"]);
check({ condition: "UNKNOWN" }, "UNCERTAIN", ["UNKNOWN_CONDITION"]);
check({}, "UNCERTAIN", ["MISSING_BRAND", "MISSING_MODEL", "MISSING_COLOR", "UNKNOWN_CONDITION"],
  { ...base, brand: null, model: null, color: null, condition: "UNKNOWN" });

check({ brand: "Bose", model: "QC45", color: "White", condition: "REFURBISHED" },
  "NO_MATCH", ["BRAND_MISMATCH", "MODEL_MISMATCH", "COLOR_MISMATCH", "CONDITION_MISMATCH"]);
check({ brand: null, model: "WH1000XM4", color: null, condition: "USED" },
  "NO_MATCH", ["MISSING_BRAND", "MODEL_MISMATCH", "MISSING_COLOR", "CONDITION_MISMATCH"]);

check({ priceCents: 100 }, "MATCH");
check({ retailer: "Store B" }, "MATCH");
check({
  title: "Different title", shippingCents: null, currency: "EUR", inStock: false,
  url: "https://example.com/b", imageUrl: "https://example.com/b.jpg",
  extractedAt: "2026-12-16T10:00:00Z",
}, "MATCH");

console.log("Product matcher tests passed.");
