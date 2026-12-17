export type CollectibleDomain = "TCG" | "SPORTS" | "NON_SPORTS";
export type ProductCategory = "SINGLE" | "SEALED";
export type CardCondition = "NM" | "LP" | "MP" | "HP" | "DMG" | "SEALED" | "UNKNOWN";
export type GradingCompany = "PSA" | "BGS" | "CGC" | "SGC" | "TAG" | "ACE" | "OTHER";
export type CardSortOption =
  | "available_first"
  | "relevance"
  | "name_asc"
  | "name_desc"
  | "price_asc"
  | "price_desc"
  | "offers_desc"
  | "newest"
  | "id_asc"
  | "id_desc";

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ApiEnvelope<T> {
  success: boolean;
  message?: string;
  data: T;
  pagination?: PaginationMeta;
}

export interface CardCurrencyPriceSummary {
  currency: string;
  lowestInStockPriceCents: number;
  highestInStockPriceCents: number;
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
  imageUrl: string | null;
  variantCount: number;
  activeOfferCount: number;
  inStockOfferCount: number;
  retailerCount: number;
  lowestInStockPriceCents: number | null;
  lowestInStockCurrency: string | null;
  priceByCurrency: CardCurrencyPriceSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface CardVariant {
  variantId: string;
  productId: string;
  language: string | null;
  finish: string | null;
  imageUrl: string | null;
  activeOfferCount: number;
  inStockOfferCount: number;
  retailerCount: number;
  lowestInStockPriceCents: number | null;
  lowestInStockCurrency: string | null;
  priceByCurrency: CardCurrencyPriceSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface CardDetail extends CardSummary {
  variants: CardVariant[];
}

export interface ComparableOffer {
  listingId: string;
  variantId: string;
  retailer: {
    id: string;
    name: string;
    slug: string;
  };
  offerKey: string;
  title: string;
  productUrl: string;
  imageUrl: string | null;
  currency: string;
  itemPriceCents: number | null;
  shippingCents: number | null;
  shippingStatus: "KNOWN" | "UNKNOWN";
  deliveredPriceCents: number | null;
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

export interface ComparisonGroup {
  groupKey: string;
  compatibility: {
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
  };
  comparisonBasis: "DELIVERED" | "ITEM" | "NONE";
  summary: {
    availableOfferCount: number;
    deliveredComparableCount: number;
    excludedOfferCount: number;
    retailerCount: number;
    lowestItemPriceCents: number | null;
    highestItemPriceCents: number | null;
    lowestDeliveredPriceCents: number | null;
    cheapestItemRetailer: { id: string; name: string; slug: string } | null;
    cheapestDeliveredRetailer: { id: string; name: string; slug: string } | null;
  };
  offers: ComparableOffer[];
  deliveredOffers: ComparableOffer[];
  excludedOffers: ComparableOffer[];
}

export interface CardOffersComparison {
  card: CardSummary;
  freshnessPolicyHours: number;
  summary: {
    totalActiveCandidates: number;
    comparableGroupCount: number;
    availableOfferCount: number;
    deliveredComparableCount: number;
    excludedOfferCount: number;
    lowestItemPriceCents: number | null;
    lowestItemCurrency: string | null;
    lowestDeliveredPriceCents: number | null;
    lowestDeliveredCurrency: string | null;
  };
  groups: ComparisonGroup[];
}

export interface CardPriceObservation {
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
  priceCents: number;
  shippingCents: number | null;
  deliveredPriceCents: number | null;
  currency: string;
  inStock: boolean | null;
  observedAt: string;
  previousPriceCents: number | null;
  priceDeltaCents: number | null;
  isPriceChange: boolean;
}

export interface CurrencyHistorySummary {
  currency: string;
  observationCount: number;
  historicalMinPriceCents: number;
  historicalMaxPriceCents: number;
  historicalMinDeliveredPriceCents: number | null;
  latestObservedPriceCents: number;
  latestObservedShippingCents: number | null;
  latestObservedDeliveredPriceCents: number | null;
  latestObservedInStock: boolean | null;
  latestObservedAt: string;
  observedPriceChanges: number;
  observedPriceDrops: number;
  observedPriceIncreases: number;
}

export interface CardPriceHistoryData {
  card: CardSummary;
  summary: {
    totalObservations: number;
    mixedCurrencies: boolean;
    historicalMinPriceCents: number | null;
    historicalMaxPriceCents: number | null;
    historicalMinDeliveredPriceCents: number | null;
    latestObservedPriceCents: number | null;
    latestObservedCurrency: string | null;
    latestObservedAt: string | null;
    observedPriceChanges: number;
    byCurrency: CurrencyHistorySummary[];
  };
  observations: CardPriceObservation[];
}

export interface CardCatalogStats {
  totalItems: number;
  totalVariants: number;
  registeredRetailers: number;
  stockedRetailers: number;
  activeListings: number;
  inStockListings: number;
  domains: Array<{ domain: CollectibleDomain; itemCount: number }>;
  games: Array<{ domain: CollectibleDomain; game: string; itemCount: number }>;
  retailers: Array<{ id: string; name: string; slug: string }>;
}

export interface CardSearchParams {
  q?: string;
  domain?: CollectibleDomain;
  game?: string;
  category?: ProductCategory;
  set?: string;
  collectorNumber?: string;
  rarity?: string;
  condition?: CardCondition;
  language?: string;
  finish?: string;
  isGraded?: boolean;
  gradingCompany?: GradingCompany;
  grade?: string;
  retailer?: string;
  inStockOnly?: boolean;
  minPriceCents?: number;
  maxPriceCents?: number;
  currency?: string;
  page?: number;
  limit?: number;
  sort?: CardSortOption;
}

export type SuggestionMatchType = "EXACT" | "PREFIX" | "CONTAINS" | "FUZZY";

export interface CardSearchSuggestionItem {
  text: string;
  normalizedText: string;
  sampleProductId: string;
  collectibleDomain: CollectibleDomain;
  game: string;
  itemCount: number;
  matchType: SuggestionMatchType;
  similarity: number;
}

export interface CardSearchSuggestionsResult {
  query: string;
  normalizedQuery: string;
  didYouMean: string | null;
  suggestions: CardSearchSuggestionItem[];
}
