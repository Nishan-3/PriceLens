// Response contracts from backend/docs/API.md ("Frontend response contracts").
// IDs are decimal strings (64-bit); money is integer cents or null.

export type Cents = number | null;

export type CollectibleDomain = "TCG" | "SPORTS" | "NON_SPORTS";
export type ProductCategory = "SINGLE" | "SEALED";

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface CurrencyPrice {
  currency: string;
  lowestInStockPriceCents: Cents;
  highestInStockPriceCents: Cents;
  inStockOfferCount: number;
  retailerCount: number;
}

export interface CardSummary {
  id: string;
  collectibleDomain: CollectibleDomain;
  game: string;
  category: ProductCategory;
  name: string;
  setCode: string | null;
  setName: string | null;
  collectorNumber: string | null;
  rarity: string | null;
  series: string | null;
  edition: string | null;
  artworkVariant: string | null;
  isPromo: boolean;
  imageUrl: string | null;
  sport: string | null;
  league: string | null;
  playerName: string | null;
  team: string | null;
  releaseYear: number | null;
  parallelName: string | null;
  serialNumbered: string | null;
  isRookie: boolean;
  isAutograph: boolean;
  isMemorabilia: boolean;
  packCount: number | null;
  cardsPerPack: number | null;
  variantCount: number;
  activeOfferCount: number;
  inStockOfferCount: number;
  retailerCount: number;
  lowestInStockPriceCents: Cents;
  lowestInStockCurrency: string | null;
  priceByCurrency: CurrencyPrice[];
  createdAt: string;
  updatedAt: string;
}

export interface VariantSummary {
  variantId: string;
  productId: string;
  language: string | null;
  finish: string | null;
  imageUrl: string | null;
  activeOfferCount: number;
  inStockOfferCount: number;
  retailerCount: number;
  lowestInStockPriceCents: Cents;
  lowestInStockCurrency: string | null;
  priceByCurrency: CurrencyPrice[];
  createdAt: string;
  updatedAt: string;
}

export type CardDetail = CardSummary & { variants: VariantSummary[] };

export interface Suggestion {
  text: string;
  normalizedText: string;
  sampleProductId: string;
  collectibleDomain: string;
  game: string;
  itemCount: number;
  matchType: "EXACT" | "PREFIX" | "CONTAINS" | "FUZZY";
  similarity: number;
}

export interface Suggestions {
  query: string;
  normalizedQuery: string;
  didYouMean: string | null;
  suggestions: Suggestion[];
}

export interface CatalogStats {
  totalItems: number;
  totalVariants: number;
  registeredRetailers: number;
  stockedRetailers: number;
  activeListings: number;
  inStockListings: number;
  domains: { domain: string; itemCount: number }[];
  games: { domain: string; game: string; itemCount: number }[];
  retailers: { id: string; name: string; slug: string }[];
}

export interface RetailerRef {
  id: string;
  name: string;
  slug: string;
}

export type ShippingBasis = "EXACT" | "ESTIMATED" | "UNKNOWN" | "UNSUPPORTED" | "MINIMUM_NOT_MET";

export interface Offer {
  listingId: string;
  variantId: string;
  retailer: RetailerRef;
  offerKey: string;
  title: string;
  productUrl: string;
  imageUrl: string | null;
  currency: string;
  itemPriceCents: Cents;
  shippingCents: Cents;
  shippingStatus: "KNOWN" | "UNKNOWN";
  shippingBasis: ShippingBasis;
  deliveredPriceCents: Cents;
  estimatedShippingCents: Cents;
  estimatedDeliveredPriceCents: Cents;
  shippingPolicySourceUrl: string | null;
  shippingPolicyVerifiedAt: string | null;
  inStock: boolean | null;
  availableQuantity: number | null;
  language: string | null;
  finish: string | null;
  edition: string | null;
  isGraded: boolean;
  condition: string | null;
  gradingCompany: string | null;
  grade: string | null;
  certNumber: string | null;
  freshness: {
    observedAt: string;
    lastCheckedAt: string | null;
    lastSeenAt: string;
    ageSeconds: number;
    isFresh: boolean;
    freshnessPolicyHours: number;
  };
  eligibility: {
    eligibleForItemComparison: boolean;
    eligibleForDeliveredComparison: boolean;
    exclusionReasons: string[];
  };
}

export interface GroupCompatibility {
  variantId: string;
  language: string | null;
  finish: string | null;
  edition: string | null;
  artworkVariant: string | null;
  series: string | null;
  rarity: string | null;
  isGraded: boolean;
  condition: string | null;
  gradingCompany: string | null;
  grade: string | null;
  currency: string;
}

export type ComparisonBasis = "DELIVERED" | "ITEM" | "NONE";

export interface OfferGroup {
  groupKey: string;
  compatibility: GroupCompatibility;
  comparisonBasis: ComparisonBasis;
  summary: {
    availableOfferCount: number;
    deliveredComparableCount: number;
    excludedOfferCount: number;
    retailerCount: number;
    lowestItemPriceCents: Cents;
    highestItemPriceCents: Cents;
    lowestDeliveredPriceCents: Cents;
    cheapestItemRetailer: RetailerRef | null;
    cheapestDeliveredRetailer: RetailerRef | null;
  };
  offers: Offer[];
  deliveredOffers: Offer[];
  excludedOffers: Offer[];
}

export interface OffersComparison {
  card: CardSummary;
  freshnessPolicyHours: number;
  summary: {
    totalActiveCandidates: number;
    comparableGroupCount: number;
    totalGroupCount: number;
    availableOfferCount: number;
    deliveredComparableCount: number;
    excludedOfferCount: number;
    lowestItemPriceCents: Cents;
    lowestItemCurrency: string | null;
    lowestDeliveredPriceCents: Cents;
    lowestDeliveredCurrency: string | null;
  };
  groups: OfferGroup[];
}

export interface HistoryObservation {
  observationId: string;
  listingId: string;
  scrapeJobId: string;
  retailerId: string;
  retailerName: string;
  retailerSlug: string;
  variantId: string;
  language: string | null;
  finish: string | null;
  cardCondition: string | null;
  isGraded: boolean;
  gradingCompany: string | null;
  grade: string | null;
  priceCents: Cents;
  shippingCents: Cents;
  deliveredPriceCents: Cents;
  currency: string;
  inStock: boolean | null;
  observedAt: string;
  previousPriceCents: Cents;
  priceDeltaCents: Cents;
  isPriceChange: boolean;
}

export interface PriceHistory {
  card: CardSummary;
  summary: {
    totalObservations: number;
    mixedCurrencies: boolean;
    historicalMinPriceCents: Cents;
    historicalMaxPriceCents: Cents;
    latestObservedPriceCents: Cents;
    latestObservedCurrency: string | null;
    latestObservedAt: string | null;
  };
  observations: HistoryObservation[];
}
