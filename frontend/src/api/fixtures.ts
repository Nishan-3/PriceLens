/**
 * Representative, typed fixtures for isolated development (VITE_USE_MOCKS=true) and tests.
 * Shapes follow backend/src/catalog. Values are illustrative, NOT live prices.
 */
import type { CatalogItem, CatalogSummary, GroupCompatibility, ItemDetail, Offer, OfferGroup, Suggestions } from "./types";

export const FIXTURE_NOW = Date.parse("2026-12-19T12:00:00.000Z");
const iso = (hoursAgo: number) => new Date(FIXTURE_NOW - hoursAgo * 3_600_000).toISOString();

export function makeItem(over: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id: "152168",
    kind: "CARD",
    domain: "TCG",
    game: "POKEMON",
    category: "SINGLE",
    name: "Lapras",
    setName: "Fossil",
    setCode: "FO",
    number: "10/62",
    rarity: "Holo Rare",
    edition: "Unlimited",
    artwork: null,
    note: null,
    year: null,
    isPromo: false,
    imageUrl: null,
    storeCount: 4,
    storeName: null,
    price: { cents: 1450, currency: "USD", observedAt: iso(2), isCurrent: true, inStockStores: 3 },
    ...over,
  };
}

const recorded = (cents: number, hoursAgo: number, currency = "USD"): CatalogItem["price"] => ({
  cents,
  currency,
  observedAt: iso(hoursAgo),
  isCurrent: false,
  inStockStores: 0,
});

export const ITEMS: CatalogItem[] = [
  makeItem(),
  makeItem({ id: "122809", name: "Charizard Spirit Link", setCode: "XY", setName: "Evolutions", number: "75/108", rarity: "Uncommon", edition: null, storeCount: 3, price: recorded(25, 96) }),
  makeItem({ id: "900000000000000001", name: "Black Lotus", game: "MTG", setCode: "LEB", setName: "Beta", number: "232", rarity: "Rare", edition: null, storeCount: 0, price: null }),
  makeItem({ id: "77", name: "Scarlet & Violet Booster Box", category: "SEALED", setCode: "SVI", setName: "Scarlet & Violet", number: null, rarity: null, edition: null, storeCount: 2, price: recorded(12999, 120) }),
  makeItem({ id: "s501", kind: "STORE_ITEM", domain: "SPORTS", game: "BASEBALL", name: "1989 Upper Deck Ken Griffey Jr. #1", setName: null, setCode: null, number: null, rarity: null, edition: null, storeCount: 1, storeName: "Dapper Games", price: recorded(8999, 200) }),
];

export const SUMMARY: CatalogSummary = {
  builtAt: iso(1),
  products: 1234567,
  cards: 234567,
  storeItems: 1000000,
  listings: 7654321,
  stores: 123,
  multiStoreCards: 4321,
  comparableCards: 3210,
  games: [
    { domain: "TCG", game: "POKEMON", products: 30000, sealed: 400 },
    { domain: "TCG", game: "MTG", products: 80000, sealed: 900 },
    { domain: "SPORTS", game: "BASEBALL", products: 5000, sealed: 10 },
    { domain: "TCG", game: "UNKNOWN", products: 700, sealed: 0 },
  ],
  shelves: [
    { game: "POKEMON", items: [makeItem({ id: "1", name: "Pikachu" }), makeItem({ id: "2", name: "Eevee" }), makeItem({ id: "3", name: "Mew" }), makeItem()] },
    { game: "MTG", items: [makeItem({ id: "4", game: "MTG", name: "Sol Ring", setName: "Commander", number: "1", price: recorded(150, 96) })] },
  ],
  inStock: [makeItem({ id: "5", name: "Snorlax" })],
  valuable: [makeItem({ id: "6", name: "Mewtwo Star", rarity: "Ultra Rare", price: recorded(579600, 90) })],
};

export function makeSuggestions(q: string): Suggestions {
  const lower = q.toLowerCase();
  const pool = [
    { text: "Charizard", game: "POKEMON", itemCount: 67 },
    { text: "Charizard ex", game: "POKEMON", itemCount: 12 },
    { text: "Lapras", game: "POKEMON", itemCount: 9 },
    { text: "Black Lotus", game: "MTG", itemCount: 3 },
  ];
  const hits = pool.filter(p => p.text.toLowerCase().includes(lower));
  return {
    query: q,
    didYouMean: lower === "charzard" ? "Charizard" : null,
    suggestions: lower === "charzard" ? pool.slice(0, 2) : hits,
  };
}

const RETAILERS = {
  a: { id: "8", name: "Dapper Games", slug: "dapper-games" },
  b: { id: "181", name: "Dragon Egg Games", slug: "dragon-egg-games" },
  c: { id: "42", name: "Anubis Games", slug: "anubis-games-and-hobby" },
  e: { id: "61", name: "Northside Cards", slug: "northside-cards" },
  d: { id: "55", name: "Baxter's Cards", slug: "baxters" },
};

let listingSeq = 5000;
export function makeOffer(over: Partial<Offer> & { hoursAgo?: number } = {}): Offer {
  const { hoursAgo = 2, ...rest } = over;
  const fresh = hoursAgo <= 24;
  listingSeq++;
  return {
    listingId: String(listingSeq),
    variantId: "201783",
    retailer: RETAILERS.a,
    offerKey: `shopify:${listingSeq}`,
    title: "Lapras (10/62) [Fossil Unlimited]",
    productUrl: `https://www.example-retailer.com/products/lapras-${listingSeq}`,
    imageUrl: null,
    currency: "USD",
    itemPriceCents: 3375,
    shippingCents: null,
    shippingStatus: "UNKNOWN",
    shippingBasis: "UNKNOWN",
    deliveredPriceCents: null,
    estimatedShippingCents: null,
    estimatedDeliveredPriceCents: null,
    shippingPolicySourceUrl: null,
    shippingPolicyVerifiedAt: null,
    inStock: true,
    availableQuantity: null,
    language: "English",
    finish: "Holofoil",
    edition: "Unlimited",
    isGraded: false,
    condition: "NM",
    gradingCompany: null,
    grade: null,
    certNumber: null,
    freshness: {
      observedAt: iso(hoursAgo),
      lastCheckedAt: iso(hoursAgo),
      lastSeenAt: iso(hoursAgo),
      ageSeconds: hoursAgo * 3600,
      isFresh: fresh,
      freshnessPolicyHours: 24,
    },
    eligibility: {
      eligibleForItemComparison: fresh,
      eligibleForDeliveredComparison: false,
      exclusionReasons: fresh ? ["UNKNOWN_SHIPPING"] : ["STALE_OBSERVATION", "UNKNOWN_SHIPPING"],
    },
    ...rest,
  };
}

export function compat(over: Partial<GroupCompatibility> = {}): GroupCompatibility {
  return {
    variantId: "201783",
    language: "English",
    finish: "Holofoil",
    edition: "Unlimited",
    artworkVariant: null,
    series: null,
    rarity: "Holo Rare",
    isGraded: false,
    condition: "NM",
    gradingCompany: null,
    grade: null,
    currency: "USD",
    ...over,
  };
}

export function makeGroup(c: GroupCompatibility, offers: Offer[], excluded: Offer[], basis: OfferGroup["comparisonBasis"]): OfferGroup {
  const priced = offers.filter(o => o.itemPriceCents !== null);
  const lowest = priced.reduce<Offer | null>((m, o) => (m && m.itemPriceCents! <= o.itemPriceCents! ? m : o), null);
  const delivered = offers.filter(o => o.deliveredPriceCents !== null);
  const lowestDelivered = delivered.reduce<Offer | null>((m, o) => (m && m.deliveredPriceCents! <= o.deliveredPriceCents! ? m : o), null);
  return {
    groupKey: JSON.stringify(c),
    compatibility: c,
    comparisonBasis: basis,
    summary: {
      availableOfferCount: offers.length,
      deliveredComparableCount: delivered.length,
      excludedOfferCount: excluded.length,
      retailerCount: new Set(offers.map(o => o.retailer.id)).size,
      lowestItemPriceCents: lowest?.itemPriceCents ?? null,
      highestItemPriceCents: priced.length ? Math.max(...priced.map(o => o.itemPriceCents!)) : null,
      lowestDeliveredPriceCents: lowestDelivered?.deliveredPriceCents ?? null,
      cheapestItemRetailer: lowest?.retailer ?? null,
      cheapestDeliveredRetailer: lowestDelivered?.retailer ?? null,
    },
    offers,
    deliveredOffers: delivered,
    excludedOffers: excluded,
  };
}

/** NM group: ITEM basis (one offer has unknown shipping), a stale cheaper offer, and an out-of-stock one. */
export function nmItemGroup(): OfferGroup {
  return makeGroup(
    compat(),
    [
      makeOffer({ retailer: RETAILERS.a, itemPriceCents: 4800 }),
      makeOffer({
        retailer: RETAILERS.c,
        itemPriceCents: 5100,
        shippingStatus: "KNOWN",
        shippingBasis: "EXACT",
        shippingCents: 0,
        deliveredPriceCents: 5100,
        eligibility: { eligibleForItemComparison: true, eligibleForDeliveredComparison: true, exclusionReasons: [] },
      }),
      makeOffer({
        retailer: RETAILERS.d,
        itemPriceCents: 5300,
        shippingStatus: "KNOWN",
        shippingBasis: "ESTIMATED",
        estimatedShippingCents: 499,
        estimatedDeliveredPriceCents: 5799,
        eligibility: { eligibleForItemComparison: true, eligibleForDeliveredComparison: false, exclusionReasons: [] },
      }),
    ],
    [
      makeOffer({ retailer: RETAILERS.b, itemPriceCents: 1999, hoursAgo: 60 }),
      makeOffer({
        retailer: RETAILERS.e,
        itemPriceCents: 2500,
        inStock: false,
        eligibility: { eligibleForItemComparison: false, eligibleForDeliveredComparison: false, exclusionReasons: ["OUT_OF_STOCK", "UNKNOWN_SHIPPING"] },
      }),
    ],
    "ITEM",
  );
}

/** LP group: DELIVERED basis, every offer has exact shipping. */
export function lpDeliveredGroup(): OfferGroup {
  const exact = (retailer: Offer["retailer"], item: number, ship: number) =>
    makeOffer({
      retailer,
      condition: "LP",
      itemPriceCents: item,
      shippingStatus: "KNOWN",
      shippingBasis: "EXACT",
      shippingCents: ship,
      deliveredPriceCents: item + ship,
      eligibility: { eligibleForItemComparison: true, eligibleForDeliveredComparison: true, exclusionReasons: [] },
    });
  // Backend sorts DELIVERED groups by delivered price: 4325+0 < 4100+399.
  return makeGroup(compat({ condition: "LP" }), [exact(RETAILERS.c, 4325, 0), exact(RETAILERS.a, 4100, 399)], [], "DELIVERED");
}

/** HP group: single retailer, plus unsupported/minimum shipping cases. */
export function hpSingleRetailerGroup(): OfferGroup {
  return makeGroup(
    compat({ condition: "HP" }),
    [
      makeOffer({
        retailer: RETAILERS.d,
        condition: "HP",
        itemPriceCents: 2900,
        shippingStatus: "UNKNOWN",
        shippingBasis: "MINIMUM_NOT_MET",
      }),
      makeOffer({
        retailer: RETAILERS.d,
        condition: "HP",
        itemPriceCents: 3100,
        shippingStatus: "UNKNOWN",
        shippingBasis: "UNSUPPORTED",
      }),
    ],
    [],
    "ITEM",
  );
}

/** Japanese printing, graded PSA 10: different variant, must never be ranked with the English groups. */
export function japaneseGradedGroup(): OfferGroup {
  const c = compat({ variantId: "201999", language: "Japanese", finish: "Holofoil", edition: null, isGraded: true, condition: null, gradingCompany: "PSA", grade: "10" });
  return makeGroup(
    c,
    [
      makeOffer({ retailer: RETAILERS.c, variantId: "201999", language: "Japanese", isGraded: true, condition: null, gradingCompany: "PSA", grade: "10", itemPriceCents: 999 }),
    ],
    [],
    "ITEM",
  );
}

/** A group where every offer is stale: no recommendation is possible. */
export function allStaleGroup(): OfferGroup {
  return makeGroup(compat({ condition: "MP" }), [], [makeOffer({ condition: "MP", itemPriceCents: 900, hoursAgo: 72 })], "NONE");
}

export function makeDetail(groups?: OfferGroup[], over: Partial<CatalogItem> = {}): ItemDetail {
  return {
    item: makeItem(over),
    groups: groups ?? [japaneseGradedGroup(), hpSingleRetailerGroup(), nmItemGroup(), lpDeliveredGroup(), allStaleGroup()],
  };
}
