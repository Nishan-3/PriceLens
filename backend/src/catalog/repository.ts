import { pool as masterPool } from "../config/database.js";
import { findCardOfferCandidates } from "../repositories/cardRepository.js";
import type { CardOfferCandidateRow } from "../repositories/cardRepository.js";
import {
  buildCardOffersComparison,
  toOfferView,
  type ComparableOfferView,
  type ComparisonGroupView,
  type OfferEligibilityReason,
} from "../services/cardComparisonService.js";
import { publicCatalog, snapshotMode } from "./config.js";
import { db } from "./database.js";
import { BUCKETS, COND_STORES } from "./offerPack.js";
import type { CatalogSearchQuery, CatalogSuggestQuery } from "./schema.js";
import { CATALOG_VERSION, dictionaries, identityGroups, NOT_IDENTITY, unpackCandidates } from "./snapshot.js";
import { likeEscape, normalizeSearchText, splitGameAlias } from "./text.js";

export interface CatalogPrice {
  cents: number;
  currency: string;
  /** When the store was last seen charging this price. */
  observedAt: string;
  /** True only for an in-stock offer checked in the last 24 hours. Anything else is history. */
  isCurrent: boolean;
  /** Stores with a current offer; 0 when the price is historical. */
  inStockStores: number;
}

export interface CatalogItem {
  /** "123" for a catalog card, "s456" for an item listed by one store and not matched to a card. */
  id: string;
  kind: "CARD" | "STORE_ITEM";
  domain: string;
  game: string;
  category: "SINGLE" | "SEALED";
  name: string;
  setName: string | null;
  setCode: string | null;
  number: string | null;
  rarity: string | null;
  edition: string | null;
  artwork: string | null;
  note: string | null;
  year: number | null;
  isPromo: boolean;
  imageUrl: string | null;
  /** Independent stores listing this item. */
  storeCount: number;
  storeName: string | null;
  price: CatalogPrice | null;
}

interface ItemRow {
  id: string;
  domain: string;
  game: string;
  category: "SINGLE" | "SEALED";
  name: string;
  set_name: string | null;
  set_code: string | null;
  number: string | null;
  rarity: string | null;
  edition: string | null;
  artwork: string | null;
  note: string | null;
  year: number | null;
  promo: boolean;
  image: string | null;
  stores: number;
  store_name: string | null;
  currency: string | null;
  low_cents: string | null;
  low_at: Date | null;
  now_cents: string | null;
  now_at: Date | null;
  now_stores: number;
  is_current: boolean | null;
}

const FRESH = (alias: string) => `${alias}.now_at > now() - interval '24 hours'`;
const ITEM_COLUMNS = `i.id::text, i.domain, i.game, i.category, i.name, i.set_name, i.set_code, i.number, i.rarity, i.edition, i.artwork, i.note, i.year,
  i.promo, i.image, i.stores, s.name AS store_name`;
const priceColumns = (alias: string) =>
  `${alias}.currency, ${alias}.low_cents::text, ${alias}.low_at, ${alias}.now_cents::text, ${alias}.now_at, ${alias}.now_stores, ${FRESH(alias)} AS is_current`;

/** Price columns are bigint text; every stored price fits a safe integer (database CHECK). */
function toPrice(r: ItemRow): CatalogPrice | null {
  const current = r.is_current === true;
  const cents = current ? r.now_cents : r.low_cents;
  const at = current ? r.now_at : r.low_at;
  if (cents === null || at === null || r.currency === null) return null;
  return { cents: Number(cents), currency: r.currency, observedAt: at.toISOString(), isCurrent: current, inStockStores: current ? r.now_stores : 0 };
}

function toItem(r: ItemRow): CatalogItem {
  const storeItem = r.id.startsWith("-");
  return {
    id: storeItem ? `s${r.id.slice(1)}` : r.id,
    kind: storeItem ? "STORE_ITEM" : "CARD",
    domain: r.domain,
    game: r.game,
    category: r.category,
    name: r.name,
    setName: r.set_name,
    setCode: r.set_code,
    number: r.number,
    rarity: r.rarity,
    edition: r.edition,
    artwork: r.artwork,
    note: r.note,
    year: r.year,
    isPromo: r.promo,
    imageUrl: r.image,
    storeCount: r.stores,
    storeName: r.store_name,
    price: toPrice(r),
  };
}

/** Public id ("123" / "s456") to the signed index id. */
export function indexId(id: string): string {
  return id.startsWith("s") ? `-${id.slice(1)}` : id;
}

const COUNT_TTL_MS = 5 * 60_000;
const countCache = new Map<string, { at: number; total: Promise<number> }>();

/** Totals are cached per filter: they only change when the index is rebuilt or a price ages out. */
function cachedCount(sql: string, params: unknown[]): Promise<number> {
  const key = JSON.stringify([sql, params]);
  const hit = countCache.get(key);
  if (hit && Date.now() - hit.at < COUNT_TTL_MS) return hit.total;
  if (countCache.size >= 1000) countCache.clear();
  const total = db().query<{ n: string }>(sql, params).then(r => Number(r.rows[0]!.n));
  total.catch(() => countCache.delete(key));
  countCache.set(key, { at: Date.now(), total });
  return total;
}

/** Totals the build already counted, for lists narrowed by nothing but game, domain or type. */
async function knownTotal(q: CatalogSearchQuery): Promise<number | null> {
  if (!publicCatalog() || q.q || q.set || q.condition || q.minStores || q.inStock || q.minPriceCents !== undefined || q.maxPriceCents !== undefined) return null;
  return (await catalogSummary()).games.filter(g => (!q.game || g.game === q.game) && (!q.domain || g.domain === q.domain))
    .reduce((n, g) => n + (q.category === "SEALED" ? g.sealed : q.category === "SINGLE" ? g.products - g.sealed : g.products), 0);
}

export interface CatalogPage {
  items: CatalogItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export async function searchCatalog(query: CatalogSearchQuery): Promise<CatalogPage> {
  const params: unknown[] = [];
  const add = (v: unknown) => `$${params.push(v)}`;
  const where: string[] = [];

  // A condition or grader narrows to that bucket's own prices, so an NM filter never shows a DMG price.
  const bucketed = query.condition !== undefined;
  const p = bucketed ? "b" : "i";
  // The compact catalog keeps every bucket of a product in one array instead of one row per bucket.
  const cell = snapshotMode() && bucketed ? `i.cond[${BUCKETS.indexOf(query.condition!) + 1}]` : null;
  const from = cell
    ? `(SELECT i.*, i.id AS item_id, ${cell} / ${COND_STORES} AS cond_cents, ${cell} % ${COND_STORES} AS cond_stores FROM item i WHERE ${cell} IS NOT NULL) i
       CROSS JOIN LATERAL (SELECT i.id AS item_id, i.currency, i.cond_cents AS show_cents, i.cond_stores AS stores, i.now_at) b`
    : bucketed ? "item_bucket b JOIN item i ON i.id = b.item_id" : "item i";
  if (bucketed && !cell) where.push(`b.bucket = ${add(query.condition)}`);

  let text = query.q ? normalizeSearchText(query.q) : "";
  let game = query.game;
  if (text && !game) {
    const alias = splitGameAlias(text);
    if (alias.game) {
      game = alias.game;
      text = alias.rest;
    }
  }
  for (const token of text.split(" ").filter(Boolean).slice(0, 8)) where.push(`i.search_text LIKE ${add(`% ${likeEscape(token)}%`)}`);
  // Punctuation-only input matches nothing rather than everything.
  if (query.q && !text && !game) where.push("FALSE");
  if (game) where.push(`i.game = ${add(game)}`);
  if (query.domain) where.push(`i.domain = ${add(query.domain)}`);
  if (query.category) where.push(`i.category = ${add(query.category)}`);
  if (query.set) {
    const set = add(`%${likeEscape(normalizeSearchText(query.set))}%`);
    // A set name is part of the search text, so the second test changes nothing but can use its index.
    where.push(`i.id > 0 AND i.set_norm LIKE ${set} AND i.search_text LIKE ${set}`);
  }
  if (query.minStores) where.push(`${p}.stores >= ${add(query.minStores)}`);
  if (query.inStock) where.push(FRESH(p));
  if (query.minPriceCents !== undefined || query.maxPriceCents !== undefined) {
    where.push(`${p}.currency = 'USD'`);
    if (query.minPriceCents !== undefined) where.push(`${p}.show_cents >= ${add(query.minPriceCents)}`);
    if (query.maxPriceCents !== undefined) where.push(`${p}.show_cents <= ${add(query.maxPriceCents)}`);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const countParams = [...params];
  const countAll = () => cachedCount(`SELECT count(*) AS n FROM ${from} ${whereSql}`, countParams);
  const known = await knownTotal(query);
  // Every statement counts against the hosted plan, and a filtered page has to find all its matches anyway, so it counts them too.
  const inline = publicCatalog() && !cell && known === null;
  const total = known !== null ? known : inline ? null : countAll();

  // When no card has a second store, "most stores" says nothing, so the most valuable products lead instead.
  const single = snapshotMode() && (await catalogSummary()).multiStoreCards === 0;
  const sort = query.sort ?? (text ? "relevance" : single ? "price_desc" : "popular");
  // US dollar prices first: amounts in different currencies are never ranked against each other.
  const usdFirst = `(${p}.currency IS DISTINCT FROM 'USD')`;
  const id = bucketed ? "b.item_id" : "i.id";
  const popular = single ? `${usdFirst}, ${p}.show_cents DESC NULLS LAST, i.id DESC` : "i.stores DESC, i.offers DESC, i.id DESC";
  let order: string;
  if (sort === "price_asc") order = `${usdFirst}, ${p}.show_cents, ${id} DESC`;
  else if (sort === "price_desc") order = `${usdFirst}, ${p}.show_cents DESC NULLS LAST, ${id} DESC`;
  else if (sort === "name_asc") order = "i.name_norm, i.id DESC";
  else if (sort === "relevance" && text) {
    const t = add(text);
    // Cards nobody has a price for come after every match that has one.
    order = `(${p}.show_cents IS NULL), CASE WHEN i.name_norm = ${t} THEN 0 WHEN starts_with(i.name_norm, ${t} || ' ') THEN 1 WHEN strpos(' ' || i.name_norm, ' ' || ${t}) > 0 THEN 2 ELSE 3 END,
      (i.id > 0) DESC, ${popular}`;
  } else order = popular;

  // Rank ids only, then read the 24 full rows.
  const limit = add(query.limit);
  const offset = add((query.page - 1) * query.limit);
  const page = cell ? snapshotBucketPage(query.condition!, cell, from, whereSql, order, limit, offset, params) : db().query<ItemRow & { matches?: string }>(
    `SELECT ${ITEM_COLUMNS}, ${priceColumns(p)}${inline ? ", k.matches" : ""}
     FROM (SELECT ${id} AS id, row_number() OVER () AS rank${inline ? ", matches" : ""} FROM
       (SELECT ${bucketed ? "b.item_id, i.id" : "i.id"}${inline ? ", count(*) OVER () AS matches" : ""} FROM ${from} ${whereSql} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}) ${bucketed ? "b" : "i"}) k
     JOIN item i ON i.id = k.id ${bucketed ? "JOIN item_bucket b ON b.item_id = k.id AND b.bucket = $1" : ""}
     LEFT JOIN store s ON s.id = i.retailer_id
     ORDER BY k.rank`,
    params,
  );
  const [counted, rows] = await Promise.all([total, page]);
  const matches = (rows.rows[0] as { matches?: string } | undefined)?.matches;
  // Past the last page there is no row to carry the total.
  const count = counted ?? (matches !== undefined ? Number(matches) : query.page === 1 ? 0 : await countAll());
  return {
    items: rows.rows.map(toItem),
    pagination: { page: query.page, limit: query.limit, total: count, totalPages: Math.ceil(count / query.limit) },
  };
}

/** Rows for a condition filter: that condition's lowest price and its date come from the product's own offers. */
async function snapshotBucketPage(
  bucket: string, cell: string, from: string, whereSql: string, order: string, limit: string, offset: string, params: unknown[],
): Promise<{ rows: ItemRow[] }> {
  const { rows } = await db().query<ItemRow & { pack: Buffer; version: string }>(
    `SELECT ${ITEM_COLUMNS}, ${priceColumns("i")}, i.pack, ${CATALOG_VERSION} AS version
     FROM (SELECT id, row_number() OVER () AS rank FROM (SELECT i.id FROM ${from} ${whereSql} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}) x) k
     JOIN item i ON i.id = k.id LEFT JOIN store s ON s.id = i.retailer_id ORDER BY k.rank`,
    params,
  );
  if (!rows.length) return { rows: [] };
  const d = await dictionaries(db(), rows[0]!.version);
  return {
    rows: rows.map(({ pack, version: _, ...row }) => {
      const offers = unpackCandidates(identity(row), row.promo, pack, d)
        .filter(o => o.currency === row.currency && (o.isGraded ? (o.gradingCompany ?? "OTHER") : (o.cardCondition ?? "UNKNOWN")) === bucket)
        .sort((a, b) => a.priceCents! - b.priceCents! || b.observedAt.localeCompare(a.observedAt));
      const now = offers.filter(o => o.isFresh24h && o.inStock === true && (o.availableQuantity ?? 1) > 0);
      return {
        ...row, stores: row.stores, low_cents: String(offers[0]!.priceCents), low_at: new Date(offers[0]!.observedAt),
        now_cents: now[0] ? String(now[0].priceCents) : null, now_at: now[0] ? new Date(now[0].observedAt) : null,
        now_stores: new Set(now.map(o => o.retailerId)).size, is_current: now.length > 0,
      };
    }),
  };
}

const identity = (r: ItemRow) => ({
  id: r.id, domain: r.domain, game: r.game, category: r.category, name: r.name, setCode: r.set_code, setName: r.set_name, number: r.number,
  rarity: r.rarity, edition: r.edition, artwork: r.artwork, year: r.year,
});

export interface CatalogSuggestions {
  query: string;
  didYouMean: string | null;
  suggestions: { text: string; game: string; itemCount: number }[];
}

type NameRow = { name_norm: string; name: string; game: string; items: number };
let nameList: Promise<NameRow[]> | null = null;
/** Every product name of the public catalog, in the order suggestions are ranked. A few megabytes, read once per build. */
function names(): Promise<NameRow[]> {
  if (!nameList) {
    const value = db().query<NameRow>("SELECT ' ' || name_norm AS name_norm, name, game, items FROM suggestion ORDER BY stores DESC, items DESC, length(name_norm), name_norm, game").then(r => r.rows);
    nameList = value;
    value.catch(() => { if (nameList === value) nameList = null; });
  }
  return nameList;
}

/** Same matches and order as the SQL below, without a statement: exact name, then names starting with the text, then the rest. */
async function suggestFromMemory(text: string, game: string | null, limit: number): Promise<NameRow[]> {
  const tokens = text.split(" ").slice(0, 8).map(t => ` ${t}`);
  const whole = ` ${text}`;
  const exact: NameRow[] = [], prefix: NameRow[] = [], other: NameRow[] = [];
  for (const row of await names()) {
    if (game && row.game !== game) continue;
    if (!tokens.every(t => row.name_norm.includes(t))) continue;
    if (row.name_norm === whole) exact.push(row);
    else if (row.name_norm.startsWith(whole)) prefix.push(row);
    else if (other.length < limit) other.push(row);
  }
  return [...exact, ...prefix, ...other].slice(0, limit);
}

export async function suggestCatalog(query: CatalogSuggestQuery): Promise<CatalogSuggestions> {
  const alias = splitGameAlias(normalizeSearchText(query.q));
  const text = alias.rest || normalizeSearchText(query.q);
  const empty: CatalogSuggestions = { query: query.q, didYouMean: null, suggestions: [] };
  if (!text) return empty;
  const game = alias.rest ? alias.game : null;
  type Row = { name: string; game: string; items: number };
  const map = (rows: Row[]) => rows.map(r => ({ text: r.name, game: r.game, itemCount: r.items }));

  const tokens = text.split(" ").slice(0, 8).map(t => `% ${likeEscape(t)}%`);
  const { rows } = publicCatalog() ? { rows: await suggestFromMemory(text, game, query.limit) } : await db().query<Row>(
    `SELECT name, game, items FROM suggestion
     WHERE ' ' || name_norm LIKE ALL ($1) AND ($2::text IS NULL OR game = $2)
     ORDER BY (name_norm = $3) DESC, starts_with(name_norm, $3) DESC, stores DESC, items DESC, length(name_norm), name_norm, game
     LIMIT $4`,
    [tokens, game, text, query.limit],
  );
  if (rows.length || text.length < 4) return { ...empty, suggestions: map(rows) };

  const fuzzy = await db().query<Row>(
    `SELECT name, game, items FROM suggestion WHERE (' ' || name_norm) % $1 AND ($2::text IS NULL OR game = $2)
     ORDER BY similarity(name_norm, $1) DESC, stores DESC, items DESC, name_norm LIMIT $3`,
    [text, game, query.limit],
  );
  return { ...empty, didYouMean: fuzzy.rows[0]?.name ?? null, suggestions: map(fuzzy.rows) };
}

export interface CatalogSummary {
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
  games: { domain: string; game: string; products: number; sealed: number }[];
  /** Most widely stocked singles with artwork, per featured game. */
  shelves: { game: string; items: CatalogItem[] }[];
  /** Items with the most stores holding stock, checked in the last 24 hours. */
  inStock: CatalogItem[];
  /** High-priced products; where several stores sell the same card, only prices more than one store supports. */
  valuable: CatalogItem[];
}

/** At most two per game. The same four-figure price on different cards is usually a placeholder, so those are skipped. */
export function pickValuable(items: CatalogItem[], currentFirst: boolean, size = 12): CatalogItem[] {
  const cents = items.map(i => i.price!.cents);
  const repeated = (c: number) => c >= 100_000 && cents.indexOf(c) !== cents.lastIndexOf(c);
  const pool = items.filter(i => !repeated(i.price!.cents));
  if (currentFirst) pool.sort((a, b) => Number(b.price!.isCurrent) - Number(a.price!.isCurrent) || b.price!.cents - a.price!.cents);
  const perGame = new Map<string, number>();
  return pool.filter(i => {
    const n = (perGame.get(i.game) ?? 0) + 1;
    perGame.set(i.game, n);
    return n <= 2;
  }).slice(0, size);
}

const SHELF_GAMES = ["POKEMON", "MTG", "YUGIOH", "ONE_PIECE", "LORCANA", "RIFTBOUND"];
let summaryCache: { at: number; value: Promise<CatalogSummary> } | null = null;

export function catalogSummary(): Promise<CatalogSummary> {
  if (summaryCache && Date.now() - summaryCache.at < (snapshotMode() ? 15 * 60_000 : COUNT_TTL_MS)) return summaryCache.value;
  const value = loadSummary();
  value.catch(() => (summaryCache = null));
  summaryCache = { at: Date.now(), value };
  return value;
}

const VERSION_CHECK_MS = 5 * 60_000;
let version: { at: number; value: string | null } = { at: 0, value: null };
/** Forgets everything remembered about the catalog, at most five minutes after another one is published. */
export async function noticeRepublish(forget: () => void): Promise<void> {
  if (!publicCatalog() || Date.now() - version.at < VERSION_CHECK_MS) return;
  version = { ...version, at: Date.now() };
  const { rows } = await db().query<{ v: string }>(`SELECT ${CATALOG_VERSION} || md5(data::text) AS v FROM summary`).catch(error => {
    version.at = Date.now() - VERSION_CHECK_MS + 30_000; // ask again soon
    throw error;
  });
  const changed = version.value !== null && version.value !== rows[0]!.v;
  version = { at: Date.now(), value: rows[0]!.v };
  if (!changed) return;
  countCache.clear();
  summaryCache = null;
  nameList = null;
  forget();
}

/** Opens connections and fills memory right after a start, so the visitor who woke the server does not wait for each step. */
export async function warmCatalog(): Promise<void> {
  await catalogSummary();
  const { rows } = await db().query<{ v: string }>(`SELECT ${CATALOG_VERSION} AS v`);
  await Promise.all([names(), dictionaries(db(), rows[0]!.v)]);
}

async function loadSummary(): Promise<CatalogSummary> {
  type Stored = Omit<CatalogSummary, "builtAt" | "shelves" | "inStock" | "valuable">;
  const summary = await db().query<{ built_at: Date; data: Stored; photos: boolean }>(
    "SELECT built_at, data, EXISTS (SELECT 1 FROM item WHERE image IS NOT NULL) AS photos FROM summary");
  const { data, built_at: builtAt, photos } = summary.rows[0]!;
  const comparable = data.comparableCards > 0;
  const pictured = photos ? "i.image IS NOT NULL" : "TRUE";
  const shelf = async (sql: string, params: unknown[] = []) =>
    (await db().query<ItemRow>(`SELECT ${ITEM_COLUMNS}, ${priceColumns("i")} FROM item i LEFT JOIN store s ON s.id = i.retailer_id ${sql}`, params)).rows.map(toItem);
  const [shelves, inStock, valuable] = await Promise.all([
    // Equally stocked cards are ordered by price only to break the tie.
    data.multiStoreCards === 0 ? [] : Promise.all(
      SHELF_GAMES.map(async game => ({
        game,
        items: await shelf(`WHERE i.game = $1 AND i.category = 'SINGLE' AND i.id > 0 AND i.image IS NOT NULL AND i.currency = 'USD'
             ORDER BY i.stores DESC, i.show_cents DESC, i.id LIMIT 6`, [game]),
      })),
    ),
    shelf(`WHERE ${FRESH("i")} AND ${pictured} ${comparable ? "AND i.id > 0" : ""} AND i.currency = 'USD'
       ORDER BY i.now_stores DESC, i.stores DESC, i.show_cents DESC, i.id LIMIT 24`),
    shelf(`WHERE i.currency = 'USD' AND i.show_cents > 0 AND ${pictured} ${comparable ? "AND i.comparable_stores >= 2" : ""}
       ORDER BY (i.currency IS DISTINCT FROM 'USD'), i.show_cents DESC NULLS LAST, i.id DESC LIMIT 60`),
  ]);
  return { ...data, builtAt: builtAt.toISOString(), shelves, inStock, valuable: pickValuable(valuable, !comparable) };
}

export interface CatalogDetail {
  item: CatalogItem;
  groups: ComparisonGroupView[];
}

/** Index row for identity and counts; every offer is read live from the master database. */
export async function catalogDetail(id: string): Promise<CatalogDetail | null> {
  if (snapshotMode()) return snapshotDetail(id);
  const { rows } = await db().query<ItemRow & { listing_ids: string[] | null }>(
    `SELECT ${ITEM_COLUMNS}, ${priceColumns("i")}, i.listing_ids::text[] FROM item i LEFT JOIN store s ON s.id = i.retailer_id WHERE i.id = $1::bigint`,
    [indexId(id)],
  );
  const row = rows[0];
  if (!row) return null;
  const item = toItem(row);
  if (item.kind === "STORE_ITEM") return { item, groups: await storeItemGroups(row.listing_ids ?? []) };

  const market = "ALL" as const;
  const found = await findCardOfferCandidates(id, { market, includeIneligible: true, includeUnavailable: true });
  if (!found) return { item, groups: [] };
  const comparison = buildCardOffersComparison(found.card, found.candidates, { market, includeIneligible: true, includeUnavailable: true });
  // Offers whose identity does not match this card are withheld, not shown as history of it.
  const groups = comparison.groups
    .map(g => ({ ...g, excludedOffers: g.excludedOffers.filter(o => o.eligibility.exclusionReasons.every(r => NOT_IDENTITY.has(r))) }))
    .filter(g => g.offers.length + g.excludedOffers.length > 0);
  return { item: { ...item, imageUrl: item.imageUrl ?? found.card.imageUrl }, groups };
}

async function snapshotDetail(id: string): Promise<CatalogDetail | null> {
  const { rows } = await db().query<ItemRow & { pack: Buffer | null; version: string }>(
    `SELECT ${ITEM_COLUMNS}, ${priceColumns("i")}, i.pack, ${CATALOG_VERSION} AS version FROM item i LEFT JOIN store s ON s.id = i.retailer_id WHERE i.id = $1::bigint`,
    [indexId(id)],
  );
  const row = rows[0];
  if (!row) return null;
  const item = toItem(row);
  if (!row.pack) return { item, groups: [] };
  const candidates = unpackCandidates(identity(row), row.promo, row.pack, await dictionaries(db(), row.version));
  return { item, groups: item.kind === "STORE_ITEM" ? groupStoreOffers(candidates) : identityGroups(identity(row), candidates) };
}

/** One store's own listing: grouped by exact finish, condition and grade, and never ranked against other stores. */
async function storeItemGroups(listingIds: string[]): Promise<ComparisonGroupView[]> {
  const { rows } = await masterPool.query<CardOfferCandidateRow & { priceText: string | null; shippingText: string | null }>(
    `SELECT l.id::text AS "listingId", l.id::text AS "variantId", r.id::text AS "retailerId", r.name AS "retailerName", r.slug AS "retailerSlug",
       l.offer_key AS "offerKey", l.title, l.language, l.finish, l.edition, l.rarity, l.artwork_variant AS "artworkVariant", l.series,
       l.is_graded AS "isGraded", l.card_condition AS "cardCondition", l.grading_company AS "gradingCompany", l.grade, l.cert_number AS "certNumber",
       l.product_category AS "productCategory", l.available_quantity AS "availableQuantity", l.url, l.image_url AS "imageUrl",
       l.latest_price_cents::text AS "priceText", l.latest_shipping_cents::text AS "shippingText", COALESCE(l.latest_currency, 'UNKNOWN') AS currency,
       l.latest_in_stock AS "inStock", l.last_seen_at AS "lastSeenAt", l.last_checked_at AS "lastCheckedAt",
       COALESCE(l.last_checked_at, l.last_seen_at) AS "observedAt",
       GREATEST(0, EXTRACT(EPOCH FROM (now() - COALESCE(l.last_checked_at, l.last_seen_at))))::float8 AS "ageSeconds",
       (l.last_checked_at IS NOT NULL AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()) AS "isFresh24h"
     FROM listings l JOIN retailers r ON r.id = l.retailer_id
     WHERE l.id = ANY($1::bigint[]) AND l.is_active AND r.is_active
     ORDER BY l.latest_price_cents, l.id`,
    [listingIds],
  );
  return groupStoreOffers(rows.map(({ priceText, shippingText, ...r }) => (
    { ...r, priceCents: priceText === null ? null : Number(priceText), shippingCents: shippingText === null ? null : Number(shippingText) })));
}

function groupStoreOffers(rows: CardOfferCandidateRow[]): ComparisonGroupView[] {
  const groups = new Map<string, CardOfferCandidateRow[]>();
  for (const row of rows) {
    const key = JSON.stringify(["store", row.language, row.finish, row.edition, row.isGraded, row.cardCondition, row.gradingCompany, row.grade, row.currency]);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups].map(([groupKey, members]) => storeGroup(groupKey, members));
}

function storeGroup(groupKey: string, rows: CardOfferCandidateRow[]): ComparisonGroupView {
  const offers: ComparableOfferView[] = [];
  const excludedOffers: ComparableOfferView[] = [];
  for (const row of rows) {
    const reasons: OfferEligibilityReason[] = [];
    if (!row.isFresh24h) reasons.push("STALE_OBSERVATION");
    if (row.priceCents === null || row.priceCents <= 0) reasons.push("MISSING_PRICE");
    if (row.inStock === false || row.availableQuantity === 0) reasons.push("OUT_OF_STOCK");
    else if (row.inStock === null) reasons.push("UNKNOWN_AVAILABILITY");
    if (reasons.length) excludedOffers.push(toOfferView(row, false, false, reasons));
    else offers.push(toOfferView(row, true, false, ["UNKNOWN_SHIPPING"]));
  }
  const sample = rows[0]!;
  const prices = offers.map(o => o.itemPriceCents!);
  return {
    groupKey,
    compatibility: {
      variantId: "store", language: sample.language, finish: sample.finish, edition: sample.edition, artworkVariant: null, series: null, rarity: null,
      isGraded: sample.isGraded, condition: sample.isGraded ? null : sample.cardCondition,
      gradingCompany: sample.isGraded ? sample.gradingCompany : null, grade: sample.isGraded ? sample.grade : null, currency: sample.currency,
    },
    comparisonBasis: offers.length ? "ITEM" : "NONE",
    summary: {
      availableOfferCount: offers.length, deliveredComparableCount: 0, excludedOfferCount: excludedOffers.length, retailerCount: offers.length ? 1 : 0,
      lowestItemPriceCents: prices.length ? Math.min(...prices) : null, highestItemPriceCents: prices.length ? Math.max(...prices) : null,
      lowestDeliveredPriceCents: null, cheapestItemRetailer: offers[0]?.retailer ?? null, cheapestDeliveredRetailer: null,
    },
    offers, deliveredOffers: [], excludedOffers,
  };
}
