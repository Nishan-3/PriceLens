import assert from "node:assert/strict";
import { evaluateOfferShipping, type RetailerShippingPolicy } from "../services/shippingPolicyService.js";

const verifiedAt = "2026-12-18T00:00:00.000Z";

const basePolicy: RetailerShippingPolicy = {
  retailerId: "15",
  countryCode: "US",
  currency: "USD",
  policyStatus: "CONDITIONAL_FREE",
  flatRateCents: 499,
  freeShippingThresholdCents: 5000,
  minimumOrderCents: null,
  shippingMethod: "USPS Ground Advantage",
  exceptionsNote: "Sealed booster boxes may require calculated shipping",
  sourceUrl: "https://phatcatzgaming.com/policies/shipping-policy",
  verifiedAt,
};

// 1. Unknown shipping never becomes free ($0).
const missingPolicy = evaluateOfferShipping({
  itemPriceCents: 1200,
  listingShippingCents: null,
  currency: "USD",
  policy: null,
});
assert.equal(missingPolicy.shippingBasis, "UNKNOWN");
assert.equal(missingPolicy.shippingCents, null);
assert.equal(missingPolicy.exactDeliveredPriceCents, null);
assert.equal(missingPolicy.estimatedDeliveredPriceCents, null);

// 2. Conditional free shipping: below threshold -> flat estimate; at/above -> free estimate (still not EXACT).
const belowThreshold = evaluateOfferShipping({
  itemPriceCents: 1200,
  listingShippingCents: null,
  currency: "USD",
  policy: basePolicy,
});
assert.equal(belowThreshold.shippingBasis, "ESTIMATED");
assert.equal(belowThreshold.shippingCents, 499);
assert.equal(belowThreshold.exactDeliveredPriceCents, null);
assert.equal(belowThreshold.estimatedDeliveredPriceCents, 1699);
assert.equal(belowThreshold.freeShippingApplied, false);

const aboveThreshold = evaluateOfferShipping({
  itemPriceCents: 5000,
  listingShippingCents: null,
  currency: "USD",
  policy: basePolicy,
});
assert.equal(aboveThreshold.shippingBasis, "ESTIMATED");
assert.equal(aboveThreshold.shippingCents, 0);
assert.equal(aboveThreshold.exactDeliveredPriceCents, null);
assert.equal(aboveThreshold.estimatedDeliveredPriceCents, 5000);
assert.equal(aboveThreshold.freeShippingApplied, true);

// 3. Multi-item order subtotal unlocks free shipping threshold for a $12 single.
const multiItemOrder = evaluateOfferShipping({
  itemPriceCents: 1200,
  listingShippingCents: null,
  currency: "USD",
  orderSubtotalCents: 6500,
  policy: basePolicy,
});
assert.equal(multiItemOrder.shippingBasis, "ESTIMATED");
assert.equal(multiItemOrder.shippingCents, 0);
assert.equal(multiItemOrder.estimatedDeliveredPriceCents, 1200);
assert.equal(multiItemOrder.freeShippingApplied, true);

// 4. Geographic and currency restrictions return UNSUPPORTED.
const wrongCountry = evaluateOfferShipping({
  itemPriceCents: 1200,
  listingShippingCents: null,
  currency: "USD",
  destinationCountry: "CA",
  policy: basePolicy,
});
assert.equal(wrongCountry.shippingBasis, "UNSUPPORTED");
assert.equal(wrongCountry.estimatedDeliveredPriceCents, null);

const wrongCurrency = evaluateOfferShipping({
  itemPriceCents: 1200,
  listingShippingCents: null,
  currency: "CAD",
  policy: basePolicy,
});
assert.equal(wrongCurrency.shippingBasis, "UNSUPPORTED");

// 5. Minimum order requirement enforced.
const minOrderPolicy: RetailerShippingPolicy = {
  ...basePolicy,
  policyStatus: "EXACT_FLAT",
  freeShippingThresholdCents: null,
  minimumOrderCents: 1000,
};
const belowMin = evaluateOfferShipping({
  itemPriceCents: 500,
  listingShippingCents: null,
  currency: "USD",
  policy: minOrderPolicy,
});
assert.equal(belowMin.shippingBasis, "MINIMUM_NOT_MET");
assert.equal(belowMin.shippingCents, null);

// 6. Listing-level exact shipping overrides policy estimates.
const exactOverride = evaluateOfferShipping({
  itemPriceCents: 1200,
  listingShippingCents: 299,
  currency: "USD",
  policy: basePolicy,
});
assert.equal(exactOverride.shippingBasis, "EXACT");
assert.equal(exactOverride.shippingCents, 299);
assert.equal(exactOverride.exactDeliveredPriceCents, 1499);
assert.equal(exactOverride.estimatedDeliveredPriceCents, 1499);

// 7. Safe integer overflow guard.
const overflow = evaluateOfferShipping({
  itemPriceCents: Number.MAX_SAFE_INTEGER,
  listingShippingCents: 1,
  currency: "USD",
  policy: basePolicy,
});
assert.equal(overflow.exactDeliveredPriceCents, null);

console.log("Shipping policy intelligence tests passed.");
