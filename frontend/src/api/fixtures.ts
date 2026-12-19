/**
 * Representative, typed fixtures for isolated development (VITE_USE_MOCKS=true) and tests.
 * Shapes follow backend/docs/API.md. Values are illustrative, NOT live prices.
 */
import type {
  CardDetail,
  CardSummary,
  CatalogStats,
  GroupCompatibility,
  HistoryObservation,
  Offer,
  OfferGroup,
  OffersComparison,
  Suggestions,
} from "./types";

export const FIXTURE_NOW = Date.parse("2026-12-19T12:00:00.000Z");
const iso = (hoursAgo: number) => new Date(FIXTURE_NOW - hoursAgo * 3_600_000).toISOString();

export function makeCard(over: Partial<CardSummary> = {}): CardSummary {
  return {
    id: "152168",
    collectibleDomain: "TCG",
    game: "POKEMON",
    category: "SINGLE",
    name: "Lapras",
    setCode: "FO",
    setName: "Fossil",
    collectorNumber: "10/62",
    rarity: "Holo Rare",
    series: null,
    edition: "Unlimited",
    artworkVariant: null,
    isPromo: false,
    imageUrl: null,
    sport: null,
    league: null,
    playerName: null,
    team: null,
    releaseYear: null,
    parallelName: null,
    serialNumbered: null,
    isRookie: false,
    isAutograph: false,
    isMemorabilia: false,
    packCount: null,
    cardsPerPack: null,
    variantCount: 2,
    activeOfferCount: 9,
    inStockOfferCount: 6,
    retailerCount: 4,
    lowestInStockPriceCents: 1450,
    lowestInStockCurrency: "USD",
    priceByCurrency: [
      { currency: "USD", lowestInStockPriceCents: 1450, highestInStockPriceCents: 5300, inStockOfferCount: 6, retailerCount: 4 },
    ],
    createdAt: iso(500),
    updatedAt: iso(2),
    ...over,
  };
}

export const CARDS: CardSummary[] = [
  makeCard(),
  makeCard({
    id: "122809",
    name: "Charizard Spirit Link",
    setCode: "XY",
    setName: "Evolutions",
    collectorNumber: "75/108",
    rarity: "Uncommon",
    edition: null,
    lowestInStockPriceCents: 25,
    retailerCount: 3,
  }),
  makeCard({
    id: "9000000000000000001",
    name: "Black Lotus",
    game: "MTG",
    setCode: "LEB",
    setName: "Beta",
    collectorNumber: "232",
    rarity: "Rare",
    edition: null,
    lowestInStockPriceCents: null,
    lowestInStockCurrency: null,
    retailerCount: 0,
    inStockOfferCount: 0,
    priceByCurrency: [],
  }),
  makeCard({
    id: "77",
    name: "Scarlet & Violet Booster Box",
    category: "SEALED",
    setCode: "SVI",
    setName: "Scarlet & Violet",
    collectorNumber: null,
    rarity: null,
    edition: null,
    lowestInStockPriceCents: 12999,
    retailerCount: 2,
  }),
];

export const STATS: CatalogStats = {
  totalItems: 4,
  totalVariants: 6,
  registeredRetailers: 5,
  stockedRetailers: 4,
  activeListings: 20,
  inStockListings: 12,
  domains: [
    { domain: "TCG", itemCount: 4 },
    { domain: "SPORTS", itemCount: 0 },
  ],
  games: [
    { domain: "TCG", game: "POKEMON", itemCount: 3 },
    { domain: "TCG", game: "MTG", itemCount: 1 },
  ],
  retailers: [],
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
    normalizedQuery: lower,
    didYouMean: lower === "charzard" ? "Charizard" : null,
    suggestions: (lower === "charzard" ? pool.slice(0, 2) : hits).map((p, i) => ({
      text: p.text,
      normalizedText: p.text.toLowerCase(),
      sampleProductId: String(1000 + i),
      collectibleDomain: "TCG",
      game: p.game,
      itemCount: p.itemCount,
      matchType: "PREFIX",
      similarity: 1,
    })),
  };
}

const RETAILERS = {
  a: { id: "8", name: "Dapper Games", slug: "dapper-games" },
  b: { id: "181", name: "Dragon Egg Games", slug: "dragon-egg-games" },
  c: { id: "42", name: "Anubis Games", slug: "anubis-games-and-hobby" },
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
        retailer: RETAILERS.b,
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

export function makeOffersComparison(groups?: OfferGroup[]): OffersComparison {
  const g = groups ?? [japaneseGradedGroup(), hpSingleRetailerGroup(), nmItemGroup(), lpDeliveredGroup(), allStaleGroup()];
  return {
    card: makeCard(),
    freshnessPolicyHours: 24,
    summary: {
      totalActiveCandidates: 12,
      comparableGroupCount: g.length,
      totalGroupCount: g.length,
      availableOfferCount: g.reduce((n, x) => n + x.offers.length, 0),
      deliveredComparableCount: 2,
      excludedOfferCount: g.reduce((n, x) => n + x.excludedOffers.length, 0),
      lowestItemPriceCents: 999,
      lowestItemCurrency: "USD",
      lowestDeliveredPriceCents: 4325,
      lowestDeliveredCurrency: "USD",
    },
    groups: g,
  };
}

export function makeCardDetail(over: Partial<CardSummary> = {}): CardDetail {
  return {
    ...makeCard(over),
    variants: [
      {
        variantId: "201783",
        productId: "152168",
        language: "English",
        finish: "Holofoil",
        imageUrl: null,
        activeOfferCount: 8,
        inStockOfferCount: 6,
        retailerCount: 4,
        lowestInStockPriceCents: 1450,
        lowestInStockCurrency: "USD",
        priceByCurrency: [],
        createdAt: iso(500),
        updatedAt: iso(2),
      },
    ],
  };
}

export function makeObservation(over: Partial<HistoryObservation> & { hoursAgo: number }): HistoryObservation {
  const { hoursAgo, ...rest } = over;
  listingSeq++;
  return {
    observationId: String(listingSeq),
    listingId: "6001",
    scrapeJobId: "1",
    retailerId: "8",
    retailerName: "Dapper Games",
    retailerSlug: "dapper-games",
    variantId: "201783",
    language: "English",
    finish: "Holofoil",
    cardCondition: "NM",
    isGraded: false,
    gradingCompany: null,
    grade: null,
    priceCents: 4800,
    shippingCents: null,
    deliveredPriceCents: null,
    currency: "USD",
    inStock: true,
    observedAt: iso(hoursAgo),
    previousPriceCents: null,
    priceDeltaCents: null,
    isPriceChange: false,
    ...rest,
  };
}

export function makeHistory(): HistoryObservation[] {
  return [
    makeObservation({ hoursAgo: 200, priceCents: 5200 }),
    makeObservation({ hoursAgo: 100, priceCents: 4900 }),
    makeObservation({ hoursAgo: 2, priceCents: 4800 }),
    makeObservation({ hoursAgo: 50, listingId: "6002", retailerId: "42", retailerName: "Anubis Games", priceCents: 5100 }),
    // Different condition and different variant: must never appear in the NM chart.
    makeObservation({ hoursAgo: 10, listingId: "6003", cardCondition: "DMG", priceCents: 100 }),
    makeObservation({ hoursAgo: 10, listingId: "6004", variantId: "201999", priceCents: 50 }),
  ];
}
