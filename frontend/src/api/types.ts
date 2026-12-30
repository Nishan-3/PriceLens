// Response contracts of the local catalog API (backend/src/catalog) and its comparison groups.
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

/** A price with the moment a store was last seen charging it. */
export interface CatalogPrice {
  cents: number;
  currency: string;
  observedAt: string;
  /** True only for an in-stock offer checked in the last 24 hours; everything else is history. */
  isCurrent: boolean;
  /** What the store showed next to this price when it was seen. Absent from older servers. */
  stock?: "IN" | "OUT" | "UNKNOWN";
  inStockStores: number;
}

export interface CatalogItem {
  /** "123" is a catalog card; "s456" is an item from one store that is not matched to a card. */
  id: string;
  kind: "CARD" | "STORE_ITEM";
  domain: CollectibleDomain;
  game: string;
  category: ProductCategory;
  name: string;
  setName: string | null;
  setCode: string | null;
  number: string | null;
  rarity: string | null;
  edition: string | null;
  artwork: string | null;
  /** What sets this card apart from others with the same name, set and number, e.g. "Reverse Holofoil". */
  note: string | null;
  year: number | null;
  isPromo: boolean;
  imageUrl: string | null;
  /** A picture from a permitted source, in several sizes (smallest first), with the credit it needs. */
  image?: ItemImage | null;
  storeCount: number;
  storeName: string | null;
  price: CatalogPrice | null;
}

export interface Suggestions {
  query: string;
  didYouMean: string | null;
  suggestions: { text: string; game: string; itemCount: number }[];
}

export interface ItemImage {
  source: string;
  sizes: { url: string; width: number; height: number }[];
  credit: string;
}

export interface CatalogSummary {
  /** Texts the picture sources require; absent while there are no such pictures. */
  imageNotices?: string[];
  builtAt: string;
  products: number;
  /** Products with at least one store offer; absent in older builds. */
  priced?: number;
  cards: number;
  storeItems: number;
  listings: number;
  stores: number;
  multiStoreCards: number;
  comparableCards: number;
  /** Products at least two stores had in stock in the same printing and condition; absent in older builds. */
  stockedAtTwo?: number;
  games: { domain: CollectibleDomain; game: string; products: number; sealed: number }[];
  shelves: { game: string; items: CatalogItem[] }[];
  inStock: CatalogItem[];
  /** High-priced products, at most two per game. */
  valuable: CatalogItem[];
  /** The same product in the same condition at several stores. Absent from older servers. */
  compare?: Comparison[];
  /** The largest differences between stores for the same product and condition. */
  spreads?: Comparison[];
  /** Only products with a store price. Absent from older servers and from the local catalog. */
  shop?: {
    games: { domain: CollectibleDomain; game: string; priced: number }[];
    conditions: string[];
    premium: CatalogItem[];
    singles: CatalogItem[];
    sealed: CatalogItem[];
    budget: CatalogItem[];
  };
}

/** One product at stores that each showed it in stock when last seen. */
export interface Comparison {
  item: CatalogItem;
  /** "NM", "PSA 10" or null for sealed products. */
  condition: string | null;
  /** Lowest price of each store in US cents, lowest first. */
  prices: number[];
  cheapestStore: string;
  observedAt: string;
}

export interface ItemDetail {
  item: CatalogItem;
  groups: OfferGroup[];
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

/** What different stores were last seen asking for one printing and condition. History, except for `currentStores` of them. */
export interface RecordedSpread {
  stores: number;
  currentStores: number;
  lowestCents: number;
  highestCents: number;
  spreadCents: number;
  spreadPercent: number;
  oldestAt: string;
  newestAt: string;
}

export interface OfferGroup {
  groupKey: string;
  /** Null when fewer than two stores can be compared. Older servers do not send it. */
  recorded?: RecordedSpread | null;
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
