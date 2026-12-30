import { images, type ItemImage } from "./images.js";
import { pool as masterPool } from "../config/database.js";
import type { CardOfferCandidateRow } from "../repositories/cardRepository.js";
import {
  toOfferView,
  type ComparableOfferView,
  type ComparisonGroupView,
  type OfferEligibilityReason,
} from "../services/cardComparisonService.js";
import { publicCatalog, snapshotMode } from "./config.js";
import { db } from "./database.js";
import { BUCKETS, COND_STORES, stockRank } from "./offerPack.js";
import type { CatalogSearchQuery, CatalogSuggestQuery } from "./schema.js";
import { CARD_OFFERS_SQL, comparableOffers, withSpread, type CatalogGroupView, type OfferRow } from "./offers.js";
import { CATALOG_VERSION, dictionaries, identityGroups, unpackCandidates } from "./snapshot.js";
import { likeEscape, normalizeSearchText, splitGameAlias } from "./text.js";

export interface CatalogPrice {
  cents: number;
  currency: string;
  /** When the store was last seen charging this price. */
  observedAt: string;
  /** True only for an in-stock offer checked in the last 24 hours. Anything else is history. */
  isCurrent: boolean;
  /** What the store showed next to this price at `observedAt`. "IN" is only true of that moment unless `isCurrent`. */
  stock: "IN" | "OUT" | "UNKNOWN";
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
  /** A picture from a permitted source; absent while no source is switched on. */
  image?: ItemImage | null;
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
  stock?: CatalogPrice["stock"];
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
  return { cents: Number(cents), currency: r.currency, observedAt: at.toISOString(), isCurrent: current, stock: current ? "IN" : (r.stock ?? "UNKNOWN"), inStockStores: current ? r.now_stores : 0 };
}

const PACK_COLUMNS = () => (snapshotMode() ? `, i.pack, ${CATALOG_VERSION} AS version` : "");
/** Items for a list. In the hosted catalog the stock shown next to a past price is read from the product's own offers. */
async function toItems(rows: (ItemRow & { pack?: Buffer | null; version?: string })[]): Promise<CatalogItem[]> {
  const past = rows.find(r => r.pack && r.is_current !== true);
  // Without the dictionaries (for example while a new catalog is being published) the stock is unknown, not guessed.
  const d = past ? await dictionaries(db(), past.version!).catch(() => null) : null;
  return rows.map(r => toItem(d && r.pack && r.is_current !== true ? { ...r, stock: stockAt(r, unpackCandidates(identity(r), r.promo, r.pack, d)) } : r));
}

type SeenOffer = { priceCents: number | null; currency: string; observedAt: string; inStock: boolean | null; availableQuantity: number | null };
/** Stock of the offer behind the main price. The build prefers a price in stock, so if any store had it at this price, that is the one shown. */
export function stockAt(row: { low_cents: string | null; currency: string | null }, offers: SeenOffer[]): CatalogPrice["stock"] {
  const at = offers.filter(o => String(o.priceCents) === row.low_cents && o.currency === row.currency).map(o => stockRank(o.inStock, o.availableQuantity));
  return (["IN", "UNKNOWN", "OUT"] as const)[at.length ? Math.min(...at) : 1]!;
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
    ...(images && { image: images.image(r.id) }),
    storeCount: r.stores,
    storeName: r.store_name,
    price: toPrice(r),
  };
}

/** Public id ("123" / "s456") to the signed index id. */
export function indexId(id: string): string {
  return id.startsWith("s") ? `-${id.slice(1)}` : id;
}

/** Fixed SQL per printing; nothing typed by a visitor reaches it. */
const PRINTING_SQL: Record<NonNullable<CatalogSearchQuery["printing"]>, string> = {
  FOIL: "(i.search_text || ' ') LIKE '% foil %' AND (i.search_text || ' ') NOT LIKE '% non foil %'",
  BORDERLESS: "i.artwork LIKE '%Borderless%'",
  EXTENDED: "i.artwork LIKE '%Extended art%'",
  SHOWCASE: "i.artwork LIKE '%Showcase%'",
  FULL_ART: "i.artwork LIKE '%Full art%'",
  SERIALIZED: "i.artwork LIKE '%Serialized%'",
  PROMO: "i.promo",
};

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
  if (!publicCatalog() || q.q || q.set || q.condition || q.printing || q.minStores || q.inStock || q.minPriceCents !== undefined || q.maxPriceCents !== undefined) return null;
  return (await catalogSummary()).games.filter(g => (!q.game || g.game === q.game) && (!q.domain || g.domain === q.domain))
    .reduce((n, g) => n + (q.category === "SEALED" ? g.sealed : q.category === "SINGLE" ? g.products - g.sealed : g.products), 0);
}

export interface CatalogPage {
  items: CatalogItem[];
  /** Set when nothing matched what was typed and these are the results for a corrected spelling. */
  corrected: string | null;
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

/** Letters changed, added, removed or swapped between two short texts; stops counting at 3. */
export function slips(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + Number(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j]!, before[j - 2]! + 1);
    }
    before = row;
    row = next;
  }
  return Math.min(3, row[b.length]!);
}

/** The known product name closest to a search that found nothing. Words with digits are kept as typed. */
async function correctSpelling(text: string, game: string | undefined): Promise<string | null> {
  const words = text.split(" ");
  const letters = words.filter(w => !/\d/.test(w)).join(" ");
  if (letters.length < 4) return null;
  const allowed = letters.length < 8 ? 1 : 2;
  const rows = publicCatalog() ? await closeNamesFromMemory(letters, game, allowed) : (await db().query<{ name_norm: string }>(
    `SELECT name_norm FROM suggestion WHERE (' ' || name_norm) % $1 AND ($2::text IS NULL OR game = $2)
     ORDER BY similarity(name_norm, $1) DESC, stores DESC, name_norm LIMIT 25`, [letters, game ?? null])).rows;
  const best = rows.map(r => ({ name: r.name_norm, off: slips(letters, r.name_norm) })).filter(r => r.off > 0 && r.off <= allowed).sort((a, b) => a.off - b.off)[0];
  return best ? [best.name, ...words.filter(w => /\d/.test(w))].join(" ") : null;
}

export async function searchCatalog(query: CatalogSearchQuery): Promise<CatalogPage> {
  const found = await searchExactly(query);
  if (found.pagination.total > 0 || !query.q) return { ...found, corrected: null };
  const alias = query.game ? { game: query.game, rest: normalizeSearchText(query.q) } : splitGameAlias(normalizeSearchText(query.q));
  const corrected = await correctSpelling(alias.rest, alias.game ?? undefined);
  if (!corrected) return { ...found, corrected: null };
  const second = await searchExactly({ ...query, q: corrected, ...(alias.game ? { game: alias.game } : {}) });
  return second.pagination.total > 0 ? { ...second, corrected } : { ...found, corrected: null };
}

async function searchExactly(query: CatalogSearchQuery): Promise<Omit<CatalogPage, "corrected">> {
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
  const tokens = text.split(" ").filter(Boolean).slice(0, 8);
  for (const token of tokens) where.push(`i.search_text LIKE ${add(`% ${likeEscape(token)}%`)}`);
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
  if (query.printing) where.push(PRINTING_SQL[query.printing]);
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
  // Unless a price or name order was asked for, products last seen sold out follow the ones that were available.
  const single = snapshotMode() && (await catalogSummary()).multiStoreCards === 0;
  const sort = query.sort ?? (text ? "relevance" : "popular");
  // US dollar prices first: amounts in different currencies are never ranked against each other.
  const usdFirst = `(${p}.currency IS DISTINCT FROM 'USD')`;
  const id = bucketed ? "b.item_id" : "i.id";
  const ranked = sort === "popular" || sort === "relevance";
  const late = !snapshotMode() || !ranked ? "" : stockRanked ? "i.stock_rank, " : soldOut.length ? `(i.id = ANY(${add(soldOut)}::int[])), ` : "";
  const valuable = `${usdFirst}, ${p}.show_cents DESC NULLS LAST, i.id DESC`;
  // The public catalog has few products with two stores, so the rest keep the most valuable first, as in the saved copy.
  const popular = single ? valuable : publicCatalog() ? `i.stores DESC, ${valuable}` : "i.stores DESC, i.offers DESC, i.id DESC";
  let order: string;
  if (sort === "price_asc") order = `${usdFirst}, ${p}.show_cents, ${id} DESC`;
  else if (sort === "price_desc") order = `${usdFirst}, ${p}.show_cents DESC NULLS LAST, ${id} DESC`;
  else if (sort === "name_asc") order = "i.name_norm, i.id DESC";
  else if (sort === "relevance" && text) {
    const t = add(text);
    const typed = add(normalizeSearchText(query.q!));
    // Whole words before beginnings of words ("mew" before "mewtwo", 4/102 before 4/1020), then priced cards, then the
    // closest name. A name followed by a number or set ("charizard ex 6/165") counts as that name.
    const whole = tokens.map(w => `(strpos(i.search_text || ' ', ${add(` ${w} `)}) > 0)::int`).join(" + ");
    order = `(${whole}) DESC, (${p}.show_cents IS NULL), ${late}CASE WHEN i.name_norm IN (${t}, ${typed}) THEN 0 WHEN starts_with(${t} || ' ', i.name_norm || ' ') THEN 1 WHEN starts_with(i.name_norm, ${t} || ' ') THEN 2
        WHEN strpos(' ' || i.name_norm, ' ' || ${t}) > 0 THEN 3 ELSE 4 END,
      (i.id > 0) DESC, ${popular}`;
  } else order = late ? `${stockRanked ? "" : "(i.stores = 0), "}${late}${popular}` : popular;

  // Rank ids only, then read the 24 full rows.
  const limit = add(query.limit);
  const offset = add((query.page - 1) * query.limit);
  const page = cell ? snapshotBucketPage(query.condition!, cell, from, whereSql, order, limit, offset, params) : db().query<ItemRow & { matches?: string }>(
    `SELECT ${ITEM_COLUMNS}, ${priceColumns(p)}${PACK_COLUMNS()}${inline ? ", k.matches" : ""}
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
    items: await toItems(rows.rows),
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
        .sort((a, b) => stockRank(a.inStock, a.availableQuantity) - stockRank(b.inStock, b.availableQuantity) || a.priceCents! - b.priceCents! || b.observedAt.localeCompare(a.observedAt));
      const now = offers.filter(o => o.isFresh24h && stockRank(o.inStock, o.availableQuantity) === 0);
      return {
        ...row, stores: row.stores, low_cents: String(offers[0]!.priceCents), low_at: new Date(offers[0]!.observedAt),
        now_cents: now[0] ? String(now[0].priceCents) : null, now_at: now[0] ? new Date(now[0].observedAt) : null,
        now_stores: new Set(now.map(o => o.retailerId)).size, is_current: now.length > 0,
        stock: stockAt({ low_cents: String(offers[0]!.priceCents), currency: row.currency }, offers),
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

/** The same correction without a database statement, which the hosted plan counts. Most names are ruled out by length and first letter. */
async function closeNamesFromMemory(text: string, game: string | undefined, allowed: number): Promise<{ name_norm: string }[]> {
  const close: { name_norm: string }[] = [];
  for (const row of await names()) {
    const n = row.name_norm; // starts with a space
    if (Math.abs(n.length - 1 - text.length) > allowed || (n[1] !== text[0] && n[2] !== text[1]) || (game && row.game !== game)) continue;
    const name = n.slice(1);
    if (slips(text, name) <= allowed) close.push({ name_norm: name });
  }
  return close;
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
  // One test per word: LIKE ALL (array) cannot use the trigram index and read every name.
  const words = tokens.map((_, i) => `' ' || name_norm LIKE $${i + 4}`).join(" AND ");
  const { rows } = publicCatalog() ? { rows: await suggestFromMemory(text, game, query.limit) } : await db().query<Row>(
    `SELECT name, game, items FROM suggestion
     WHERE ($1::text IS NULL OR game = $1) AND ${words}
     ORDER BY (name_norm = $2) DESC, starts_with(name_norm, $2) DESC, stores DESC, items DESC, length(name_norm), name_norm, game
     LIMIT $3`,
    [game, text, query.limit, ...tokens],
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
  /** Texts the picture sources require on every page. */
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
  games: { domain: string; game: string; products: number; sealed: number }[];
  /** Most widely stocked singles with artwork, per featured game. */
  shelves: { game: string; items: CatalogItem[] }[];
  /** Items with the most stores holding stock, checked in the last 24 hours. */
  inStock: CatalogItem[];
  /** High-priced products; where several stores sell the same card, only prices more than one store supports. */
  valuable: CatalogItem[];
  /** The same product in the same condition at several stores. Compact catalogs only. */
  compare?: Comparison[];
  /** The largest differences in price among them. Compact catalogs only. */
  spreads?: Comparison[];
  /** What can be shopped: only products with a store price. Compact catalogs only. */
  shop?: CatalogShop;
}

/** One product at several stores that each showed it in stock, compared only within one condition or grade. */
export interface Comparison {
  item: CatalogItem;
  /** "NM", "PSA 10" or null for sealed products. */
  condition: string | null;
  /** Lowest price of each store in US cents, lowest first. */
  prices: number[];
  cheapestStore: string;
  /** When the lowest price was seen. */
  observedAt: string;
}

export interface CatalogShop {
  games: { domain: string; game: string; priced: number }[];
  /** Conditions and graders that at least one priced product has. */
  conditions: string[];
  /** Homepage rows without anything the store showed as sold out. No product is in two rows; three of them take one product per game in turn. */
  premium: CatalogItem[];
  singles: CatalogItem[];
  sealed: CatalogItem[];
  budget: CatalogItem[];
}

/** One product from each game in turn, so a store with many cards of one game does not fill a row. */
export function inTurn(items: CatalogItem[], size: number): CatalogItem[] {
  const byGame = new Map<string, CatalogItem[]>();
  for (const i of items) byGame.set(i.game, [...(byGame.get(i.game) ?? []), i]);
  const games = [...byGame.values()];
  const out: CatalogItem[] = [];
  for (let round = 0; out.length < size && games.some(g => round < g.length); round++) {
    for (const g of games) if (g[round] && out.length < size) out.push(g[round]!);
  }
  return out;
}

const SHOP_ROW = 10;
/** A collector number or a grade. Stores also file sets and boxes as cards; those stay searchable but off the homepage. */
const CARD_NUMBER = /#\s?\d|\b\d+\/\d+|\b[A-Z]+\d*-[A-Z]*\d+|\b(?:PSA|CGC|BGS|SGC) \d/i;
const BUDGET_CENTS = 500;
/** `priced` is every product with a US dollar price, in-stock ones first, then most expensive first. */
export function pickShop(priced: CatalogItem[]): Pick<CatalogShop, "premium" | "singles" | "sealed" | "budget"> {
  const premium = pickValuable(priced, true).slice(0, 5);
  const used = new Set(premium.map(i => i.id));
  const times = new Map<number, number>();
  for (const i of priced) times.set(i.price!.cents, (times.get(i.price!.cents) ?? 0) + 1);
  // The same three-figure price on several singles is usually a set or a placeholder filed as a card.
  const doubtful = (i: CatalogItem) => i.price!.cents >= 10_000 && times.get(i.price!.cents)! > 1;
  const row = (keep: (i: CatalogItem) => boolean) => {
    const picked = inTurn(priced.filter(i => i.game !== "UNKNOWN" && !used.has(i.id) && keep(i)), SHOP_ROW);
    for (const i of picked) used.add(i.id);
    return picked;
  };
  return {
    premium,
    singles: row(i => i.category === "SINGLE" && i.price!.cents > BUDGET_CENTS && !doubtful(i) && (i.kind === "CARD" || CARD_NUMBER.test(i.name))),
    sealed: row(i => i.category === "SEALED"),
    budget: row(i => i.category === "SINGLE" && i.price!.cents <= BUDGET_CENTS),
  };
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

type ComparedOffer = { retailer: { id: string; name: string }; itemPriceCents: number | null; currency: string; inStock: boolean | null; availableQuantity: number | null; freshness: { observedAt: string } };
type ComparedGroup = { compatibility: { isGraded: boolean; gradingCompany: string | null; grade: string | null; condition: string | null }; offers: ComparedOffer[]; excludedOffers: ComparedOffer[] };
/** The condition or grade most stores had in stock when last seen. Offers with no stated condition are not compared. */
export function compareGroups(groups: readonly ComparedGroup[], sealed: boolean): Omit<Comparison, "item"> | null {
  let best: Omit<Comparison, "item"> | null = null;
  for (const { compatibility: c, offers, excludedOffers } of groups) {
    if (!sealed && (c.isGraded ? !c.gradingCompany || !c.grade : !c.condition || c.condition === "UNKNOWN")) continue;
    const lowest = new Map<string, ComparedOffer & { itemPriceCents: number }>();
    for (const o of [...offers, ...excludedOffers]) {
      if (o.currency !== "USD" || !o.itemPriceCents || o.inStock !== true || o.availableQuantity === 0) continue;
      const known = lowest.get(o.retailer.id);
      if (!known || o.itemPriceCents < known.itemPriceCents) lowest.set(o.retailer.id, { ...o, itemPriceCents: o.itemPriceCents });
    }
    if (lowest.size < 2 || (best && best.prices.length >= lowest.size)) continue;
    const sorted = [...lowest.values()].sort((a, b) => a.itemPriceCents - b.itemPriceCents);
    best = {
      condition: sealed ? null : c.isGraded ? `${c.gradingCompany} ${c.grade}` : c.condition, prices: sorted.map(o => o.itemPriceCents),
      cheapestStore: sorted[0]!.retailer.name, observedAt: sorted[0]!.freshness.observedAt,
    };
  }
  return best;
}

const COMPARE_ROW = 8;
/**
 * `stocked` holds the products the build saw in stock at the most stores, from five dollars up; bulk cards save a visitor nothing.
 * Builds without that list are small enough to look at every comparable product.
 */
async function loadComparisons(stocked?: number[]): Promise<Comparison[]> {
  const { rows } = await db().query<PackedRow>(
    `SELECT ${ITEM_COLUMNS}, ${priceColumns("i")}, i.pack, ${CATALOG_VERSION} AS version FROM item i LEFT JOIN store s ON s.id = i.retailer_id
     WHERE ${stocked ? "i.id = ANY($1::int[])" : "i.comparable_stores >= 2 AND i.currency = 'USD' AND i.show_cents >= 500 AND i.id > 0 LIMIT 500"}`, stocked ? [stocked] : []);
  if (!rows.length) return [];
  const d = await dictionaries(db(), rows[0]!.version);
  const items = await toItems(rows);
  const found = rows.flatMap((r, n) => {
    const seen = compareGroups(identityGroups(identity(r), unpackCandidates(identity(r), r.promo, r.pack, d)), r.category === "SEALED");
    return seen ? [{ item: items[n]!, ...seen }] : [];
  });
  // Stores that still had it when last seen decide the order, not every store that ever listed it.
  found.sort((a, b) => b.prices.length - a.prices.length || b.prices[0]! - a.prices[0]!);
  return found;
}

/**
 * The largest differences between stores, from five dollars up and at most two per game. A price far from the middle one is more often a
 * placeholder or a misfiled listing than a bargain, so a product with one is left out.
 */
export function pickSpreads(found: Comparison[], size = 6): Comparison[] {
  const gap = (c: Comparison) => c.prices.at(-1)! - c.prices[0]!;
  const perGame = new Map<string, number>();
  return found.filter(c => {
    const middle = c.prices[Math.floor(c.prices.length / 2)]!;
    return c.prices.length >= 3 && gap(c) >= 500 && c.prices[0]! >= middle * 0.4 && c.prices.at(-1)! <= middle * 2.5;
  }).sort((a, b) => gap(b) - gap(a)).filter(c => {
    const n = (perGame.get(c.item.game) ?? 0) + 1;
    perGame.set(c.item.game, n);
    return n <= 2;
  }).slice(0, size);
}

const SHELF_GAMES = ["POKEMON", "MTG", "YUGIOH", "ONE_PIECE", "LORCANA", "RIFTBOUND", "FLESH_AND_BLOOD", "STAR_WARS_UNLIMITED"];
/** Priced products the store showed as sold out, as of the last summary. */
let soldOut: number[] = [];
/** A catalog with many prices is too large for such a list, so its build stores the same order in `stock_rank`. */
let stockRanked = false;
let summaryCache: { at: number; value: Promise<CatalogSummary> } | null = null;

export function catalogSummary(): Promise<CatalogSummary> {
  if (summaryCache && Date.now() - summaryCache.at < (snapshotMode() ? 15 * 60_000 : COUNT_TTL_MS)) return summaryCache.value;
  const value: Promise<CatalogSummary> = images ? loadSummary().then(s => ({ ...s, imageNotices: images!.notices })) : loadSummary();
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
  type Stored = Omit<CatalogSummary, "builtAt" | "shelves" | "inStock" | "valuable"> & { stocked?: number[]; stockRanked?: boolean };
  const summary = await db().query<{ built_at: Date; data: Stored; photos: boolean }>(
    "SELECT built_at, data, EXISTS (SELECT 1 FROM item WHERE image IS NOT NULL) AS photos FROM summary");
  const { data: { stocked, stockRanked: ranked, ...data }, built_at: builtAt, photos } = summary.rows[0]!;
  stockRanked = Boolean(ranked) && (!publicCatalog() || (data.priced ?? 0) > SHOP_ALL);
  const comparable = data.comparableCards > 0;
  const pictured = photos ? "i.image IS NOT NULL" : "TRUE";
  const shelf = async (sql: string, params: unknown[] = []) =>
    toItems((await db().query<ItemRow>(`SELECT ${ITEM_COLUMNS}, ${priceColumns("i")}${PACK_COLUMNS()} FROM item i LEFT JOIN store s ON s.id = i.retailer_id ${sql}`, params)).rows);
  const [shelves, inStock, valuable] = await Promise.all([
    // Equally stocked cards are ordered by price only to break the tie.
    data.multiStoreCards === 0 ? [] : Promise.all(
      SHELF_GAMES.map(async game => ({
        game,
        items: await shelf(`WHERE i.game = $1 AND i.category = 'SINGLE' AND i.id > 0 AND ${pictured} AND i.currency = 'USD'${stockRanked ? " AND i.stock_rank = 0" : ""}
             ORDER BY i.stores DESC, i.show_cents DESC, i.id LIMIT 6`, [game]),
      })),
    ),
    shelf(`WHERE ${FRESH("i")} AND ${pictured} ${comparable ? "AND i.id > 0" : ""} AND i.currency = 'USD'
       ORDER BY i.now_stores DESC, i.stores DESC, i.show_cents DESC, i.id LIMIT 24`),
    shelf(`WHERE i.currency = 'USD' AND i.show_cents > 0 AND ${pictured} ${comparable ? "AND i.comparable_stores >= 2" : ""}
       ORDER BY (i.currency IS DISTINCT FROM 'USD'), i.show_cents DESC NULLS LAST, i.id DESC LIMIT 60`),
  ]);
  const base = { ...data, builtAt: builtAt.toISOString(), shelves, inStock, valuable: pickValuable(valuable, !comparable) };
  if (!snapshotMode()) return base;
  const found = comparable ? await loadComparisons(stocked) : [];
  const byId = new Map(found.map(c => [c.item.id, c]));
  const compare = inTurn(found.map(c => c.item), COMPARE_ROW).map(i => byId.get(i.id)!);
  const large = (data.priced ?? data.products) > SHOP_ALL;
  const shop = large && found.length >= LARGE_SHOP_MIN ? await loadLargeShop(found, compare) : large ? { ...await loadShop(), games: await pricedGames(), conditions: [...BUCKETS] } : await loadShop();
  const shown = new Set(compare.map(c => c.item.id));
  return { ...base, compare, spreads: pickSpreads(found.filter(c => !shown.has(c.item.id))), shop };
}

/** Above this many priced products, a sample per game is read instead of all of them. */
const SHOP_ALL = 5000;
/** Fewer products than this at several stores cannot fill the homepage; then its rows come from all stores. */
const LARGE_SHOP_MIN = 100;
const pricedGames = async () =>
  (await db().query<{ domain: string; game: string; priced: number }>("SELECT domain, game, count(*)::int AS priced FROM item WHERE stores > 0 GROUP BY 1, 2 ORDER BY 3 DESC")).rows;
/**
 * The homepage rows of a large catalog, chosen from products several stores had in stock.
 */
async function loadLargeShop(found: Comparison[], compare: Comparison[]): Promise<CatalogShop> {
  const used = new Set(compare.map(c => c.item.id));
  const items = found.map(c => c.item).filter(i => i.price && i.price.stock !== "OUT");
  const row = (size: number, keep: (i: CatalogItem) => boolean, from = items) => {
    const picked = inTurn(from.filter(i => !used.has(i.id) && keep(i)), size);
    for (const i of picked) used.add(i.id);
    return picked;
  };
  const premium = row(5, () => true, [...items].sort((a, b) => b.price!.cents - a.price!.cents));
  return { games: await pricedGames(), conditions: [...BUCKETS], premium, singles: row(SHOP_ROW, i => i.category === "SINGLE"), sealed: row(SHOP_ROW, i => i.category === "SEALED"), budget: row(SHOP_ROW, i => i.category === "SINGLE" && i.price!.cents <= BUDGET_CENTS) };
}

type PackedRow = ItemRow & { pack: Buffer; version: string };
/** The hosted catalog has about a thousand priced products, so one statement reads them all every 15 minutes. */
async function loadShop(): Promise<CatalogShop> {
  const { rows } = await db().query<PackedRow & { buckets: number[] | null }>(
    `SELECT ${ITEM_COLUMNS}, ${priceColumns("i")}, i.pack, ${CATALOG_VERSION} AS version, (SELECT array_agg(c.n::int) FROM unnest(i.cond) WITH ORDINALITY c(v, n) WHERE c.v IS NOT NULL) AS buckets
     FROM item i LEFT JOIN store s ON s.id = i.retailer_id WHERE i.stores > 0
     ORDER BY COALESCE(${FRESH("i")}, FALSE) DESC, i.show_cents DESC NULLS LAST, i.id DESC LIMIT 5000`);
  const games = new Map<string, CatalogShop["games"][number]>();
  const buckets = new Set<number>();
  for (const r of rows) {
    const key = `${r.domain} ${r.game}`;
    const g = games.get(key) ?? { domain: r.domain, game: r.game, priced: 0 };
    g.priced++;
    games.set(key, g);
    r.buckets?.forEach(n => buckets.add(n - 1));
  }
  const items = await toItems(rows);
  if (publicCatalog()) soldOut = rows.filter((_, n) => items[n]!.price?.stock === "OUT").map(r => Number(r.id));
  return {
    games: [...games.values()].sort((a, b) => b.priced - a.priced),
    conditions: BUCKETS.filter((_, n) => buckets.has(n)),
    ...pickShop(items.filter(i => i.price?.currency === "USD" && i.price.cents > 0 && i.price.stock !== "OUT")),
  };
}

export interface CatalogDetail {
  item: CatalogItem;
  groups: CatalogGroupView[];
}

/** Index row for identity and counts; every offer is read live from the master database. */
export async function catalogDetail(id: string): Promise<CatalogDetail | null> {
  if (snapshotMode()) return snapshotDetail(id);
  const { rows } = await db().query<ItemRow & { listing_ids: string[] | null; product_ids: string[] }>({
    name: "catalog-detail",
    // A link to an entry that was merged into another card opens that card.
    text: `SELECT ${ITEM_COLUMNS}, ${priceColumns("i")}, i.listing_ids::text[], COALESCE(i.product_ids, ARRAY[i.id])::text[] AS product_ids FROM item i LEFT JOIN store s ON s.id = i.retailer_id
      WHERE i.id = COALESCE((SELECT item_id FROM item_alias WHERE id = $1::bigint), $1::bigint)`,
  }, [indexId(id)]);
  const row = rows[0];
  if (!row) return null;
  const item = toItem(row);
  if (item.kind === "STORE_ITEM") return { item, groups: withSpread(await storeItemGroups(row.listing_ids ?? [])) };
  const offers = await masterPool.query<OfferRow>({ name: "card-offers", text: CARD_OFFERS_SQL }, [row.product_ids, row.listing_ids ?? []]);
  const image = item.imageUrl ?? offers.rows.find(o => o.imageUrl)?.imageUrl ?? null;
  return { item: { ...item, imageUrl: image }, groups: withSpread(comparableOffers(identity(row), row.promo, offers.rows)) };
}

async function snapshotDetail(id: string): Promise<CatalogDetail | null> {
  const { rows } = await db().query<ItemRow & { pack: Buffer | null; version: string }>(
    `SELECT ${ITEM_COLUMNS}, ${priceColumns("i")}, i.pack, ${CATALOG_VERSION} AS version FROM item i LEFT JOIN store s ON s.id = i.retailer_id WHERE i.id = $1::bigint`,
    [indexId(id)],
  );
  const row = rows[0];
  if (!row) return null;
  const item = (await toItems([row]))[0]!;
  if (!row.pack) return { item, groups: [] };
  const candidates = unpackCandidates(identity(row), row.promo, row.pack, await dictionaries(db(), row.version));
  return { item, groups: withSpread(item.kind === "STORE_ITEM" ? groupStoreOffers(candidates) : identityGroups(identity(row), candidates)) };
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
