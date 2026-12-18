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

// 8. Policy verification staleness & contiguous US (excludes AK/HI) checks.
const staleCheck = evaluateOfferShipping({
  itemPriceCents: 6000,
  listingShippingCents: null,
  currency: "USD",
  now: new Date("2027-02-01T00:00:00.000Z"),
  policy: {
    ...basePolicy,
    exceptionsNote: "Contiguous US only (excludes HI/AK)",
  },
});
assert.equal(staleCheck.policyStale, true);

const alaskaExcluded = evaluateOfferShipping({
  itemPriceCents: 6000,
  listingShippingCents: null,
  currency: "USD",
  destinationSubregion: "AK",
  now: new Date("2026-12-19T00:00:00.000Z"),
  policy: {
    ...basePolicy,
    exceptionsNote: "Contiguous US only (excludes HI/AK)",
  },
});
assert.equal(alaskaExcluded.freeShippingApplied, false);
assert.equal(alaskaExcluded.shippingCents, 499);

// 9. Category-aware singles flat rate, singles free threshold, and PWE non-graded guard.
const singlesPolicy: RetailerShippingPolicy = {
  ...basePolicy,
  flatRateCents: 1000,
  freeShippingThresholdCents: 50000,
  exceptionsNote: "[SINGLES_FLAT_CENTS=500] Singles orders < $500 flat $5; Contiguous US only.",
};
const singleOffer = evaluateOfferShipping({
  itemPriceCents: 1200,
  listingShippingCents: null,
  currency: "USD",
  productCategory: "SINGLE",
  isGraded: false,
  policy: singlesPolicy,
});
assert.equal(singleOffer.shippingBasis, "ESTIMATED");
assert.equal(singleOffer.shippingCents, 500);
assert.equal(singleOffer.estimatedDeliveredPriceCents, 1700);

const sealedOffer = evaluateOfferShipping({
  itemPriceCents: 1200,
  listingShippingCents: null,
  currency: "USD",
  productCategory: "SEALED",
  policy: singlesPolicy,
});
assert.equal(sealedOffer.shippingCents, 1000);

const pwePolicy: RetailerShippingPolicy = {
  ...basePolicy,
  flatRateCents: null,
  freeShippingThresholdCents: 8501,
  exceptionsNote: "Singles: $1.29 pwe (under 2oz); [SINGLES_FREE_CENTS=6001] for promo.",
};
const ungradedPwe = evaluateOfferShipping({
  itemPriceCents: 500,
  listingShippingCents: null,
  currency: "USD",
  productCategory: "SINGLE",
  isGraded: false,
  policy: pwePolicy,
});
assert.equal(ungradedPwe.shippingBasis, "ESTIMATED");
assert.equal(ungradedPwe.shippingCents, 129);

const gradedNotPwe = evaluateOfferShipping({
  itemPriceCents: 500,
  listingShippingCents: null,
  currency: "USD",
  productCategory: "SINGLE",
  isGraded: true,
  policy: pwePolicy,
});
assert.equal(gradedNotPwe.shippingBasis, "UNKNOWN");
assert.equal(gradedNotPwe.estimatedDeliveredPriceCents, null);

console.log("Shipping policy intelligence tests passed.");
