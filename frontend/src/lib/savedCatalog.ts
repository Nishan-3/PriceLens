/**
 * Searches the copy of the public catalog that is published with the website. It answers while the API is still
 * starting. Matching and order follow backend/src/catalog/repository.ts; `npm run static:export` compares the two.
 */
import type { CatalogItem, CatalogSummary, ItemDetail, OfferGroup, Suggestions } from "../api/types";
import { stockRank } from "./comparison";
import type { Printing, SearchState } from "./searchState";

const DAY_MS = 86_400_000;

/** /saved/cards.json: cards nobody has a price for, one array per column. Text that repeats is stored once in `words`. */
export interface SavedCards {
  games: string[];
  words: string[];
  id: number[];
  name: string[];
  number: (string | null)[];
  game: number[];
  /** Indexes into `words`; -1 is "none". */
  set: number[];
  code: number[];
  rarity: number[];
  artwork: number[];
  note: number[];
  year: (number | null)[];
  promo: (0 | 1)[];
  sealed: (0 | 1)[];
}
/** /saved/prices.json: every product with a store price, with its offers. */
export interface SavedPrices {
  builtAt: string;
  products: (ItemDetail & { text: string })[];
}

interface Row {
  order: number;
  text: string;
  name: string;
  item: () => CatalogItem;
  game: string;
  domain: string;
  category: string;
  set: string;
  cents: number | null;
  usd: boolean;
  current: boolean;
  soldOut: boolean;
  stores: number;
  artwork: string;
  promo: boolean;
}

// Must stay identical to normalizeSearchText in backend/src/catalog/text.ts.
const PUNCTUATION = /[-_.,:;!?()[\]{}"&+*|~@#$%^=<>\\‐‑‒–—•·★☆“”]+/g;
export function normalizeText(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’‘`]/g, "").replace(PUNCTUATION, " ").replace(/\s+/g, " ").trim();
}

const GAME_ALIASES: readonly (readonly [string, string])[] = [
  ["magic the gathering", "MTG"], ["mtg", "MTG"], ["pokemon", "POKEMON"], ["yu gi oh", "YUGIOH"], ["yugioh", "YUGIOH"], ["one piece", "ONE_PIECE"],
  ["flesh and blood", "FLESH_AND_BLOOD"], ["star wars unlimited", "STAR_WARS_UNLIMITED"], ["lorcana", "LORCANA"], ["digimon", "DIGIMON"], ["riftbound", "RIFTBOUND"],
];
function splitGame(text: string): { game: string | null; rest: string } {
  const padded = ` ${text} `;
  for (const [alias, game] of GAME_ALIASES) {
    const at = padded.indexOf(` ${alias} `);
    if (at >= 0) return { game, rest: `${padded.slice(0, at)} ${padded.slice(at + alias.length + 1)}`.replace(/\s+/g, " ").trim() };
  }
  return { game: null, rest: text };
}

const isCurrentAt = (observedAt: string, now: number) => now - Date.parse(observedAt) < DAY_MS;

/** Letters changed, added, removed or swapped between two short texts; stops counting at 3. Same as in the API. */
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

const stockOf = (o: OfferGroup["offers"][number]) => (["IN", "UNKNOWN", "OUT"] as const)[stockRank(o)]!;

/** The same product as it stands now: offers checked over 24 hours ago become dated history, as they do in the API. */
export function ageDetail(detail: ItemDetail, now = Date.now()): ItemDetail {
  const groups = detail.groups.map((g): OfferGroup => {
    const age = (o: OfferGroup["offers"][number]) => {
      const fresh = o.freshness.isFresh && isCurrentAt(o.freshness.observedAt, now);
      const freshness = { ...o.freshness, isFresh: fresh, ageSeconds: Math.max(0, Math.round((now - Date.parse(o.freshness.observedAt)) / 1000)) };
      if (fresh || !o.freshness.isFresh) return { ...o, freshness };
      return { ...o, freshness, eligibility: { eligibleForItemComparison: false, eligibleForDeliveredComparison: false, exclusionReasons: ["STALE_OBSERVATION", ...o.eligibility.exclusionReasons] } };
    };
    const all = g.offers.map(age);
    const offers = all.filter(o => o.freshness.isFresh);
    if (offers.length === g.offers.length) return { ...g, offers, deliveredOffers: g.deliveredOffers.map(age), excludedOffers: g.excludedOffers.map(age) };
    const prices = offers.map(o => o.itemPriceCents).filter((c): c is number => c !== null);
    const deliveredOffers = g.deliveredOffers.map(age).filter(o => o.freshness.isFresh);
    const delivered = deliveredOffers.map(o => o.deliveredPriceCents ?? o.estimatedDeliveredPriceCents).filter((c): c is number => c !== null);
    return {
      ...g, ...(g.recorded && { recorded: { ...g.recorded, currentStores: new Set(offers.map(o => o.retailer.id)).size } }), offers, deliveredOffers, excludedOffers: [...all.filter(o => !o.freshness.isFresh), ...g.excludedOffers.map(age)],
      comparisonBasis: offers.length === 0 ? "NONE" : deliveredOffers.length ? g.comparisonBasis : "ITEM",
      summary: {
        availableOfferCount: offers.length, deliveredComparableCount: deliveredOffers.length, excludedOfferCount: all.length - offers.length + g.excludedOffers.length,
        retailerCount: new Set(offers.map(o => o.retailer.id)).size,
        lowestItemPriceCents: prices.length ? Math.min(...prices) : null, highestItemPriceCents: prices.length ? Math.max(...prices) : null,
        lowestDeliveredPriceCents: delivered.length ? Math.min(...delivered) : null,
        cheapestItemRetailer: offers.find(o => o.itemPriceCents === Math.min(...prices))?.retailer ?? null, cheapestDeliveredRetailer: deliveredOffers[0]?.retailer ?? null,
      },
    };
  });
  const { price } = detail.item;
  if (!price?.isCurrent || isCurrentAt(price.observedAt, now)) return { item: detail.item, groups };
  // No longer current, so the price shown is the lowest one in stock when last seen, as in the catalog build.
  const recorded = groups.flatMap(g => [...g.offers, ...g.excludedOffers]).filter(o => o.currency === price.currency && o.itemPriceCents !== null)
    .sort((a, b) => stockRank(a) - stockRank(b) || a.itemPriceCents! - b.itemPriceCents! || Date.parse(b.freshness.observedAt) - Date.parse(a.freshness.observedAt))[0];
  const cents = recorded?.itemPriceCents ?? price.cents;
  return { item: { ...detail.item, price: { ...price, cents, observedAt: recorded?.freshness.observedAt ?? price.observedAt, isCurrent: false, stock: recorded ? stockOf(recorded) : "UNKNOWN", inStockStores: 0 } }, groups };
}

const ARTWORK: Partial<Record<Printing, string>> = { BORDERLESS: "Borderless", EXTENDED: "Extended art", SHOWCASE: "Showcase", FULL_ART: "Full art", SERIALIZED: "Serialized" };
const printed = (r: Row, p: Printing) => (p === "PROMO" ? r.promo : p === "FOIL" ? `${r.text} `.includes(" foil ") && !`${r.text} `.includes(" non foil ") : r.artwork.includes(ARTWORK[p]!));

export class SavedCatalog {
  private readonly rows: Row[] = [];
  private readonly details = new Map<string, ItemDetail & { text: string }>();
  private readonly cardAt = new Map<string, number>();
  private readonly cards: SavedCards;
  private readonly single: boolean;

  constructor(cards: SavedCards, prices: SavedPrices, summary: CatalogSummary, now = Date.now()) {
    this.cards = cards;
    this.single = summary.multiStoreCards === 0;
    for (const p of prices.products) {
      const detail = ageDetail(p, now);
      const { item } = detail;
      this.details.set(item.id, p);
      this.rows.push({
        order: Number(item.id.replace("s", "-")), text: p.text, name: normalizeText(item.name), item: () => item, game: item.game, domain: item.domain, category: item.category,
        set: item.kind === "CARD" ? normalizeText([item.setName, item.setCode].filter(Boolean).join(" ")) : "", cents: item.price?.cents ?? null, usd: item.price?.currency === "USD",
        current: item.price?.isCurrent ?? false, soldOut: item.price?.stock === "OUT", stores: item.storeCount, artwork: item.artwork ?? "", promo: item.isPromo,
      });
    }
    const words = cards.words.map(normalizeText);
    for (let i = 0; i < cards.id.length; i++) {
      this.cardAt.set(String(cards.id[i]), i);
      const name = normalizeText(cards.name[i]!);
      const set = [words[cards.set[i]!], words[cards.code[i]!]].filter(Boolean).join(" ");
      const number = cards.number[i];
      this.rows.push({
        order: cards.id[i]!, text: ` ${[name, set, number ? normalizeText(number) : "", cards.year[i] ?? "", words[cards.artwork[i]!] ?? ""].filter(Boolean).join(" ")}`,
        name, item: () => this.card(i), game: cards.games[cards.game[i]!]!, domain: "TCG", category: cards.sealed[i] ? "SEALED" : "SINGLE", set, cents: null, usd: false, current: false, soldOut: false, stores: 0, artwork: cards.words[cards.artwork[i]!] ?? "", promo: cards.promo[i] === 1,
      });
    }
  }

  private card(i: number): CatalogItem {
    const c = this.cards;
    const word = (n: number) => c.words[n] ?? null;
    return {
      id: String(c.id[i]), kind: "CARD", domain: "TCG", game: c.games[c.game[i]!]!, category: c.sealed[i] ? "SEALED" : "SINGLE", name: c.name[i]!, setName: word(c.set[i]!), setCode: word(c.code[i]!),
      number: c.number[i] ?? null, rarity: word(c.rarity[i]!), edition: null, artwork: word(c.artwork[i]!), note: word(c.note[i]!), year: c.year[i] ?? null, isPromo: c.promo[i] === 1,
      imageUrl: null, storeCount: 0, storeName: null, price: null,
    };
  }

  item(id: string): ItemDetail | null {
    const priced = this.details.get(id);
    if (priced) return ageDetail(priced);
    const at = this.cardAt.get(id);
    return at === undefined ? null : { item: this.card(at), groups: [] };
  }

  /** Null when the saved copy cannot answer (prices per condition are only in the API). */
  search(s: SearchState, limit: number): { items: CatalogItem[]; total: number; corrected?: string } | null {
    const found = this.searchExactly(s, limit);
    if (!found || found.total > 0 || !s.q) return found;
    const typed = normalizeText(s.q);
    const split = s.game ? { game: s.game, rest: typed } : splitGame(typed);
    const corrected = this.correct(split.rest, split.game);
    if (!corrected) return found;
    const second = this.searchExactly({ ...s, q: corrected, ...(split.game ? { game: split.game } : {}) }, limit)!;
    return second.total > 0 ? { ...second, corrected } : found;
  }

  /** The known name closest to a search that found nothing; words with digits are kept as typed. */
  private correct(text: string, game: string | null): string | null {
    const words = text.split(" ");
    const letters = words.filter(w => !/\d/.test(w)).join(" ");
    if (letters.length < 4) return null;
    const allowed = letters.length < 8 ? 1 : 2;
    const close = new Map<string, { name: string; off: number; stores: number; items: number }>();
    for (const r of this.rows) {
      if (Math.abs(r.name.length - letters.length) > allowed || (r.name[0] !== letters[0] && r.name[1] !== letters[1]) || (game && r.game !== game)) continue;
      const key = `${r.game} ${r.name}`;
      const seen = close.get(key);
      if (seen) { seen.items++; seen.stores = Math.max(seen.stores, r.stores); continue; }
      const off = slips(letters, r.name);
      if (off > 0 && off <= allowed) close.set(key, { name: r.name, off, stores: r.stores, items: 1 });
    }
    const [best] = [...close.values()].sort((a, b) => a.off - b.off || b.stores - a.stores || b.items - a.items || a.name.length - b.name.length || (a.name < b.name ? -1 : 1));
    return best ? [best.name, ...words.filter(w => /\d/.test(w))].join(" ") : null;
  }

  private searchExactly(s: SearchState, limit: number): { items: CatalogItem[]; total: number } | null {
    if (s.condition) return null;
    let text = s.q ? normalizeText(s.q) : "";
    let game = s.game;
    if (text && !game) {
      const split = splitGame(text);
      if (split.game) { game = split.game; text = split.rest; }
    }
    const tokens = text.split(" ").filter(Boolean).slice(0, 8).map(t => ` ${t}`);
    const nothing = Boolean(s.q) && !text && !game;
    const set = s.set ? normalizeText(s.set) : null;
    const priced = s.minPriceCents !== undefined || s.maxPriceCents !== undefined;
    const found = nothing ? [] : this.rows.filter(r =>
      (!game || r.game === game) && (!s.domain || r.domain === s.domain) && (!s.category || r.category === s.category) && (!s.inStock || r.current) && (!s.minStores || r.stores >= s.minStores) && (!s.printing || printed(r, s.printing))
      && (!priced || (r.usd && r.cents !== null && r.cents >= (s.minPriceCents ?? 0) && r.cents <= (s.maxPriceCents ?? Infinity)))
      && (set === null || (r.order > 0 && r.set.includes(set))) && tokens.every(t => r.text.includes(t)));
    const usdFirst = (a: Row, b: Row) => Number(!a.usd) - Number(!b.usd);
    const nullsLast = (a: Row, b: Row) => Number(a.cents === null) - Number(b.cents === null);
    const dearest = (a: Row, b: Row) => usdFirst(a, b) || nullsLast(a, b) || (b.cents ?? 0) - (a.cents ?? 0) || b.order - a.order;
    const popular = this.single ? dearest : (a: Row, b: Row) => b.stores - a.stores || dearest(a, b);
    // Whole words first, then priced products, then the closest name, as in the API.
    const typed = normalizeText(s.q ?? "");
    const rank = new Map(text ? found.map(r => [r, tokens.filter(t => `${r.text} `.includes(`${t} `)).length]) : []);
    const place = (r: Row) => (r.name === text || r.name === typed ? 0 : `${text} `.startsWith(`${r.name} `) ? 1 : r.name.startsWith(`${text} `) ? 2 : ` ${r.name}`.includes(` ${text}`) ? 3 : 4);
    const sort = s.sort ?? (text ? "relevance" : "popular");
    // Products last seen sold out follow the ones that were available, as in the API.
    const late = (a: Row, b: Row) => Number(a.soldOut) - Number(b.soldOut);
    const browse = (a: Row, b: Row) => Number(a.stores === 0) - Number(b.stores === 0) || late(a, b) || popular(a, b);
    const by: Record<string, (a: Row, b: Row) => number> = {
      price_asc: (a, b) => usdFirst(a, b) || nullsLast(a, b) || (a.cents ?? 0) - (b.cents ?? 0) || b.order - a.order,
      price_desc: dearest,
      name_asc: (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : b.order - a.order),
      relevance: text ? (a, b) => rank.get(b)! - rank.get(a)! || nullsLast(a, b) || late(a, b) || place(a) - place(b) || Number(b.order > 0) - Number(a.order > 0) || popular(a, b) : browse,
    };
    found.sort(by[sort] ?? browse);
    const from = ((s.page ?? 1) - 1) * limit;
    return { items: found.slice(from, from + limit).map(r => r.item()), total: found.length };
  }

  suggest(q: string, limit: number): Suggestions {
    const split = splitGame(normalizeText(q));
    const text = split.rest || normalizeText(q);
    const game = split.rest ? split.game : null;
    const tokens = text.split(" ").slice(0, 8).map(t => ` ${t}`);
    const names = new Map<string, { text: string; game: string; itemCount: number; name: string; stores: number }>();
    if (text) {
      for (const r of this.rows) {
        if ((game && r.game !== game) || !tokens.every(t => ` ${r.name}`.includes(t))) continue;
        const key = `${r.game} ${r.name}`;
        const seen = names.get(key);
        if (seen) { seen.itemCount++; seen.stores = Math.max(seen.stores, r.stores); }
        else names.set(key, { text: r.item().name, game: r.game, itemCount: 1, name: r.name, stores: r.stores });
      }
    }
    const place = (n: string) => (n === text ? 0 : n.startsWith(text) ? 1 : 2);
    const suggestions = [...names.values()].sort((a, b) => place(a.name) - place(b.name) || b.stores - a.stores || b.itemCount - a.itemCount || a.name.length - b.name.length || (a.name < b.name ? -1 : 1))
      .slice(0, limit).map(({ text: t, game: g, itemCount }) => ({ text: t, game: g, itemCount }));
    return { query: q, didYouMean: null, suggestions };
  }
}

/** The saved homepage, with prices older than a day no longer called current. */
export function ageSummary(s: CatalogSummary, now = Date.now()): CatalogSummary {
  const old = (i: CatalogItem) => Boolean(i.price?.isCurrent) && !isCurrentAt(i.price!.observedAt, now);
  const age = (i: CatalogItem) => (old(i) ? { ...i, price: { ...i.price!, isCurrent: false, stock: "IN" as const, inStockStores: 0 } } : i);
  return { ...s, ...(s.shop && { shop: { ...s.shop, premium: s.shop.premium.map(age), singles: s.shop.singles.map(age), sealed: s.shop.sealed.map(age), budget: s.shop.budget.map(age) } }), inStock: s.inStock.filter(i => !old(i)), valuable: s.valuable.map(age), shelves: s.shelves.map(x => ({ ...x, items: x.items.map(age) })) };
}
