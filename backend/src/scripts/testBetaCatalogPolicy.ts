/** Catalog policy rules. No database. */
import assert from "node:assert/strict";
import {
  loadPolicy, median, parsePolicy, reviewOffers, selectCatalog, summarize, type CandidateOffer, type CatalogPolicy,
} from "../services/betaCatalogPolicy.js";
import { POLICY_FILE } from "./betaSnapshot.js";

const policy = loadPolicy(POLICY_FILE);
let next = 1;
const offer = (o: Partial<CandidateOffer> = {}): CandidateOffer => ({
  id: String(next++), productId: "1", variantId: "1", retailer: "a", title: "Charizard 4/102", url: `https://a.example/p${next}`, baseUrl: "https://a.example",
  priceCents: 5000, currency: "USD", inStock: true, placeholder: false, condition: "NM", isGraded: false, gradingCompany: null, grade: null,
  listingGame: "POKEMON", listingCategory: "SINGLE", listingNumber: "4/102", game: "POKEMON", category: "SINGLE", name: "Charizard",
  collectorNumber: "4/102", setName: "Base Set", domain: "TCG", rarity: "Holo Rare", edition: null, artworkVariant: null, isPromo: false,
  releaseYear: null, serialNumbered: null, isAutograph: false, isMemorabilia: false, ...o,
});
const only = (o: Partial<CandidateOffer>) => [...reviewOffers([offer(o)]).held.values()][0] ?? null;
const chosen = (offers: CandidateOffer[], p: CatalogPolicy = policy) => selectCatalog(offers, p).cards;
const test = (name: string, run: () => void) => { run(); console.log(`PASS ${name}`); };

test("holds listings with evidence of an error", () => {
  assert.equal(only({ currency: "CAD" }), "NOT_USD");
  assert.equal(only({ priceCents: 0 }), "NO_VALID_PRICE");
  assert.equal(only({ priceCents: null }), "NO_VALID_PRICE");
  assert.equal(only({ placeholder: true }), "PLACEHOLDER_PRICE");
  assert.equal(only({ url: "https://a.example.evil.test/p" }), "OUTSIDE_STORE_SITE");
  assert.equal(only({ listingNumber: "5/102" }), "IDENTITY_MISMATCH");
  assert.equal(only({ listingGame: "MTG" }), "IDENTITY_MISMATCH");
  assert.equal(only({ title: "Charizard Elite Trainer Box" }), "SINGLE_LABEL_ON_SEALED");
  assert.equal(only({ title: "Charizard 4/102 PSA 10" }), "GRADED_AS_RAW");
  assert.equal(only({ category: "SEALED", listingCategory: "SEALED", title: "The Last Roundup - Her Lips are Sealed (C) - BP02-C39" }), "SEALED_LABEL_ON_SINGLE");
});
test("keeps legitimate listings, cheap ones included", () => {
  assert.equal(only({}), null);
  assert.equal(only({ priceCents: 1 }), null);
  assert.equal(only({ listingNumber: "004/102" }), null);
  assert.equal(only({ title: "Charizard PSA 10", isGraded: true, gradingCompany: "PSA", grade: "10" }), null);
  assert.equal(only({ category: "SEALED", listingCategory: "SEALED", title: "Pokémon 151 Booster Box" }), null);
});
test("spots a slipped decimal point only when other stores agree", () => {
  const stores = (cents: number[]) => cents.map((priceCents, i) => offer({ retailer: `s${i}`, priceCents }));
  assert.deepEqual([...reviewOffers(stores([5000, 5200, 510000])).held.values()], ["DECIMAL_ERROR"]);
  assert.equal(reviewOffers(stores([5000, 510000])).held.size, 0, "two stores cannot settle it");
  assert.equal(reviewOffers(stores([5000, 5200, 900])).held.size, 0, "a bargain is not an error");
  assert.equal(reviewOffers(stores([5000, 5200, 90000])).held.size, 0, "dear is not an error either");
});
test("counts an identical repeat once", () => {
  const same = { url: "https://a.example/same" };
  assert.deepEqual([...reviewOffers([offer(same), offer(same), offer({ ...same, condition: "LP" })]).held.values()], ["DUPLICATE_OFFER"]);
});
test("reference price is a median, one vote per store", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2]), 1.5);
  const [card] = chosen([offer({ retailer: "a", priceCents: 3000 }), offer({ retailer: "b", priceCents: 3200 }), offer({ retailer: "c", priceCents: 90000 })]);
  assert.equal(card!.referenceCents, 3200);
  assert.equal(chosen([offer({ retailer: "a", priceCents: 1000 }), offer({ retailer: "b", priceCents: 1100 }), offer({ retailer: "c", priceCents: 90000 })]).length, 0,
    "one high listing does not make a $10 card premium");
});
test("ignores inflated sold-out and unsupported prices", () => {
  assert.equal(chosen([offer({ priceCents: 900 }), offer({ retailer: "b", priceCents: 99000, inStock: false })]).length, 0);
  assert.equal(chosen([offer({ priceCents: 900 }), offer({ condition: "LP", priceCents: 90000 })]).length, 0);
  assert.equal(chosen([offer({ priceCents: 900 }), offer({ isGraded: true, gradingCompany: "PSA", grade: "10", priceCents: 90000 })]).length, 1,
    "a graded copy is its own item");
});
test("a premium card keeps every offer, below the threshold too", () => {
  const [card] = chosen([offer({ priceCents: 5000 }), offer({ retailer: "b", priceCents: 4000 }), offer({ condition: "HP", priceCents: 1200 })]);
  assert.equal(card!.offers.length, 3);
  assert.equal(card!.comparableRetailers, 2);
  assert.equal(card!.comparableOffers, 2);
});
test("different printings, conditions and grades are never comparable", () => {
  for (const other of [{ variantId: "2" }, { condition: "LP" }, { isGraded: true, gradingCompany: "PSA", grade: "9" }]) {
    assert.equal(chosen([offer(), offer({ retailer: "b", ...other })])[0]!.comparableRetailers, 0);
  }
});
test("rarity comes from metadata, never from price", () => {
  assert.ok(!chosen([offer({ priceCents: 900000, rarity: null })])[0]!.signals.includes("rarity"));
  assert.ok(!chosen([offer({ priceCents: 900000, rarity: "Common" })])[0]!.signals.includes("rarity"));
  assert.ok(chosen([offer({ rarity: "Secret Rare" })])[0]!.signals.includes("rarity"));
});
test("modes, games and categories change the selection", () => {
  const cards = [offer(), offer({ productId: "2", variantId: "2", priceCents: 300 }), offer({ productId: "3", variantId: "3", priceCents: 300 }),
    offer({ productId: "3", variantId: "3", priceCents: 400, retailer: "b" }), offer({ productId: "4", variantId: "4", game: "MTG", listingGame: "MTG" })];
  const pick = (patch: Partial<CatalogPolicy>) => chosen(cards, { ...policy, ...patch }).map(c => c.productId).sort().join();
  assert.equal(pick({}), "1,4");
  assert.equal(pick({ mode: "COMPARISON_FIRST" }), "1,3,4");
  assert.equal(pick({ mode: "BROAD_CATALOG" }), "1,2,3,4");
  assert.equal(pick({ games: ["MTG"] }), "4");
  assert.equal(pick({ categories: ["SEALED"] }), "");
  assert.equal(pick({ minimumReferencePriceCents: 100 }), "1,2,3,4");
});
test("storage keeps the highest priority cards", () => {
  const cards = [offer(), offer({ productId: "2", variantId: "2" }), offer({ productId: "2", variantId: "2", retailer: "b" })];
  const s = { ...policy.storage, baseBytes: 1000, bytesPerCard: 100, bytesPerOffer: 100, preferredBytes: 1350 };
  const small = selectCatalog(cards, { ...policy, storage: s });
  assert.deepEqual(small.cards.map(c => c.productId), ["2"], "the comparable card goes first");
  assert.equal(small.leftOutForStorage, 1);
  assert.ok(small.estimatedBytes <= 1350);
});
test("summary adds up", () => {
  const s = summarize(selectCatalog([offer(), offer({ retailer: "b" }), offer({ currency: "CAD" })], policy), policy);
  assert.deepEqual([s.cards, s.offers, s.comparableCards, s.heldForReview.NOT_USD], [1, 2, 1, 1]);
  assert.deepEqual(s.priceBands["$50-$99.99"], { cards: 1, offers: 2 });
});
test("a mistake in the file is refused", () => {
  assert.throws(() => parsePolicy({ ...policy, mode: "EVERYTHING" }), /mode/);
  assert.throws(() => parsePolicy({ ...policy, storage: { ...policy.storage, maxBytes: 900_000_000 } }), /maxBytes/);
  assert.throws(() => parsePolicy({ ...policy, typo: 1 }), /typo/);
});
