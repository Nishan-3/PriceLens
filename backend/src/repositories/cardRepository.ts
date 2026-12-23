import { pool } from "../config/database.js";
import type {
  CardMarket,
  CardOffersQuery,
  CardPriceHistoryQuery,
  CardSearchQuery,
  CardSuggestionsQuery,
  CardVariantsQuery,
} from "../schemas/cardQuerySchema.js";
import type { CollectibleDomain, ProductCategory } from "../types/tcgListing.js";
import type { RetailerShippingPolicy } from "../services/shippingPolicyService.js";
import type { DatabaseExecutor, QueryExecutor } from "./productRepository.js";

const MAX_PG_BIGINT = 9223372036854775807n;
const POSITIVE_BIGINT_PATTERN = /^[1-9]\d{0,18}$/;

export const FRESHNESS_POLICY_HOURS = 24;

async function hasOptionalRelation(name: string, db: QueryExecutor): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS ok`, [name]);
  return Boolean(rows[0]?.ok);
}

function marketRetailerSqlPredicate(market: CardMarket, retailerAlias = "r"): string {
  return market === "US" ? `${retailerAlias}.country_code = 'US'` : "TRUE";
}

function marketListingSqlPredicate(
  market: CardMarket,
  retailerAlias = "r",
  listingAlias = "l",
): string {
  if (market !== "US") return "TRUE";
  return `${retailerAlias}.country_code = 'US' AND ${listingAlias}.latest_currency = 'USD'`;
}

function marketHistorySqlPredicate(
  market: CardMarket,
  retailerAlias = "r",
  historyAlias = "ph",
): string {
  if (market !== "US") return "TRUE";
  return `${retailerAlias}.country_code = 'US' AND ${historyAlias}.currency = 'USD'`;
}

function marketProductExistsSql(
  market: CardMarket,
  itemAlias = "ti",
  useMarketRollups = false,
): string {
  if (market !== "US") return "TRUE";
  if (useMarketRollups) {
    return `EXISTS (
      SELECT 1
      FROM tcg_item_market_rollups mr
      WHERE mr.product_id = ${itemAlias}.product_id
        AND mr.us_active_offer_count > 0
    )`;
  }
  return `EXISTS (
    SELECT 1
    FROM tcg_item_variants tv_mkt
    JOIN listings l_mkt ON l_mkt.variant_id = tv_mkt.variant_id
    JOIN retailers r_mkt ON r_mkt.id = l_mkt.retailer_id
    WHERE tv_mkt.product_id = ${itemAlias}.product_id
      AND l_mkt.listing_domain = 'TCG'
      AND l_mkt.is_active = TRUE
      AND l_mkt.match_status = 'MATCH'
      AND l_mkt.latest_currency = 'USD'
      AND r_mkt.is_active = TRUE
      AND r_mkt.country_code = 'US'
  )`;
}

export function normalizeCardText(value: string): string {
  return value.trim().toLowerCase().replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ");
}

export function normalizeCollectorNumber(value: string): string {
  return normalizeCardText(value).replace(/^#/, "").replace(/^0+(?=\d)/, "");
}

function parseOptionalBigintId(value: string | undefined): string | null {
  if (!value) return null;
  if (POSITIVE_BIGINT_PATTERN.test(value) && BigInt(value) <= MAX_PG_BIGINT) {
    return value;
  }
  return null;
}

function toSafeCents(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new Error("Monetary value exceeds safe integer cents range");
  }
  return num;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export interface CardCurrencyPriceSummary {
  currency: string;
  lowestInStockPriceCents: number;
  highestInStockPriceCents: number;
  inStockOfferCount: number;
  retailerCount: number;
}

export interface CardSummaryRecord {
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

export interface CardVariantRecord {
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

export interface CardDetailRecord extends CardSummaryRecord {
  variants: CardVariantRecord[];
}

export interface CardOfferCandidateRow {
  listingId: string;
  variantId: string;
  retailerId: string;
  retailerName: string;
  retailerSlug: string;
  offerKey: string;
  externalOfferId: string | null;
  title: string;
  cardName: string | null;
  setCode: string | null;
  setName: string | null;
  collectorNumber: string | null;
  language: string | null;
  finish: string | null;
  isGraded: boolean;
  cardCondition: string | null;
  gradingCompany: string | null;
  grade: string | null;
  collectibleDomain: CollectibleDomain;
  game: string;
  productCategory: ProductCategory;
  series: string | null;
  edition: string | null;
  rarity: string | null;
  artworkVariant: string | null;
  certNumber: string | null;
  barcode: string | null;
  availableQuantity: number | null;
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
  isPromo: boolean;
  packCount: number | null;
  cardsPerPack: number | null;
  url: string;
  imageUrl: string | null;
  matchStatus: string;
  priceCents: number | null;
  shippingCents: number | null;
  currency: string;
  inStock: boolean | null;
  lastSeenAt: string;
  lastCheckedAt: string | null;
  observedAt: string;
  ageSeconds: number;
  isFresh24h: boolean;
  shippingPolicy?: RetailerShippingPolicy | null;
}

export interface CardPriceObservationRecord {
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

export interface CardPriceHistoryResult {
  card: CardSummaryRecord;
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
  observations: CardPriceObservationRecord[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

interface SqlParamBuilder {
  params: unknown[];
  add(value: unknown): string;
}

function createParamBuilder(): SqlParamBuilder {
  const params: unknown[] = [];
  return {
    params,
    add(value: unknown): string {
      params.push(value);
      return `$${params.length}`;
    },
  };
}

interface RawCurrencyAggregate {
  currency: string;
  lowestInStockPriceCents: number;
  highestInStockPriceCents: number;
  inStockOfferCount: number;
  retailerCount: number;
}

interface RawCardRow {
  product_id: string;
  collectible_domain: CollectibleDomain;
  game: string;
  product_category: ProductCategory;
  name: string;
  set_code: string | null;
  set_name: string | null;
  collector_number: string | null;
  rarity: string | null;
  series: string | null;
  edition: string | null;
  artwork_variant: string | null;
  is_promo: boolean;
  sport: string | null;
  league: string | null;
  player_name: string | null;
  team: string | null;
  release_year: number | null;
  parallel_name: string | null;
  serial_numbered: string | null;
  is_rookie: boolean;
  is_autograph: boolean;
  is_memorabilia: boolean;
  pack_count: number | null;
  cards_per_pack: number | null;
  created_at: Date | string;
  updated_at: Date | string;
  image_url: string | null;
  variant_count: number;
  active_offer_count: number;
  in_stock_offer_count: number;
  retailer_count: number;
  lowest_in_stock_price_cents: string | number | null;
  lowest_in_stock_currency: string | null;
  price_by_currency: RawCurrencyAggregate[] | null;
  total?: string;
}

function mapCardRow(row: RawCardRow): CardSummaryRecord {
  const priceByCurrency = Array.isArray(row.price_by_currency)
    ? row.price_by_currency.map(entry => ({
        currency: entry.currency,
        lowestInStockPriceCents: toSafeCents(entry.lowestInStockPriceCents) ?? 0,
        highestInStockPriceCents: toSafeCents(entry.highestInStockPriceCents) ?? 0,
        inStockOfferCount: Number(entry.inStockOfferCount ?? 0),
        retailerCount: Number(entry.retailerCount ?? 0),
      }))
    : [];

  return {
    id: row.product_id,
    collectibleDomain: row.collectible_domain,
    game: row.game,
    category: row.product_category,
    name: row.name,
    setCode: row.set_code,
    setName: row.set_name,
    collectorNumber: row.collector_number,
    rarity: row.rarity,
    series: row.series,
    edition: row.edition,
    artworkVariant: row.artwork_variant,
    isPromo: row.is_promo,
    sport: row.sport,
    league: row.league,
    playerName: row.player_name,
    team: row.team,
    releaseYear: row.release_year,
    parallelName: row.parallel_name,
    serialNumbered: row.serial_numbered,
    isRookie: row.is_rookie,
    isAutograph: row.is_autograph,
    isMemorabilia: row.is_memorabilia,
    packCount: row.pack_count,
    cardsPerPack: row.cards_per_pack,
    imageUrl: row.image_url,
    variantCount: Number(row.variant_count ?? 0),
    activeOfferCount: Number(row.active_offer_count ?? 0),
    inStockOfferCount: Number(row.in_stock_offer_count ?? 0),
    retailerCount: Number(row.retailer_count ?? 0),
    lowestInStockPriceCents: toSafeCents(row.lowest_in_stock_price_cents),
    lowestInStockCurrency: row.lowest_in_stock_currency,
    priceByCurrency,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function buildCurrencyRollupSubquery(
  currencyParamPlaceholder: string | null,
  market: CardMarket = "US",
): string {
  const currencyPredicate = currencyParamPlaceholder
    ? `AND l.latest_currency = ${currencyParamPlaceholder}`
    : "";
  const marketListingFilter =
    market === "US" ? "AND l.latest_currency = 'USD'" : "";
  return `
    LEFT JOIN LATERAL (
      WITH active_offers AS (
        SELECT
          tv.variant_id,
          pv.image_url AS variant_image_url,
          l.id AS listing_id,
          l.retailer_id,
          l.image_url AS listing_image_url,
          l.latest_price_cents,
          l.latest_currency,
          (
            l.latest_in_stock = TRUE
            AND l.latest_price_cents > 0
            AND COALESCE(l.available_quantity, 1) > 0
            AND l.latest_currency IS NOT NULL
            AND l.latest_currency <> 'UNKNOWN'
            AND l.last_checked_at IS NOT NULL
            AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
            ${currencyPredicate}
          ) AS is_priced_in_stock
        FROM tcg_item_variants tv
        JOIN product_variants pv ON pv.id = tv.variant_id
        ${market === "US" ? "JOIN" : "LEFT JOIN"} (
          listings l
          JOIN retailers r
            ON r.id = l.retailer_id
           AND r.is_active = TRUE
           AND ${marketRetailerSqlPredicate(market, "r")}
        )
          ON l.variant_id = tv.variant_id
         AND l.listing_domain = 'TCG'
         AND l.is_active = TRUE
         AND l.match_status = 'MATCH'
         ${marketListingFilter}
        WHERE tv.product_id = ti.product_id::bigint
      ),
      per_currency AS (
        SELECT
          latest_currency AS currency,
          min(latest_price_cents)::bigint AS lowest_cents,
          max(latest_price_cents)::bigint AS highest_cents,
          count(listing_id)::int AS offer_count,
          count(DISTINCT retailer_id)::int AS retailer_count
        FROM active_offers
        WHERE is_priced_in_stock
        GROUP BY latest_currency
      )
      SELECT
        (SELECT count(DISTINCT variant_id)::int FROM active_offers) AS variant_count,
        (SELECT count(listing_id)::int FROM active_offers WHERE listing_id IS NOT NULL) AS active_offer_count,
        (SELECT count(listing_id)::int FROM active_offers WHERE is_priced_in_stock) AS in_stock_offer_count,
        (SELECT count(DISTINCT retailer_id)::int FROM active_offers WHERE is_priced_in_stock) AS retailer_count,
        (SELECT COALESCE(max(variant_image_url), max(listing_image_url)) FROM active_offers) AS image_url,
        (SELECT lowest_cents::text FROM per_currency ORDER BY lowest_cents ASC, currency ASC LIMIT 1) AS lowest_in_stock_price_cents,
        (SELECT currency FROM per_currency ORDER BY lowest_cents ASC, currency ASC LIMIT 1) AS lowest_in_stock_currency,
        (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'currency', currency,
                'lowestInStockPriceCents', lowest_cents,
                'highestInStockPriceCents', highest_cents,
                'inStockOfferCount', offer_count,
                'retailerCount', retailer_count
              )
              ORDER BY lowest_cents ASC, currency ASC
            ),
            '[]'::json
          )
          FROM per_currency
        ) AS price_by_currency
    ) agg ON TRUE`;
}

/** Largest offset + limit served by the cheapest-first price_asc path; deeper pages use the full aggregate. */
const CHEAPEST_FIRST_MAX_RANK = 500;
/** Cheapest qualifying listings read by that path before it proves (or abandons) the page. */
const CHEAPEST_FIRST_SCAN_LISTINGS = 5000;

export interface SearchCardsOptions {
  /** Test/verification hook: false forces the full price aggregate. */
  cheapestFirst?: boolean;
  /** Test hook: listings read by the cheapest-first path (default CHEAPEST_FIRST_SCAN_LISTINGS). */
  cheapestFirstScanListings?: number;
}

export async function searchCards(
  query: CardSearchQuery,
  client: DatabaseExecutor = pool,
  options: SearchCardsOptions = {},
): Promise<{
  cards: CardSummaryRecord[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const db: QueryExecutor = client;
  const useMarketRollups = await hasOptionalRelation("tcg_item_market_rollups", db);
  const offset = (query.page - 1) * query.limit;
  const pb = createParamBuilder();
  const conditions: string[] = [];

  const rawSearch = query.q ?? query.search;
  let searchNorm: string | null = null;
  if (rawSearch !== undefined) {
    searchNorm = normalizeCardText(rawSearch);
    const tokens = searchNorm
      .split(" ")
      .map(t => t.trim())
      .filter(Boolean)
      .slice(0, 6);
    for (const token of tokens) {
      const pToken = pb.add(token);
      const pNumToken = pb.add(token.replace(/^#/, ""));
      conditions.push(`(
        strpos(ti.normalized_name, ${pToken}) > 0
        OR (ti.normalized_set_name IS NOT NULL AND strpos(ti.normalized_set_name, ${pToken}) > 0)
        OR (ti.normalized_set_code IS NOT NULL AND strpos(ti.normalized_set_code, ${pToken}) > 0)
        OR (ti.normalized_collector_number IS NOT NULL AND strpos(ti.normalized_collector_number, ${pNumToken}) > 0)
        OR (ti.player_name IS NOT NULL AND strpos(lower(ti.player_name), ${pToken}) > 0)
      )`);
    }
  }

  if (query.domain !== undefined) {
    conditions.push(`ti.collectible_domain = ${pb.add(query.domain)}`);
  }
  if (query.game !== undefined) {
    conditions.push(`ti.game = ${pb.add(query.game)}`);
  }
  if (query.category !== undefined) {
    conditions.push(`ti.product_category = ${pb.add(query.category)}`);
  }
  if (query.isPromo !== undefined) {
    conditions.push(`ti.is_promo = ${pb.add(query.isPromo)}`);
  }

  const seriesFilter = query.series ?? query.franchise;
  if (seriesFilter !== undefined) {
    const pNorm = pb.add(normalizeCardText(seriesFilter));
    const pUpper = pb.add(seriesFilter.trim().toUpperCase().replace(/[\s-]+/g, "_"));
    conditions.push(`(lower(COALESCE(ti.series, '')) = ${pNorm} OR ti.game = ${pUpper})`);
  }

  if (query.set !== undefined) {
    const setNorm = normalizeCardText(query.set);
    const pSet = pb.add(setNorm);
    conditions.push(`(ti.normalized_set_code = ${pSet} OR ti.normalized_set_name = ${pSet})`);
  }

  if (query.collectorNumber !== undefined) {
    const numNorm = normalizeCollectorNumber(query.collectorNumber);
    const pNum = pb.add(numNorm);
    conditions.push(`ti.normalized_collector_number = ${pNum}`);
  }

  if (query.rarity !== undefined) {
    const pRarity = pb.add(normalizeCardText(query.rarity));
    conditions.push(`(
      lower(COALESCE(ti.rarity, '')) = ${pRarity}
      OR EXISTS (
        SELECT 1 FROM tcg_item_variants tv
        JOIN listings l ON l.variant_id = tv.variant_id
        WHERE tv.product_id = ti.product_id
          AND l.listing_domain = 'TCG' AND l.is_active = TRUE AND l.match_status = 'MATCH'
          AND lower(COALESCE(l.rarity, '')) = ${pRarity}
      )
    )`);
  }

  if (query.edition !== undefined) {
    const pEdition = pb.add(normalizeCardText(query.edition));
    conditions.push(`(
      lower(COALESCE(ti.edition, '')) = ${pEdition}
      OR EXISTS (
        SELECT 1 FROM tcg_item_variants tv
        JOIN listings l ON l.variant_id = tv.variant_id
        WHERE tv.product_id = ti.product_id
          AND l.listing_domain = 'TCG' AND l.is_active = TRUE AND l.match_status = 'MATCH'
          AND lower(COALESCE(l.edition, '')) = ${pEdition}
      )
    )`);
  }

  const market: CardMarket = query.market ?? "US";
  const hasVariantFilter = query.language !== undefined || query.finish !== undefined;
  const inStockOnly = query.inStockOnly ?? query.inStock;
  const retailerFilter = query.retailerId ?? query.retailer;
  const hasOtherListingFilter =
    query.condition !== undefined ||
    query.isGraded !== undefined ||
    query.gradingCompany !== undefined ||
    query.grade !== undefined ||
    retailerFilter !== undefined ||
    query.minPriceCents !== undefined ||
    query.maxPriceCents !== undefined ||
    (query.currency !== undefined && !(market === "US" && query.currency === "USD"));
  const canSatisfyInStockWithRollups =
    market === "US" &&
    useMarketRollups &&
    inStockOnly === true &&
    !hasOtherListingFilter &&
    !hasVariantFilter;
  const hasListingFilter =
    hasOtherListingFilter ||
    inStockOnly !== undefined ||
    (query.currency !== undefined && !canSatisfyInStockWithRollups);

  let usedRollupOnlyInStockCondition = false;
  let usedRollupOnlyMarketCondition = false;

  if (canSatisfyInStockWithRollups) {
    usedRollupOnlyInStockCondition = conditions.length === 0;
    conditions.push(`EXISTS (
      SELECT 1 FROM tcg_item_market_rollups mr_f
      WHERE mr_f.product_id = ti.product_id
        AND mr_f.us_active_offer_count > 0
        AND mr_f.us_latest_in_stock_checked_at IS NOT NULL
        AND mr_f.us_latest_in_stock_checked_at BETWEEN now() - interval '24 hours' AND now()
    )`);
  } else if (hasListingFilter) {
    const sub: string[] = [
      `tv.product_id = ti.product_id`,
      `l.listing_domain = 'TCG'`,
      `l.is_active = TRUE`,
      `r.is_active = TRUE`,
      `l.match_status = 'MATCH'`,
      marketListingSqlPredicate(market, "r", "l"),
    ];
    if (query.language !== undefined) {
      sub.push(`tv.normalized_language = ${pb.add(normalizeCardText(query.language))}`);
    }
    if (query.finish !== undefined) {
      sub.push(`tv.normalized_finish = ${pb.add(normalizeCardText(query.finish))}`);
    }
    if (query.condition !== undefined) {
      sub.push(`l.card_condition = ${pb.add(query.condition)}`);
    }
    if (query.isGraded !== undefined) {
      sub.push(`l.is_graded = ${pb.add(query.isGraded)}`);
    }
    if (query.gradingCompany !== undefined) {
      sub.push(`l.is_graded = TRUE AND l.grading_company = ${pb.add(query.gradingCompany)}`);
    }
    if (query.grade !== undefined) {
      sub.push(`l.is_graded = TRUE AND lower(COALESCE(l.grade, '')) = ${pb.add(normalizeCardText(query.grade))}`);
    }
    if (retailerFilter !== undefined) {
      const parsedId = parseOptionalBigintId(retailerFilter);
      if (parsedId) {
        sub.push(`r.id = ${pb.add(parsedId)}::bigint`);
      } else {
        sub.push(`r.slug = ${pb.add(retailerFilter.trim().toLowerCase())}`);
      }
    }
    if (inStockOnly === true) {
      sub.push(`l.latest_in_stock = TRUE AND l.latest_price_cents > 0 AND COALESCE(l.available_quantity, 1) > 0 AND l.last_checked_at IS NOT NULL AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()`);
    } else if (inStockOnly === false) {
      sub.push(`(l.latest_in_stock = FALSE OR l.available_quantity = 0)`);
    }
    if (query.currency !== undefined) {
      sub.push(`l.latest_currency = ${pb.add(query.currency)}`);
    }
    if (query.minPriceCents !== undefined) {
      sub.push(`l.latest_price_cents >= ${pb.add(query.minPriceCents)}::bigint`);
    }
    if (query.maxPriceCents !== undefined) {
      sub.push(`l.latest_price_cents <= ${pb.add(query.maxPriceCents)}::bigint`);
    }
    conditions.push(`EXISTS (
      SELECT 1 FROM tcg_item_variants tv
      JOIN listings l ON l.variant_id = tv.variant_id
      JOIN retailers r ON r.id = l.retailer_id
      WHERE ${sub.join(" AND ")}
    )`);
    if (market === "US" && useMarketRollups) {
      conditions.push(
        inStockOnly === true
          ? `EXISTS (
               SELECT 1 FROM tcg_item_market_rollups mr_f
               WHERE mr_f.product_id = ti.product_id
                 AND mr_f.us_active_offer_count > 0
                 AND mr_f.us_latest_in_stock_checked_at IS NOT NULL
                 AND mr_f.us_latest_in_stock_checked_at BETWEEN now() - interval '24 hours' AND now()
             )`
          : marketProductExistsSql(market, "ti", useMarketRollups),
      );
    }
  } else if (hasVariantFilter) {
    const sub: string[] = [`tv.product_id = ti.product_id`];
    if (query.language !== undefined) {
      sub.push(`tv.normalized_language = ${pb.add(normalizeCardText(query.language))}`);
    }
    if (query.finish !== undefined) {
      sub.push(`tv.normalized_finish = ${pb.add(normalizeCardText(query.finish))}`);
    }
    if (market === "US") {
      sub.push(`EXISTS (
        SELECT 1 FROM listings l
        JOIN retailers r ON r.id = l.retailer_id
        WHERE l.variant_id = tv.variant_id
          AND l.listing_domain = 'TCG'
          AND l.is_active = TRUE
          AND l.match_status = 'MATCH'
          AND l.latest_currency = 'USD'
          AND r.is_active = TRUE
          AND r.country_code = 'US'
      )`);
    }
    conditions.push(`EXISTS (SELECT 1 FROM tcg_item_variants tv WHERE ${sub.join(" AND ")})`);
  } else if (market === "US") {
    usedRollupOnlyMarketCondition = useMarketRollups && conditions.length === 0;
    conditions.push(marketProductExistsSql(market, "ti", useMarketRollups));
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const totalsCte = usedRollupOnlyInStockCondition
    ? `totals AS (
        SELECT count(*)::text AS total
        FROM tcg_item_market_rollups mr
        WHERE mr.us_active_offer_count > 0
          AND mr.us_latest_in_stock_checked_at IS NOT NULL
          AND mr.us_latest_in_stock_checked_at BETWEEN now() - interval '24 hours' AND now()
      )`
    : usedRollupOnlyMarketCondition
      ? `totals AS (
          SELECT count(*)::text AS total
          FROM tcg_item_market_rollups mr
          WHERE mr.us_active_offer_count > 0
        )`
      : `totals AS (
          SELECT count(*)::text AS total FROM filtered
        )`;
  const effectiveSort = query.sort ?? (searchNorm !== null ? "relevance" : "available_first");
  const currencyParam = query.currency !== undefined ? pb.add(query.currency) : null;
  const rollupLateral = buildCurrencyRollupSubquery(currencyParam, market);
  const pLimit = pb.add(query.limit);
  const pOffset = pb.add(offset);

  const itemSelectColumns = `
    ti.product_id AS raw_product_id, ti.product_id::text AS product_id, ti.collectible_domain, ti.game, ti.product_category,
    ti.name, ti.normalized_name, ti.set_code, ti.set_name, ti.collector_number, ti.rarity,
    ti.series, ti.edition, ti.artwork_variant, ti.is_promo, ti.sport, ti.league,
    ti.player_name, ti.team, ti.release_year, ti.parallel_name, ti.serial_numbered,
    ti.is_rookie, ti.is_autograph, ti.is_memorabilia, ti.pack_count, ti.cards_per_pack,
    ti.created_at, ti.updated_at`;

  const needsAggregateForSort =
    effectiveSort === "price_asc" || effectiveSort === "price_desc" || effectiveSort === "offers_desc";

  let sql: string;
  if (needsAggregateForSort) {
    const sortCurrencyPredicate = currencyParam ? `AND l.latest_currency = ${currencyParam}` : "";
    const sortExpr =
      effectiveSort === "price_asc"
        ? `sm.sort_price_cents ASC NULLS LAST, lower(ti.name) ASC, ti.name ASC, ti.raw_product_id ASC`
        : effectiveSort === "price_desc"
          ? `sm.sort_price_cents DESC NULLS LAST, lower(ti.name) ASC, ti.name ASC, ti.raw_product_id ASC`
          : `COALESCE(sm.sort_offer_count, 0) DESC, lower(ti.name) ASC, ti.name ASC, ti.raw_product_id ASC`;

    // Listings that count toward an item's sort price. Shared verbatim by the exact full
    // aggregate and the bounded cheapest-first path so both rank by the same definition.
    const sortListingPredicates = `
         l.listing_domain = 'TCG'
         AND l.is_active = TRUE
         AND l.match_status = 'MATCH'
         AND l.latest_in_stock = TRUE
         AND l.latest_price_cents > 0
         AND COALESCE(l.available_quantity, 1) > 0
         AND l.latest_currency IS NOT NULL
         AND l.latest_currency <> 'UNKNOWN'
         AND l.last_checked_at IS NOT NULL
         AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
         ${sortCurrencyPredicate}`;
    const sortRetailerJoin = `JOIN retailers r ON r.id = l.retailer_id AND r.is_active = TRUE AND ${marketListingSqlPredicate(market, "r", "l")}`;
    const fullPagedKeys = (gate: string) => `
        SELECT
          pk_inner.raw_product_id,
          row_number() OVER () AS sort_order
        FROM (
          SELECT ti.raw_product_id
          FROM filtered_keys ti
          LEFT JOIN sort_metrics sm ON sm.raw_product_id = ti.raw_product_id
          ${gate}
          ORDER BY ${sortExpr}
          LIMIT ${pLimit}::int OFFSET ${pOffset}::int
        ) pk_inner`;

    // Bounded cheapest-first ranking for price_asc: read the K cheapest qualifying listings
    // (index-only via idx_listings_us_usd_in_stock_checked), rank their items, and accept the
    // page only when it is provably identical to the full aggregate: N = offset + limit items were
    // found and the N-th item's price is below the K-th listing price (or the scan was complete),
    // so every listing at or below that price was seen. Otherwise the full aggregate runs.
    const useCheapestFirst =
      options.cheapestFirst !== false &&
      effectiveSort === "price_asc" && market === "US" && searchNorm === null &&
      offset + query.limit <= CHEAPEST_FIRST_MAX_RANK;
    const pScanLimit = useCheapestFirst
      ? pb.add(Math.max(1, Math.floor(options.cheapestFirstScanListings ?? CHEAPEST_FIRST_SCAN_LISTINGS)))
      : null;
    const pRankLimit = useCheapestFirst ? pb.add(offset + query.limit) : null;
    const cheapestFirstCtes = useCheapestFirst
      ? `
      cheapest AS MATERIALIZED (
        SELECT l.variant_id, l.latest_price_cents
        FROM listings l
        ${sortRetailerJoin}
        WHERE ${sortListingPredicates}
        ORDER BY l.latest_price_cents ASC
        LIMIT ${pScanLimit}::int
      ),
      cheapest_bound AS (
        SELECT count(*) AS scanned, max(latest_price_cents) AS max_price FROM cheapest
      ),
      cheapest_ranked AS MATERIALIZED (
        SELECT c.raw_product_id, c.sort_price_cents, f.name
        FROM (
          SELECT tv.product_id AS raw_product_id, min(ch.latest_price_cents)::bigint AS sort_price_cents
          FROM cheapest ch
          JOIN tcg_item_variants tv ON tv.variant_id = ch.variant_id
          GROUP BY tv.product_id
        ) c
        JOIN filtered_keys f ON f.raw_product_id = c.raw_product_id
        ORDER BY c.sort_price_cents ASC, lower(f.name) ASC, f.name ASC, c.raw_product_id ASC
        LIMIT ${pRankLimit}::int
      ),
      cheapest_ok AS (
        SELECT (SELECT count(*) FROM cheapest_ranked) = ${pRankLimit}::int
          AND (
            b.scanned < ${pScanLimit}::int
            OR (SELECT max(sort_price_cents) FROM cheapest_ranked) < b.max_price
          ) AS ok
        FROM cheapest_bound b
      ),`
      : "";
    const pagedKeysSql = useCheapestFirst
      ? `
        SELECT ranked.raw_product_id, ranked.rn - ${pOffset}::int AS sort_order
        FROM (
          SELECT cr.raw_product_id,
                 row_number() OVER (ORDER BY cr.sort_price_cents ASC, lower(cr.name) ASC, cr.name ASC, cr.raw_product_id ASC) AS rn
          FROM cheapest_ranked cr
          WHERE (SELECT ok FROM cheapest_ok)
        ) ranked
        WHERE ranked.rn > ${pOffset}::int
        UNION ALL
        ${fullPagedKeys("WHERE NOT (SELECT ok FROM cheapest_ok)")}`
      : fullPagedKeys("");

    sql = `
      WITH filtered_keys AS MATERIALIZED (
        SELECT ti.product_id AS raw_product_id, ti.name
        FROM tcg_items ti
        ${whereClause}
      ),
      totals AS (
        SELECT count(*)::text AS total FROM filtered_keys
      ),
      sort_metrics AS (
        SELECT
          tv.product_id AS raw_product_id,
          min(l.latest_price_cents)::bigint AS sort_price_cents,
          count(l.id)::int AS sort_offer_count
        FROM filtered_keys f
        JOIN tcg_item_variants tv ON tv.product_id = f.raw_product_id
        JOIN listings l
          ON l.variant_id = tv.variant_id
         AND ${sortListingPredicates}
        ${sortRetailerJoin}
        GROUP BY tv.product_id
      ),${cheapestFirstCtes}
      paged_keys AS (${pagedKeysSql}
      ),
      paged AS (
        SELECT ${itemSelectColumns}, pk.sort_order
        FROM paged_keys pk
        JOIN tcg_items ti ON ti.product_id = pk.raw_product_id
      )
      SELECT
        ti.*,
        agg.image_url,
        agg.variant_count,
        agg.active_offer_count,
        agg.in_stock_offer_count,
        agg.retailer_count,
        agg.lowest_in_stock_price_cents,
        agg.lowest_in_stock_currency,
        agg.price_by_currency,
        totals.total
      FROM totals
      LEFT JOIN paged ti ON TRUE
      ${rollupLateral}
      ORDER BY ti.sort_order ASC NULLS LAST`;
  } else if (effectiveSort === "available_first" || (effectiveSort === "relevance" && searchNorm !== null)) {
    const availCurrencyPredicate = currencyParam ? `AND l.latest_currency = ${currencyParam}` : "";
    let orderExpr: string;
    if (effectiveSort === "relevance" && searchNorm !== null) {
      const pSearchNorm = pb.add(searchNorm);
      orderExpr = `
        CASE
          WHEN lower(ti.normalized_name) = ${pSearchNorm} THEN 0
          WHEN strpos(lower(ti.normalized_name), ${pSearchNorm}) = 1 THEN 1
          WHEN strpos(lower(ti.normalized_name), ${pSearchNorm}) > 0 THEN 2
          ELSE 3
        END ASC,
        CASE WHEN ap.raw_product_id IS NOT NULL THEN 0 ELSE 1 END ASC,
        lower(ti.name) ASC,
        ti.name ASC,
        ti.raw_product_id ASC`;
    } else {
      orderExpr = `
        CASE WHEN ap.raw_product_id IS NOT NULL THEN 0 ELSE 1 END ASC,
        lower(ti.name) ASC,
        ti.name ASC,
        ti.raw_product_id ASC`;
    }

    const availableProductsCte =
      market === "US" && useMarketRollups
        ? `available_products AS NOT MATERIALIZED (
             SELECT mr.product_id AS raw_product_id
             FROM tcg_item_market_rollups mr
             WHERE mr.us_latest_in_stock_checked_at IS NOT NULL
               AND mr.us_latest_in_stock_checked_at BETWEEN now() - interval '24 hours' AND now()
               ${currencyParam ? `AND ${currencyParam} = 'USD'` : ""}
           )`
        : `available_products AS (
             SELECT DISTINCT tv.product_id AS raw_product_id
             FROM ${searchNorm !== null ? "filtered f JOIN tcg_item_variants tv ON tv.product_id = f.raw_product_id JOIN listings l ON l.variant_id = tv.variant_id" : "listings l JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id"}
             JOIN retailers r ON r.id = l.retailer_id AND r.is_active = TRUE AND ${marketRetailerSqlPredicate(market, "r")}
             WHERE l.listing_domain = 'TCG'
               AND l.is_active = TRUE
               AND l.match_status = 'MATCH'
               AND l.latest_in_stock = TRUE
               AND l.latest_price_cents > 0
               AND COALESCE(l.available_quantity, 1) > 0
               AND l.latest_currency IS NOT NULL
               AND l.latest_currency <> 'UNKNOWN'
               AND l.last_checked_at IS NOT NULL
               AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
               AND ${marketListingSqlPredicate(market, "r", "l")}
               ${availCurrencyPredicate}
           )`;

    const useTwoBucketNameSlice =
      effectiveSort === "available_first" && offset < 1000;
    const pagedCte = useTwoBucketNameSlice
      ? (() => {
          const pWindow = pb.add(query.limit + offset);
          return `paged AS (
            SELECT
              combined.*,
              row_number() OVER (ORDER BY combined._avail_bucket ASC, lower(combined.name) ASC, combined.name ASC, combined.raw_product_id ASC) AS sort_order
            FROM (
              (
                SELECT ti.*, 0 AS _avail_bucket
                FROM filtered ti
                WHERE EXISTS (SELECT 1 FROM available_products ap WHERE ap.raw_product_id = ti.raw_product_id)
                ORDER BY lower(ti.name) ASC, ti.name ASC, ti.raw_product_id ASC
                LIMIT ${pWindow}::int
              )
              UNION ALL
              (
                SELECT ti.*, 1 AS _avail_bucket
                FROM filtered ti
                WHERE NOT EXISTS (SELECT 1 FROM available_products ap WHERE ap.raw_product_id = ti.raw_product_id)
                ORDER BY lower(ti.name) ASC, ti.name ASC, ti.raw_product_id ASC
                LIMIT ${pWindow}::int
              )
            ) combined
            ORDER BY combined._avail_bucket ASC, lower(combined.name) ASC, combined.name ASC, combined.raw_product_id ASC
            LIMIT ${pLimit}::int OFFSET ${pOffset}::int
          )`;
        })()
      : `paged_keys AS (
          -- Rank narrow keys only (top-N sort in memory), then fetch full rows for the page.
          SELECT k.raw_product_id, row_number() OVER () AS sort_order
          FROM (
            SELECT ti.raw_product_id
            FROM filtered ti
            LEFT JOIN available_products ap ON ap.raw_product_id = ti.raw_product_id
            ORDER BY ${orderExpr}
            LIMIT ${pLimit}::int OFFSET ${pOffset}::int
          ) k
        ),
        paged AS (
          SELECT ti.*, pk.sort_order
          FROM paged_keys pk
          JOIN filtered ti ON ti.raw_product_id = pk.raw_product_id
        )`;

    sql = `
      WITH filtered AS NOT MATERIALIZED (
        SELECT ${itemSelectColumns}
        FROM tcg_items ti
        ${whereClause}
      ),
      ${totalsCte},
      ${availableProductsCte},
      ${pagedCte}
      SELECT
        ti.*,
        agg.image_url,
        agg.variant_count,
        agg.active_offer_count,
        agg.in_stock_offer_count,
        agg.retailer_count,
        agg.lowest_in_stock_price_cents,
        agg.lowest_in_stock_currency,
        agg.price_by_currency,
        totals.total
      FROM totals
      LEFT JOIN paged ti ON TRUE
      ${rollupLateral}
      ORDER BY ti.sort_order ASC NULLS LAST`;
  } else {
    let orderExpr: string;
    if (effectiveSort === "name_desc") {
      orderExpr = `lower(ti.name) DESC, ti.name DESC, ti.raw_product_id DESC`;
    } else if (effectiveSort === "newest" || effectiveSort === "id_desc") {
      orderExpr = `ti.raw_product_id DESC`;
    } else if (effectiveSort === "id_asc") {
      orderExpr = `ti.raw_product_id ASC`;
    } else {
      orderExpr = `lower(ti.name) ASC, ti.name ASC, ti.raw_product_id ASC`;
    }

    sql = `
      WITH filtered AS NOT MATERIALIZED (
        SELECT ${itemSelectColumns}
        FROM tcg_items ti
        ${whereClause}
      ),
      ${totalsCte},
      paged_keys AS (
        SELECT k.raw_product_id, row_number() OVER () AS sort_order
        FROM (
          SELECT ti.raw_product_id
          FROM filtered ti
          ORDER BY ${orderExpr}
          LIMIT ${pLimit}::int OFFSET ${pOffset}::int
        ) k
      ),
      paged AS (
        SELECT ti.*, pk.sort_order
        FROM paged_keys pk
        JOIN filtered ti ON ti.raw_product_id = pk.raw_product_id
      )
      SELECT
        ti.*,
        agg.image_url,
        agg.variant_count,
        agg.active_offer_count,
        agg.in_stock_offer_count,
        agg.retailer_count,
        agg.lowest_in_stock_price_cents,
        agg.lowest_in_stock_currency,
        agg.price_by_currency,
        totals.total
      FROM totals
      LEFT JOIN paged ti ON TRUE
      ${rollupLateral}
      ORDER BY ti.sort_order ASC NULLS LAST`;
  }

  const { rows } = await db.query<RawCardRow & { sort_order?: string }>(sql, pb.params);
  const total = Number(rows[0]?.total ?? 0);
  if (!Number.isSafeInteger(total)) {
    throw new Error("Invalid card search total count");
  }

  const cards = rows.filter(row => row.product_id !== null).map(mapCardRow);
  return {
    cards,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function findCardSummaryById(
  id: string,
  client: DatabaseExecutor = pool,
  market: CardMarket = "US",
): Promise<CardSummaryRecord | null> {
  const db: QueryExecutor = client;
  const useMarketRollups = await hasOptionalRelation("tcg_item_market_rollups", db);
  const rollupLateral = buildCurrencyRollupSubquery(null, market);
  const marketWhere = market === "US" ? `AND ${marketProductExistsSql(market, "ti", useMarketRollups)}` : "";
  const { rows } = await db.query<RawCardRow>(
    `SELECT
       ti.product_id::text AS product_id, ti.collectible_domain, ti.game, ti.product_category,
       ti.name, ti.set_code, ti.set_name, ti.collector_number, ti.rarity,
       ti.series, ti.edition, ti.artwork_variant, ti.is_promo, ti.sport, ti.league,
       ti.player_name, ti.team, ti.release_year, ti.parallel_name, ti.serial_numbered,
       ti.is_rookie, ti.is_autograph, ti.is_memorabilia, ti.pack_count, ti.cards_per_pack,
       ti.created_at, ti.updated_at,
       agg.image_url, agg.variant_count, agg.active_offer_count, agg.in_stock_offer_count,
       agg.retailer_count, agg.lowest_in_stock_price_cents, agg.lowest_in_stock_currency,
       agg.price_by_currency
     FROM tcg_items ti
     ${rollupLateral}
     WHERE ti.product_id = $1::bigint
       ${marketWhere}`,
    [id],
  );

  const row = rows[0];
  return row ? mapCardRow(row) : null;
}

export async function findCardById(
  id: string,
  client: DatabaseExecutor = pool,
  market: CardMarket = "US",
): Promise<CardDetailRecord | null> {
  const summary = await findCardSummaryById(id, client, market);
  if (!summary) return null;

  const variantsResult = await findCardVariantsInternal(
    id,
    { page: 1, limit: 100, sort: "id_asc", market },
    client,
    true,
  );
  return {
    ...summary,
    variants: variantsResult?.variants ?? [],
  };
}

interface RawVariantRow {
  variant_id: string;
  product_id: string;
  language: string | null;
  finish: string | null;
  image_url: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  active_offer_count: number;
  in_stock_offer_count: number;
  retailer_count: number;
  lowest_in_stock_price_cents: string | number | null;
  lowest_in_stock_currency: string | null;
  price_by_currency: RawCurrencyAggregate[] | null;
  total: string;
}

export async function findCardVariants(
  cardId: string,
  query: CardVariantsQuery,
  client: DatabaseExecutor = pool,
): Promise<{
  cardId: string;
  variants: CardVariantRecord[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
} | null> {
  return findCardVariantsInternal(cardId, query, client, false);
}

async function findCardVariantsInternal(
  cardId: string,
  query: CardVariantsQuery,
  client: DatabaseExecutor,
  skipExistsCheck: boolean,
): Promise<{
  cardId: string;
  variants: CardVariantRecord[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
} | null> {
  const market: CardMarket = query.market ?? "US";
  const db: QueryExecutor = client;
  if (!skipExistsCheck) {
    const useMarketRollups = await hasOptionalRelation("tcg_item_market_rollups", db);
    const exists = await db.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM tcg_items ti
         WHERE ti.product_id = $1::bigint
           AND ${marketProductExistsSql(market, "ti", useMarketRollups)}
       ) AS exists`,
      [cardId],
    );
    if (!exists.rows[0]?.exists) return null;
  }

  const offset = (query.page - 1) * query.limit;
  const pb = createParamBuilder();
  const pCardId = pb.add(cardId);
  const filters: string[] = [`tv.product_id = ${pCardId}::bigint`];

  if (market === "US") {
    filters.push(`EXISTS (
      SELECT 1 FROM listings l
      JOIN retailers r ON r.id = l.retailer_id
      WHERE l.variant_id = tv.variant_id
        AND l.listing_domain = 'TCG' AND l.is_active = TRUE AND r.is_active = TRUE
        AND l.match_status = 'MATCH' AND ${marketListingSqlPredicate(market, "r", "l")}
    )`);
  }

  if (query.language !== undefined) {
    filters.push(`tv.normalized_language = ${pb.add(normalizeCardText(query.language))}`);
  }
  if (query.finish !== undefined) {
    filters.push(`tv.normalized_finish = ${pb.add(normalizeCardText(query.finish))}`);
  }
  if (query.inStockOnly === true) {
    filters.push(`EXISTS (
      SELECT 1 FROM listings l
      JOIN retailers r ON r.id = l.retailer_id
      WHERE l.variant_id = tv.variant_id
        AND l.listing_domain = 'TCG' AND l.is_active = TRUE AND r.is_active = TRUE
        AND l.match_status = 'MATCH' AND l.latest_in_stock = TRUE
        AND l.latest_price_cents > 0
        AND COALESCE(l.available_quantity, 1) > 0
        AND l.last_checked_at IS NOT NULL
        AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
        AND ${marketListingSqlPredicate(market, "r", "l")}
    )`);
  }

  const orderBy =
    query.sort === "language_asc"
      ? `tv.normalized_language ASC, tv.normalized_finish ASC, tv.variant_id ASC`
      : query.sort === "price_asc"
        ? `vagg.lowest_in_stock_price_cents::bigint ASC NULLS LAST, tv.variant_id ASC`
        : query.sort === "offers_desc"
          ? `vagg.in_stock_offer_count DESC, tv.variant_id ASC`
          : `tv.variant_id ASC`;

  const pLimit = pb.add(query.limit);
  const pOffset = pb.add(offset);

  const { rows } = await db.query<RawVariantRow & { sort_order?: string }>(
    `WITH filtered AS NOT MATERIALIZED (
       SELECT
         tv.variant_id::text AS variant_id,
         tv.product_id::text AS product_id,
         tv.language,
         tv.normalized_language,
         tv.finish,
         tv.normalized_finish,
         COALESCE(pv.image_url, vagg.listing_image_url) AS image_url,
         tv.created_at,
         tv.updated_at,
         vagg.active_offer_count,
         vagg.in_stock_offer_count,
         vagg.retailer_count,
         vagg.lowest_in_stock_price_cents,
         vagg.lowest_in_stock_currency,
         vagg.price_by_currency
       FROM tcg_item_variants tv
       JOIN product_variants pv ON pv.id = tv.variant_id
       LEFT JOIN LATERAL (
         WITH offers AS (
           SELECT
             l.id AS listing_id,
             l.retailer_id,
             l.image_url,
             l.latest_price_cents,
             l.latest_currency,
             (
               l.latest_in_stock = TRUE
               AND l.latest_price_cents > 0
               AND COALESCE(l.available_quantity, 1) > 0
               AND l.latest_currency IS NOT NULL
               AND l.latest_currency <> 'UNKNOWN'
               AND l.last_checked_at IS NOT NULL
               AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
             ) AS is_priced_in_stock
           FROM listings l
           JOIN retailers r ON r.id = l.retailer_id
           WHERE l.variant_id = tv.variant_id
             AND l.listing_domain = 'TCG'
             AND l.is_active = TRUE
             AND r.is_active = TRUE
             AND l.match_status = 'MATCH'
             AND ${marketListingSqlPredicate(market, "r", "l")}
         ),
         per_currency AS (
           SELECT
             latest_currency AS currency,
             min(latest_price_cents)::bigint AS lowest_cents,
             max(latest_price_cents)::bigint AS highest_cents,
             count(listing_id)::int AS offer_count,
             count(DISTINCT retailer_id)::int AS retailer_count
           FROM offers
           WHERE is_priced_in_stock
           GROUP BY latest_currency
         )
         SELECT
           count(listing_id)::int AS active_offer_count,
           count(listing_id) FILTER (WHERE is_priced_in_stock)::int AS in_stock_offer_count,
           count(DISTINCT retailer_id) FILTER (WHERE is_priced_in_stock)::int AS retailer_count,
           max(image_url) AS listing_image_url,
           (SELECT lowest_cents::text FROM per_currency ORDER BY lowest_cents ASC, currency ASC LIMIT 1) AS lowest_in_stock_price_cents,
           (SELECT currency FROM per_currency ORDER BY lowest_cents ASC, currency ASC LIMIT 1) AS lowest_in_stock_currency,
           (
             SELECT COALESCE(
               json_agg(
                 json_build_object(
                   'currency', currency,
                   'lowestInStockPriceCents', lowest_cents,
                   'highestInStockPriceCents', highest_cents,
                   'inStockOfferCount', offer_count,
                   'retailerCount', retailer_count
                 )
                 ORDER BY lowest_cents ASC, currency ASC
               ),
               '[]'::json
             )
             FROM per_currency
           ) AS price_by_currency
         FROM offers
       ) vagg ON TRUE
       WHERE ${filters.join(" AND ")}
     ),
     totals AS (
       SELECT count(*)::text AS total FROM filtered
     ),
     paged AS (
       SELECT *, row_number() OVER (ORDER BY ${orderBy.replace(/vagg\./g, "").replace(/tv\./g, "")}) AS sort_order
       FROM filtered
       ORDER BY ${orderBy.replace(/vagg\./g, "").replace(/tv\./g, "")}
       LIMIT ${pLimit}::int OFFSET ${pOffset}::int
     )
     SELECT paged.*, totals.total
     FROM totals
     LEFT JOIN paged ON TRUE
     ORDER BY paged.sort_order ASC NULLS LAST`,
    pb.params,
  );

  const total = Number(rows[0]?.total ?? 0);
  const variants: CardVariantRecord[] = rows
    .filter(r => r.variant_id !== null)
    .map(r => ({
      variantId: r.variant_id,
      productId: r.product_id,
      language: r.language,
      finish: r.finish,
      imageUrl: r.image_url,
      activeOfferCount: Number(r.active_offer_count ?? 0),
      inStockOfferCount: Number(r.in_stock_offer_count ?? 0),
      retailerCount: Number(r.retailer_count ?? 0),
      lowestInStockPriceCents: toSafeCents(r.lowest_in_stock_price_cents),
      lowestInStockCurrency: r.lowest_in_stock_currency,
      priceByCurrency: Array.isArray(r.price_by_currency)
        ? r.price_by_currency.map(c => ({
            currency: c.currency,
            lowestInStockPriceCents: toSafeCents(c.lowestInStockPriceCents) ?? 0,
            highestInStockPriceCents: toSafeCents(c.highestInStockPriceCents) ?? 0,
            inStockOfferCount: Number(c.inStockOfferCount ?? 0),
            retailerCount: Number(c.retailerCount ?? 0),
          }))
        : [],
      createdAt: toIsoString(r.created_at),
      updatedAt: toIsoString(r.updated_at),
    }));

  return {
    cardId,
    variants,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

interface RawOfferCandidateDbRow {
  listing_id: string;
  variant_id: string;
  retailer_id: string;
  retailer_name: string;
  retailer_slug: string;
  offer_key: string;
  external_offer_id: string | null;
  title: string;
  card_name: string | null;
  set_code: string | null;
  set_name: string | null;
  collector_number: string | null;
  language: string | null;
  finish: string | null;
  is_graded: boolean;
  card_condition: string | null;
  grading_company: string | null;
  grade: string | null;
  collectible_domain: CollectibleDomain;
  game: string;
  product_category: ProductCategory;
  series: string | null;
  edition: string | null;
  rarity: string | null;
  artwork_variant: string | null;
  cert_number: string | null;
  barcode: string | null;
  available_quantity: number | null;
  sport: string | null;
  league: string | null;
  player_name: string | null;
  team: string | null;
  release_year: number | null;
  parallel_name: string | null;
  serial_numbered: string | null;
  is_rookie: boolean;
  is_autograph: boolean;
  is_memorabilia: boolean;
  is_promo: boolean;
  pack_count: number | null;
  cards_per_pack: number | null;
  url: string;
  image_url: string | null;
  match_status: string;
  latest_price_cents: string | null;
  latest_shipping_cents: string | null;
  latest_currency: string | null;
  latest_in_stock: boolean | null;
  last_seen_at: Date | string;
  last_checked_at: Date | string | null;
  observed_at: Date | string;
  age_seconds: number;
  is_fresh_24h: boolean;
}

export async function findCardOfferCandidates(
  cardId: string,
  query: CardOffersQuery,
  client: DatabaseExecutor = pool,
): Promise<{ card: CardSummaryRecord; candidates: CardOfferCandidateRow[] } | null> {
  const market: CardMarket = query.market ?? "US";
  const card = await findCardSummaryById(cardId, client, market);
  if (!card) return null;

  const pb = createParamBuilder();
  const filters: string[] = [
    `tv.product_id = ${pb.add(cardId)}::bigint`,
    `l.listing_domain = 'TCG'`,
    `l.is_active = TRUE`,
    `r.is_active = TRUE`,
    marketListingSqlPredicate(market, "r", "l"),
    // Persistence keeps placeholder-priced offers inactive; this also hides rows stored before 016.
    `NOT EXISTS (
       SELECT 1 FROM retailer_price_placeholders pp
       WHERE pp.retailer_id = l.retailer_id AND pp.currency = l.latest_currency AND pp.price_cents = l.latest_price_cents
     )`,
  ];

  if (query.variantId !== undefined) {
    filters.push(`tv.variant_id = ${pb.add(query.variantId)}::bigint`);
  }
  if (query.language !== undefined) {
    filters.push(`tv.normalized_language = ${pb.add(normalizeCardText(query.language))}`);
  }
  if (query.finish !== undefined) {
    filters.push(`tv.normalized_finish = ${pb.add(normalizeCardText(query.finish))}`);
  }
  if (query.edition !== undefined) {
    filters.push(`lower(COALESCE(l.edition, ti.edition, '')) = ${pb.add(normalizeCardText(query.edition))}`);
  }
  if (query.condition !== undefined) {
    filters.push(`l.card_condition = ${pb.add(query.condition)}`);
  }
  if (query.isGraded !== undefined) {
    filters.push(`l.is_graded = ${pb.add(query.isGraded)}`);
  }
  if (query.gradingCompany !== undefined) {
    filters.push(`l.is_graded = TRUE AND l.grading_company = ${pb.add(query.gradingCompany)}`);
  }
  if (query.grade !== undefined) {
    filters.push(`l.is_graded = TRUE AND lower(COALESCE(l.grade, '')) = ${pb.add(normalizeCardText(query.grade))}`);
  }

  const db: QueryExecutor = client;
  const hasShippingPolicies = await hasOptionalRelation("retailer_shipping_policies", db);
  const shippingPolicySelect = hasShippingPolicies
    ? `, rsp.country_code AS sp_country_code,
       rsp.currency AS sp_currency,
       rsp.policy_status AS sp_policy_status,
       rsp.flat_rate_cents::text AS sp_flat_rate_cents,
       rsp.free_shipping_threshold_cents::text AS sp_free_shipping_threshold_cents,
       rsp.minimum_order_cents::text AS sp_minimum_order_cents,
       rsp.shipping_method AS sp_shipping_method,
       rsp.exceptions_note AS sp_exceptions_note,
       rsp.source_url AS sp_source_url,
       rsp.verified_at AS sp_verified_at`
    : `, NULL::text AS sp_country_code,
       NULL::text AS sp_currency,
       NULL::text AS sp_policy_status,
       NULL::text AS sp_flat_rate_cents,
       NULL::text AS sp_free_shipping_threshold_cents,
       NULL::text AS sp_minimum_order_cents,
       NULL::text AS sp_shipping_method,
       NULL::text AS sp_exceptions_note,
       NULL::text AS sp_source_url,
       NULL::timestamptz AS sp_verified_at`;
  const shippingPolicyJoin = hasShippingPolicies
    ? `LEFT JOIN retailer_shipping_policies rsp
         ON rsp.retailer_id = r.id
        AND rsp.country_code = ${market === "US" ? "'US'" : "r.country_code"}
        AND rsp.currency = l.latest_currency`
    : "";

  const { rows } = await db.query<RawOfferCandidateDbRow & {
    sp_country_code: string | null;
    sp_currency: string | null;
    sp_policy_status: RetailerShippingPolicy["policyStatus"] | null;
    sp_flat_rate_cents: string | null;
    sp_free_shipping_threshold_cents: string | null;
    sp_minimum_order_cents: string | null;
    sp_shipping_method: string | null;
    sp_exceptions_note: string | null;
    sp_source_url: string | null;
    sp_verified_at: Date | string | null;
  }>(
    `SELECT
       l.id::text AS listing_id,
       tv.variant_id::text AS variant_id,
       r.id::text AS retailer_id,
       r.name AS retailer_name,
       r.slug AS retailer_slug,
       l.offer_key,
       l.external_offer_id,
       l.title,
       l.card_name,
       COALESCE(l.set_code, ti.set_code) AS set_code,
       COALESCE(l.set_name, ti.set_name) AS set_name,
       COALESCE(l.collector_number, ti.collector_number) AS collector_number,
       COALESCE(l.language, tv.language) AS language,
       COALESCE(l.finish, tv.finish) AS finish,
       l.is_graded,
       l.card_condition,
       l.grading_company,
       l.grade,
       COALESCE(l.collectible_domain, ti.collectible_domain) AS collectible_domain,
       COALESCE(l.game, ti.game) AS game,
       COALESCE(l.product_category, ti.product_category) AS product_category,
       COALESCE(l.series, ti.series) AS series,
       COALESCE(l.edition, ti.edition) AS edition,
       COALESCE(l.rarity, ti.rarity) AS rarity,
       l.artwork_variant AS artwork_variant,
       l.cert_number,
       l.barcode,
       l.available_quantity,
       COALESCE(l.sport, ti.sport) AS sport,
       COALESCE(l.league, ti.league) AS league,
       COALESCE(l.player_name, ti.player_name) AS player_name,
       COALESCE(l.team, ti.team) AS team,
       COALESCE(l.release_year, ti.release_year) AS release_year,
       COALESCE(l.parallel_name, ti.parallel_name) AS parallel_name,
       COALESCE(l.serial_numbered, ti.serial_numbered) AS serial_numbered,
       (l.is_rookie OR ti.is_rookie) AS is_rookie,
       (l.is_autograph OR ti.is_autograph) AS is_autograph,
       (l.is_memorabilia OR ti.is_memorabilia) AS is_memorabilia,
       ti.is_promo,
       ti.pack_count,
       ti.cards_per_pack,
       l.url,
       COALESCE(l.image_url, pv.image_url) AS image_url,
       l.match_status,
       l.latest_price_cents::text AS latest_price_cents,
       l.latest_shipping_cents::text AS latest_shipping_cents,
       l.latest_currency,
       l.latest_in_stock,
       l.last_seen_at,
       l.last_checked_at,
       COALESCE(l.last_checked_at, l.last_seen_at) AS observed_at,
       GREATEST(0, EXTRACT(EPOCH FROM (now() - COALESCE(l.last_checked_at, l.last_seen_at))))::float8 AS age_seconds,
       (
         l.last_checked_at IS NOT NULL
         AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
       ) AS is_fresh_24h
       ${shippingPolicySelect}
     FROM tcg_item_variants tv
     JOIN tcg_items ti ON ti.product_id = tv.product_id
     JOIN product_variants pv ON pv.id = tv.variant_id
     JOIN listings l ON l.variant_id = tv.variant_id
     JOIN retailers r ON r.id = l.retailer_id
     ${shippingPolicyJoin}
     WHERE ${filters.join(" AND ")}
     ORDER BY l.latest_price_cents ASC NULLS LAST, r.name ASC, l.id ASC`,
    pb.params,
  );

  const candidates: CardOfferCandidateRow[] = rows.map(row => ({
    listingId: row.listing_id,
    variantId: row.variant_id,
    retailerId: row.retailer_id,
    retailerName: row.retailer_name,
    retailerSlug: row.retailer_slug,
    offerKey: row.offer_key,
    externalOfferId: row.external_offer_id,
    title: row.title,
    cardName: row.card_name,
    setCode: row.set_code,
    setName: row.set_name,
    collectorNumber: row.collector_number,
    language: row.language,
    finish: row.finish,
    isGraded: row.is_graded,
    cardCondition: row.card_condition,
    gradingCompany: row.grading_company,
    grade: row.grade,
    collectibleDomain: row.collectible_domain,
    game: row.game,
    productCategory: row.product_category,
    series: row.series,
    edition: row.edition,
    rarity: row.rarity,
    artworkVariant: row.artwork_variant,
    certNumber: row.cert_number,
    barcode: row.barcode,
    availableQuantity: row.available_quantity,
    sport: row.sport,
    league: row.league,
    playerName: row.player_name,
    team: row.team,
    releaseYear: row.release_year,
    parallelName: row.parallel_name,
    serialNumbered: row.serial_numbered,
    isRookie: row.is_rookie,
    isAutograph: row.is_autograph,
    isMemorabilia: row.is_memorabilia,
    isPromo: row.is_promo,
    packCount: row.pack_count,
    cardsPerPack: row.cards_per_pack,
    url: row.url,
    imageUrl: row.image_url,
    matchStatus: row.match_status,
    priceCents: toSafeCents(row.latest_price_cents),
    shippingCents: toSafeCents(row.latest_shipping_cents),
    currency: row.latest_currency ?? "UNKNOWN",
    inStock: row.latest_in_stock,
    lastSeenAt: toIsoString(row.last_seen_at),
    lastCheckedAt: row.last_checked_at ? toIsoString(row.last_checked_at) : null,
    observedAt: toIsoString(row.observed_at),
    ageSeconds: Math.round(Number(row.age_seconds ?? 0)),
    isFresh24h: Boolean(row.is_fresh_24h),
    shippingPolicy:
      row.sp_policy_status && row.sp_country_code && row.sp_currency
        ? {
            retailerId: row.retailer_id,
            countryCode: row.sp_country_code,
            currency: row.sp_currency,
            policyStatus: row.sp_policy_status,
            flatRateCents: toSafeCents(row.sp_flat_rate_cents),
            freeShippingThresholdCents: toSafeCents(row.sp_free_shipping_threshold_cents),
            minimumOrderCents: toSafeCents(row.sp_minimum_order_cents),
            shippingMethod: row.sp_shipping_method,
            exceptionsNote: row.sp_exceptions_note,
            sourceUrl: row.sp_source_url,
            verifiedAt: row.sp_verified_at ? toIsoString(row.sp_verified_at) : null,
          }
        : null,
  }));

  return { card, candidates };
}

interface RawPriceHistoryDbRow {
  observation_id: string;
  listing_id: string;
  scrape_job_id: string;
  retailer_id: string;
  retailer_name: string;
  retailer_slug: string;
  variant_id: string;
  language: string | null;
  finish: string | null;
  card_condition: string | null;
  is_graded: boolean;
  grading_company: string | null;
  grade: string | null;
  price_cents: string;
  shipping_cents: string | null;
  currency: string;
  in_stock: boolean | null;
  observed_at: Date | string;
  previous_price_cents: string | null;
  previous_currency: string | null;
  total: string;
}

interface RawCurrencySummaryDbRow {
  currency: string;
  observation_count: number;
  historical_min_price_cents: string;
  historical_max_price_cents: string;
  historical_min_delivered_price_cents: string | null;
  latest_observed_price_cents: string;
  latest_observed_shipping_cents: string | null;
  latest_observed_in_stock: boolean | null;
  latest_observed_at: Date | string;
  observed_price_changes: number;
  observed_price_drops: number;
  observed_price_increases: number;
}

export async function findCardPriceHistory(
  cardId: string,
  query: CardPriceHistoryQuery,
  client: DatabaseExecutor = pool,
): Promise<CardPriceHistoryResult | null> {
  const market: CardMarket = query.market ?? "US";
  const card = await findCardSummaryById(cardId, client, market);
  if (!card) return null;

  const pb = createParamBuilder();
  const pCardId = pb.add(cardId);

  const postWindowFilters: string[] = [];
  if (query.from !== undefined) {
    postWindowFilters.push(`s.observed_at >= ${pb.add(query.from)}::timestamptz`);
  }
  if (query.to !== undefined) {
    postWindowFilters.push(`s.observed_at <= ${pb.add(query.to)}::timestamptz`);
  }
  if (query.currency !== undefined) {
    postWindowFilters.push(`s.currency = ${pb.add(query.currency)}`);
  }

  const innerFilters: string[] = [
    `tv.product_id = ${pCardId}::bigint`,
    `l.listing_domain = 'TCG'`,
    `r.is_active = TRUE`,
    marketHistorySqlPredicate(market, "r", "ph"),
    // Raw observations are kept as evidence, but only valid prices are public history: zero prices
    // and confirmed retailer placeholders (migration 016) are excluded before deltas are computed.
    `ph.price_cents > 0`,
    `NOT EXISTS (
       SELECT 1 FROM retailer_price_placeholders pp
       WHERE pp.retailer_id = ph.retailer_id AND pp.currency = ph.currency AND pp.price_cents = ph.price_cents
     )`,
  ];
  if (query.variantId !== undefined) {
    innerFilters.push(`tv.variant_id = ${pb.add(query.variantId)}::bigint`);
  }
  const retailerFilter = query.retailerId ?? query.retailer;
  if (retailerFilter !== undefined) {
    const parsedId = parseOptionalBigintId(retailerFilter);
    if (parsedId) {
      innerFilters.push(`r.id = ${pb.add(parsedId)}::bigint`);
    } else {
      innerFilters.push(`r.slug = ${pb.add(retailerFilter.trim().toLowerCase())}`);
    }
  }

  const outerWhere = postWindowFilters.length > 0 ? `WHERE ${postWindowFilters.join(" AND ")}` : "";
  const seriesCte = `
    WITH series AS (
      SELECT
        ph.id::text AS observation_id,
        ph.id AS raw_id,
        ph.listing_id::text AS listing_id,
        ph.scrape_job_id::text AS scrape_job_id,
        ph.retailer_id::text AS retailer_id,
        r.name AS retailer_name,
        r.slug AS retailer_slug,
        tv.variant_id::text AS variant_id,
        COALESCE(l.language, tv.language) AS language,
        COALESCE(l.finish, tv.finish) AS finish,
        l.card_condition,
        l.is_graded,
        l.grading_company,
        l.grade,
        ph.price_cents,
        ph.shipping_cents,
        ph.currency,
        ph.in_stock,
        ph.observed_at,
        lag(ph.price_cents) OVER w AS previous_price_cents,
        lag(ph.currency) OVER w AS previous_currency
      FROM price_history ph
      JOIN listings l ON l.id = ph.listing_id AND l.retailer_id = ph.retailer_id
      JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
      JOIN retailers r ON r.id = ph.retailer_id
      WHERE ${innerFilters.join(" AND ")}
      WINDOW w AS (PARTITION BY ph.listing_id ORDER BY ph.observed_at ASC, ph.id ASC)
    ),
    filtered AS (
      SELECT * FROM series s ${outerWhere}
    )`;

  const db: QueryExecutor = client;

  const summaryRes = await db.query<RawCurrencySummaryDbRow>(
    `${seriesCte}
     SELECT
       currency,
       count(*)::int AS observation_count,
       min(price_cents)::text AS historical_min_price_cents,
       max(price_cents)::text AS historical_max_price_cents,
       min(price_cents + shipping_cents) FILTER (WHERE shipping_cents IS NOT NULL)::text AS historical_min_delivered_price_cents,
       (array_agg(price_cents ORDER BY observed_at DESC, raw_id DESC))[1]::text AS latest_observed_price_cents,
       (array_agg(shipping_cents ORDER BY observed_at DESC, raw_id DESC))[1]::text AS latest_observed_shipping_cents,
       (array_agg(in_stock ORDER BY observed_at DESC, raw_id DESC))[1] AS latest_observed_in_stock,
       max(observed_at) AS latest_observed_at,
       count(*) FILTER (
         WHERE previous_currency = currency
           AND currency <> 'UNKNOWN'
           AND previous_price_cents IS NOT NULL
           AND price_cents <> previous_price_cents
       )::int AS observed_price_changes,
       count(*) FILTER (
         WHERE previous_currency = currency
           AND currency <> 'UNKNOWN'
           AND previous_price_cents IS NOT NULL
           AND price_cents < previous_price_cents
       )::int AS observed_price_drops,
       count(*) FILTER (
         WHERE previous_currency = currency
           AND currency <> 'UNKNOWN'
           AND previous_price_cents IS NOT NULL
           AND price_cents > previous_price_cents
       )::int AS observed_price_increases
     FROM filtered
     WHERE currency <> 'UNKNOWN'
     GROUP BY currency
     ORDER BY count(*) DESC, currency ASC`,
    pb.params,
  );

  const offset = (query.page - 1) * query.limit;
  const pLimit = pb.add(query.limit);
  const pOffset = pb.add(offset);
  const orderClause =
    query.sort === "observed_asc"
      ? "f.observed_at ASC, f.raw_id ASC"
      : "f.observed_at DESC, f.raw_id DESC";

  const pageRes = await db.query<RawPriceHistoryDbRow & { sort_order?: string }>(
    `${seriesCte},
     totals AS (
       SELECT count(*)::text AS total FROM filtered
     ),
     paged AS (
       SELECT
         f.observation_id, f.listing_id, f.scrape_job_id, f.retailer_id,
         f.retailer_name, f.retailer_slug, f.variant_id, f.language, f.finish,
         f.card_condition, f.is_graded, f.grading_company, f.grade,
         f.price_cents::text AS price_cents,
         f.shipping_cents::text AS shipping_cents,
         f.currency, f.in_stock, f.observed_at,
         f.previous_price_cents::text AS previous_price_cents,
         f.previous_currency,
         row_number() OVER (ORDER BY ${orderClause}) AS sort_order
       FROM filtered f
       ORDER BY ${orderClause}
       LIMIT ${pLimit}::int OFFSET ${pOffset}::int
     )
     SELECT paged.*, totals.total
     FROM totals
     LEFT JOIN paged ON TRUE
     ORDER BY paged.sort_order ASC NULLS LAST`,
    pb.params,
  );

  const total = Number(pageRes.rows[0]?.total ?? 0);
  const observations: CardPriceObservationRecord[] = pageRes.rows
    .filter(r => r.observation_id !== null)
    .map(r => {
      const priceCents = toSafeCents(r.price_cents)!;
      const shippingCents = toSafeCents(r.shipping_cents);
      const deliveredPriceCents =
        shippingCents !== null && Number.isSafeInteger(priceCents + shippingCents)
          ? priceCents + shippingCents
          : null;
      const sameCurrency = r.previous_currency === r.currency && r.currency !== "UNKNOWN";
      const prevCents = sameCurrency ? toSafeCents(r.previous_price_cents) : null;
      const priceDeltaCents = prevCents !== null ? priceCents - prevCents : null;
      return {
        observationId: r.observation_id,
        listingId: r.listing_id,
        scrapeJobId: r.scrape_job_id,
        retailerId: r.retailer_id,
        retailerName: r.retailer_name,
        retailerSlug: r.retailer_slug,
        variantId: r.variant_id,
        language: r.language,
        finish: r.finish,
        cardCondition: r.card_condition,
        isGraded: r.is_graded,
        gradingCompany: r.grading_company,
        grade: r.grade,
        priceCents,
        shippingCents,
        deliveredPriceCents,
        currency: r.currency,
        inStock: r.in_stock,
        observedAt: toIsoString(r.observed_at),
        previousPriceCents: prevCents,
        priceDeltaCents,
        isPriceChange: priceDeltaCents !== null && priceDeltaCents !== 0,
      };
    });

  const byCurrency: CurrencyHistorySummary[] = summaryRes.rows.map(row => {
    const latestPrice = toSafeCents(row.latest_observed_price_cents)!;
    const latestShipping = toSafeCents(row.latest_observed_shipping_cents);
    return {
      currency: row.currency,
      observationCount: Number(row.observation_count),
      historicalMinPriceCents: toSafeCents(row.historical_min_price_cents)!,
      historicalMaxPriceCents: toSafeCents(row.historical_max_price_cents)!,
      historicalMinDeliveredPriceCents: toSafeCents(row.historical_min_delivered_price_cents),
      latestObservedPriceCents: latestPrice,
      latestObservedShippingCents: latestShipping,
      latestObservedDeliveredPriceCents:
        latestShipping !== null && Number.isSafeInteger(latestPrice + latestShipping)
          ? latestPrice + latestShipping
          : null,
      latestObservedInStock: row.latest_observed_in_stock,
      latestObservedAt: toIsoString(row.latest_observed_at),
      observedPriceChanges: Number(row.observed_price_changes),
      observedPriceDrops: Number(row.observed_price_drops),
      observedPriceIncreases: Number(row.observed_price_increases),
    };
  });

  const singleCurrency = byCurrency.length === 1 ? byCurrency[0]! : null;
  const totalPriceChanges = byCurrency.reduce((acc, c) => acc + c.observedPriceChanges, 0);

  return {
    card,
    summary: {
      totalObservations: total,
      mixedCurrencies: byCurrency.length > 1,
      historicalMinPriceCents: singleCurrency?.historicalMinPriceCents ?? null,
      historicalMaxPriceCents: singleCurrency?.historicalMaxPriceCents ?? null,
      historicalMinDeliveredPriceCents: singleCurrency?.historicalMinDeliveredPriceCents ?? null,
      latestObservedPriceCents: singleCurrency?.latestObservedPriceCents ?? null,
      latestObservedCurrency: singleCurrency?.currency ?? null,
      latestObservedAt: singleCurrency?.latestObservedAt ?? null,
      observedPriceChanges: totalPriceChanges,
      byCurrency,
    },
    observations,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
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
  /** Rarities recorded in the catalog, most common first. Empty when no listed card has one. */
  rarities: Array<{ rarity: string; itemCount: number }>;
  retailers: Array<{ id: string; name: string; slug: string }>;
}

export async function getCardCatalogStats(
  client: DatabaseExecutor = pool,
  market: CardMarket = "US",
): Promise<CardCatalogStats> {
  const db: QueryExecutor = client;
  const useMarketRollups = await hasOptionalRelation("tcg_item_market_rollups", db);
  const itemMarketFilter = marketProductExistsSql(market, "ti", useMarketRollups);
  const retailerMarketFilter = marketRetailerSqlPredicate(market, "r");
  const listingMarketFilter = marketListingSqlPredicate(market, "r", "l");

  const { rows: rarityRows } = await db.query<{ rarity: string; item_count: number }>(`
    SELECT min(ti.rarity) AS rarity, count(*)::int AS item_count
    FROM tcg_items ti
    WHERE ti.rarity IS NOT NULL AND ${itemMarketFilter}
    GROUP BY lower(ti.rarity)
    ORDER BY item_count DESC, rarity ASC
    LIMIT 40`);
  const rarities = rarityRows.map(r => ({ rarity: r.rarity, itemCount: r.item_count }));

  if (market === "US" && useMarketRollups) {
    const [rollupCountsRes, listingCountsRes, breakdownsRes, retailersRes] = await Promise.all([
      db.query<{
        total_items: number;
        total_variants: number;
        registered_retailers: number;
        active_listings: number;
      }>(`
        SELECT
          (SELECT count(*)::int FROM tcg_item_market_rollups WHERE us_active_offer_count > 0) AS total_items,
          (SELECT COALESCE(sum(us_variant_count), 0)::int FROM tcg_item_market_rollups WHERE us_active_offer_count > 0) AS total_variants,
          (SELECT count(*)::int FROM retailers r WHERE ${retailerMarketFilter}) AS registered_retailers,
          (SELECT COALESCE(sum(us_active_offer_count), 0)::int FROM tcg_item_market_rollups WHERE us_active_offer_count > 0) AS active_listings
      `),
      db.query<{ in_stock_listings: number }>(`
        SELECT count(*)::int AS in_stock_listings
        FROM listings l
        JOIN retailers r ON r.id = l.retailer_id
        WHERE r.is_active = TRUE
          AND r.country_code = 'US'
          AND l.listing_domain = 'TCG'
          AND l.is_active = TRUE
          AND l.match_status = 'MATCH'
          AND l.latest_currency = 'USD'
          AND l.latest_in_stock = TRUE
          AND l.latest_price_cents > 0
          AND COALESCE(l.available_quantity, 1) > 0
          AND l.last_checked_at IS NOT NULL
          AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
      `),
      db.query<{ domain: CollectibleDomain; game: string | null; item_count: number }>(`
        SELECT ti.collectible_domain AS domain, ti.game, count(*)::int AS item_count
        FROM tcg_item_market_rollups mr
        JOIN tcg_items ti ON ti.product_id = mr.product_id
        WHERE mr.us_active_offer_count > 0
        GROUP BY GROUPING SETS ((ti.collectible_domain), (ti.collectible_domain, ti.game))
      `),
      db.query<{ id: string; name: string; slug: string }>(`
        SELECT r.id::text AS id, r.name, r.slug
        FROM retailers r
        WHERE r.is_active = TRUE
          AND r.country_code = 'US'
          AND EXISTS (
            SELECT 1 FROM listings l
            WHERE l.retailer_id = r.id
              AND l.listing_domain = 'TCG'
              AND l.is_active = TRUE
              AND l.match_status = 'MATCH'
              AND l.latest_currency = 'USD'
          )
        ORDER BY r.name ASC, r.id ASC
      `),
    ]);

    const domains = breakdownsRes.rows
      .filter(r => r.game === null)
      .map(r => ({ domain: r.domain, itemCount: r.item_count }))
      .sort((a, b) => b.itemCount - a.itemCount || a.domain.localeCompare(b.domain));
    const games = breakdownsRes.rows
      .filter((r): r is { domain: CollectibleDomain; game: string; item_count: number } => r.game !== null)
      .map(r => ({ domain: r.domain, game: r.game, itemCount: r.item_count }))
      .sort((a, b) => b.itemCount - a.itemCount || a.game.localeCompare(b.game));

    const rc = rollupCountsRes.rows[0]!;
    return {
      totalItems: rc.total_items,
      totalVariants: rc.total_variants,
      registeredRetailers: rc.registered_retailers,
      stockedRetailers: retailersRes.rows.length,
      activeListings: rc.active_listings,
      inStockListings: listingCountsRes.rows[0]?.in_stock_listings ?? 0,
      domains,
      games,
      rarities,
      retailers: retailersRes.rows,
    };
  }

  const variantMarketFilter =
    market === "US"
      ? `EXISTS (
          SELECT 1 FROM listings l
          JOIN retailers r ON r.id = l.retailer_id
          WHERE l.variant_id = tv.variant_id
            AND l.listing_domain = 'TCG'
            AND l.is_active = TRUE
            AND l.match_status = 'MATCH'
            AND l.latest_currency = 'USD'
            AND r.is_active = TRUE
            AND r.country_code = 'US'
        )`
      : "TRUE";

  const [countsRes, domainsRes, gamesRes, retailersRes] = await Promise.all([
    db.query<{
      total_items: number;
      total_variants: number;
      registered_retailers: number;
      stocked_retailers: number;
      active_listings: number;
      in_stock_listings: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM tcg_items ti WHERE ${itemMarketFilter}) AS total_items,
        (SELECT count(*)::int FROM tcg_item_variants tv WHERE ${variantMarketFilter}) AS total_variants,
        (SELECT count(*)::int FROM retailers r WHERE ${retailerMarketFilter}) AS registered_retailers,
        (
          SELECT count(DISTINCT l.retailer_id)::int
          FROM listings l
          JOIN retailers r ON r.id = l.retailer_id
          WHERE r.is_active = TRUE
            AND ${retailerMarketFilter}
            AND l.listing_domain = 'TCG'
            AND l.is_active = TRUE
            AND l.match_status = 'MATCH'
            AND ${listingMarketFilter}
        ) AS stocked_retailers,
        (
          SELECT count(*)::int
          FROM listings l
          JOIN retailers r ON r.id = l.retailer_id
          WHERE r.is_active = TRUE
            AND ${retailerMarketFilter}
            AND l.listing_domain = 'TCG'
            AND l.is_active = TRUE
            AND l.match_status = 'MATCH'
            AND ${listingMarketFilter}
        ) AS active_listings,
        (
          SELECT count(*)::int
          FROM listings l
          JOIN retailers r ON r.id = l.retailer_id
          WHERE r.is_active = TRUE
            AND ${retailerMarketFilter}
            AND l.listing_domain = 'TCG'
            AND l.is_active = TRUE
            AND l.match_status = 'MATCH'
            AND ${listingMarketFilter}
            AND l.latest_in_stock = TRUE
            AND l.latest_price_cents > 0
            AND COALESCE(l.available_quantity, 1) > 0
            AND l.last_checked_at IS NOT NULL
            AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
        ) AS in_stock_listings
    `),
    db.query<{ domain: CollectibleDomain; item_count: number }>(`
      SELECT ti.collectible_domain AS domain, count(*)::int AS item_count
      FROM tcg_items ti
      WHERE ${itemMarketFilter}
      GROUP BY ti.collectible_domain
      ORDER BY item_count DESC, ti.collectible_domain ASC
    `),
    db.query<{ domain: CollectibleDomain; game: string; item_count: number }>(`
      SELECT ti.collectible_domain AS domain, ti.game, count(*)::int AS item_count
      FROM tcg_items ti
      WHERE ${itemMarketFilter}
      GROUP BY ti.collectible_domain, ti.game
      ORDER BY item_count DESC, ti.game ASC
    `),
    db.query<{ id: string; name: string; slug: string }>(`
      SELECT r.id::text AS id, r.name, r.slug
      FROM retailers r
      WHERE r.is_active = TRUE
        AND ${retailerMarketFilter}
        AND EXISTS (
          SELECT 1 FROM listings l
          WHERE l.retailer_id = r.id
            AND l.listing_domain = 'TCG'
            AND l.is_active = TRUE
            AND l.match_status = 'MATCH'
            AND ${listingMarketFilter}
        )
      ORDER BY r.name ASC, r.id ASC
    `),
  ]);

  const counts = countsRes.rows[0]!;
  return {
    totalItems: counts.total_items,
    totalVariants: counts.total_variants,
    registeredRetailers: counts.registered_retailers,
    stockedRetailers: counts.stocked_retailers,
    activeListings: counts.active_listings,
    inStockListings: counts.in_stock_listings,
    domains: domainsRes.rows.map(r => ({ domain: r.domain, itemCount: r.item_count })),
    games: gamesRes.rows.map(r => ({ domain: r.domain, game: r.game, itemCount: r.item_count })),
    rarities,
    retailers: retailersRes.rows,
  };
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

const SUGGESTION_CACHE_MAX_ENTRIES = 500;
const SUGGESTION_CACHE_TTL_MS = 60_000;
const suggestionCache = new Map<
  string,
  { expiresAt: number; value: CardSearchSuggestionsResult }
>();

function escapeSqlLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, ch => `\\${ch}`);
}

export function clearCardSuggestionCache(): void {
  suggestionCache.clear();
}

export async function getCardSearchSuggestions(
  query: CardSuggestionsQuery,
  client: DatabaseExecutor = pool,
): Promise<CardSearchSuggestionsResult> {
  const market: CardMarket = query.market ?? "US";
  const normalizedQuery = normalizeCardText(query.q);
  const limit = query.limit;
  const cacheKey = `${market}|${normalizedQuery}|${query.domain ?? ""}|${query.game ?? ""}|${query.category ?? ""}|${limit}`;

  if (client === pool) {
    const cached = suggestionCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    if (cached) {
      suggestionCache.delete(cacheKey);
    }
  }

  const db: QueryExecutor = client;
  const useMarketRollups = await hasOptionalRelation("tcg_item_market_rollups", db);
  const pb = createParamBuilder();
  const baseFilters: string[] = [];
  if (market === "US") {
    baseFilters.push(marketProductExistsSql(market, "ti", useMarketRollups));
  }
  if (query.domain !== undefined) {
    baseFilters.push(`ti.collectible_domain = ${pb.add(query.domain)}`);
  }
  if (query.game !== undefined) {
    baseFilters.push(`ti.game = ${pb.add(query.game)}`);
  }
  if (query.category !== undefined) {
    baseFilters.push(`ti.product_category = ${pb.add(query.category)}`);
  }
  const baseWherePrefix = baseFilters.length > 0 ? `${baseFilters.join(" AND ")} AND ` : "";

  const escapedNorm = escapeSqlLikePattern(normalizedQuery);
  const pNorm = pb.add(normalizedQuery);
  const pPrefix = pb.add(`${escapedNorm}%`);
  const pLimit = pb.add(limit);

  const tokens = normalizedQuery
    .split(" ")
    .map(t => t.trim())
    .filter(Boolean)
    .slice(0, 5);

  const containsTokenPredicates: string[] = [];
  if (tokens.length > 1) {
    const firstTokenEscaped = escapeSqlLikePattern(tokens[0]!);
    containsTokenPredicates.push(
      `ti.normalized_name LIKE ${pb.add(`%${firstTokenEscaped}%`)} ESCAPE '\\'`,
    );
    for (const token of tokens) {
      containsTokenPredicates.push(
        `strpos(replace(ti.normalized_name, '-', ' '), ${pb.add(token)}) > 0`,
      );
    }
  } else {
    containsTokenPredicates.push(
      `ti.normalized_name LIKE ${pb.add(`%${escapedNorm}%`)} ESCAPE '\\'`,
    );
  }

  const sql = `
    WITH prefix_raw AS MATERIALIZED (
      SELECT
        ti.product_id,
        ti.name,
        ti.normalized_name,
        ti.collectible_domain,
        ti.game
      FROM tcg_items ti
      WHERE ${baseWherePrefix}ti.normalized_name LIKE ${pPrefix} ESCAPE '\\'
    ),
    prefix_matches AS (
      SELECT
        normalized_name,
        min(name) AS display_name,
        min(product_id)::text AS sample_product_id,
        min(collectible_domain) AS collectible_domain,
        min(game) AS game,
        count(*)::int AS item_count,
        CASE WHEN normalized_name = ${pNorm} THEN 0 ELSE 1 END AS match_tier,
        1.0::float8 AS sim_score
      FROM prefix_raw
      GROUP BY normalized_name
      ORDER BY match_tier ASC, length(normalized_name) ASC, count(*) DESC, normalized_name ASC
      LIMIT 12
    ),
    contains_matches AS (
      SELECT
        ti.normalized_name,
        min(ti.name) AS display_name,
        min(ti.product_id)::text AS sample_product_id,
        min(ti.collectible_domain) AS collectible_domain,
        min(ti.game) AS game,
        count(*)::int AS item_count,
        2 AS match_tier,
        public.similarity(ti.normalized_name, ${pNorm})::float8 AS sim_score
      FROM tcg_items ti
      WHERE ${baseWherePrefix}length(${pNorm}) >= 3
        AND (${containsTokenPredicates.join(" AND ")})
        AND ti.normalized_name NOT LIKE ${pPrefix} ESCAPE '\\'
      GROUP BY ti.normalized_name
      ORDER BY sim_score DESC, length(ti.normalized_name) ASC, count(*) DESC
      LIMIT 12
    ),
    fuzzy_matches AS (
      SELECT
        ti.normalized_name,
        min(ti.name) AS display_name,
        min(ti.product_id)::text AS sample_product_id,
        min(ti.collectible_domain) AS collectible_domain,
        min(ti.game) AS game,
        count(*)::int AS item_count,
        3 AS match_tier,
        public.similarity(ti.normalized_name, ${pNorm})::float8 AS sim_score
      FROM tcg_items ti
      WHERE ${baseWherePrefix}length(${pNorm}) >= 3
        AND ti.normalized_name OPERATOR(public.%) ${pNorm}
      GROUP BY ti.normalized_name
      ORDER BY sim_score DESC, length(ti.normalized_name) ASC, count(*) DESC
      LIMIT 12
    ),
    combined AS (
      SELECT * FROM prefix_matches
      UNION ALL
      SELECT * FROM contains_matches
      UNION ALL
      SELECT * FROM fuzzy_matches
    ),
    deduped AS (
      SELECT DISTINCT ON (normalized_name)
        normalized_name,
        display_name,
        sample_product_id,
        collectible_domain,
        game,
        item_count,
        match_tier,
        sim_score
      FROM combined
      ORDER BY normalized_name, match_tier ASC, sim_score DESC
    )
    SELECT
      normalized_name,
      display_name,
      sample_product_id,
      collectible_domain,
      game,
      item_count,
      match_tier,
      sim_score
    FROM deduped
    ORDER BY match_tier ASC, sim_score DESC, length(normalized_name) ASC, item_count DESC, display_name ASC
    LIMIT ${pLimit}::int
  `;

  const res = await db.query<{
    normalized_name: string;
    display_name: string;
    sample_product_id: string;
    collectible_domain: CollectibleDomain;
    game: string;
    item_count: number;
    match_tier: number;
    sim_score: number;
  }>(sql, pb.params);

  const matchTypes: Record<number, SuggestionMatchType> = {
    0: "EXACT",
    1: "PREFIX",
    2: "CONTAINS",
    3: "FUZZY",
  };

  const suggestions: CardSearchSuggestionItem[] = res.rows.map(row => ({
    text: row.display_name,
    normalizedText: row.normalized_name,
    sampleProductId: row.sample_product_id,
    collectibleDomain: row.collectible_domain,
    game: row.game,
    itemCount: row.item_count,
    matchType: matchTypes[row.match_tier] ?? "FUZZY",
    similarity: Number(row.sim_score.toFixed(4)),
  }));

  const hasDirectMatch = suggestions.some(s => s.matchType !== "FUZZY");
  const topFuzzy = suggestions[0];
  const didYouMean =
    !hasDirectMatch && topFuzzy && topFuzzy.similarity >= 0.35 ? topFuzzy.text : null;

  const result: CardSearchSuggestionsResult = {
    query: query.q,
    normalizedQuery,
    didYouMean,
    suggestions,
  };

  if (client === pool) {
    if (suggestionCache.size >= SUGGESTION_CACHE_MAX_ENTRIES) {
      const oldestKey = suggestionCache.keys().next().value;
      if (oldestKey !== undefined) {
        suggestionCache.delete(oldestKey);
      }
    }
    suggestionCache.set(cacheKey, {
      expiresAt: Date.now() + SUGGESTION_CACHE_TTL_MS,
      value: result,
    });
  }

  return result;
}
