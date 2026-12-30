/**
 * Serves the compact catalog: everything, offers included, comes from one self-contained database.
 * Used when CATALOG_SNAPSHOT=1. The master database is never opened for catalog pages.
 */
import type { CardOfferCandidateRow, CardSummaryRecord } from "../repositories/cardRepository.js";
import { buildCardOffersComparison, type ComparisonGroupView, type OfferEligibilityReason } from "../services/cardComparisonService.js";
import type { CatalogDb } from "./database.js";
import { decodePack } from "./offerPack.js";

export interface CardIdentity {
  id: string;
  domain: string;
  game: string;
  category: string;
  name: string;
  setCode: string | null;
  setName: string | null;
  number: string | null;
  rarity: string | null;
  edition: string | null;
  artwork: string | null;
  year: number | null;
  packCount?: number | null;
  cardsPerPack?: number | null;
}

/**
 * Ids of checked sealed products, to which only listings whose title proved the product are linked. The range lies
 * between the master's own ids (hundreds of thousands) and the open card lists (from 1,000,000,000, see openData.ts).
 */
export const SEALED_ID_BASE = 900_000_000;
export const SEALED_ID_SPACE = 90_000_000;
const isCheckedSealed = (id: number): boolean => id >= SEALED_ID_BASE && id < SEALED_ID_BASE + SEALED_ID_SPACE;

/** Reasons that say "not buyable right now", as opposed to "this is a different card". */
export const NOT_IDENTITY = new Set<OfferEligibilityReason>([
  "STALE_OBSERVATION", "MISSING_PRICE", "OUT_OF_STOCK", "UNKNOWN_AVAILABILITY", "UNKNOWN_SHIPPING", "UNSAFE_TOTAL", "UNKNOWN_CONDITION", "MISSING_GRADE", "MISSING_FINISH",
]);

export function cardSummary(card: CardIdentity): CardSummaryRecord {
  return {
    id: card.id, collectibleDomain: card.domain as CardSummaryRecord["collectibleDomain"], game: card.game, category: card.category as CardSummaryRecord["category"],
    name: card.name, setCode: card.setCode, setName: card.setName, collectorNumber: card.number, rarity: card.rarity, series: null, edition: card.edition,
    artworkVariant: card.artwork, isPromo: false, sport: null, league: null, playerName: null, team: null, releaseYear: card.year, parallelName: null,
    serialNumbered: null, isRookie: false, isAutograph: false, isMemorabilia: false, packCount: null, cardsPerPack: null, imageUrl: null, variantCount: 0,
    activeOfferCount: 0, inStockOfferCount: 0, retailerCount: 0, lowestInStockPriceCents: null, lowestInStockCurrency: null, priceByCurrency: [], createdAt: "", updatedAt: "",
  };
}

/**
 * Comparison groups, without offers whose own title, set or number names a different card.
 * Offers of a checked sealed product are compared by the product they were proved to be, not by each store's wording,
 * and as English, which is what these products are. The page still shows what the store wrote (as in offers.ts).
 */
export function identityGroups(card: CardIdentity, candidates: readonly CardOfferCandidateRow[]): ComparisonGroupView[] {
  const query = { market: "ALL" as const, includeIneligible: true, includeUnavailable: true };
  const checked = card.category === "SEALED" && isCheckedSealed(Number(card.id));
  const stated = new Map(checked ? candidates.map(c => [c.listingId, { title: c.title, language: c.language }]) : []);
  const compared = checked ? candidates.map(c => ({ ...c, title: card.name, language: c.language ?? "English" })) : candidates;
  const shown = <T extends { listingId: string }>(o: T): T => ({ ...o, ...stated.get(o.listingId) });
  return buildCardOffersComparison(cardSummary(card), compared, query as Parameters<typeof buildCardOffersComparison>[2]).groups
    .map(g => ({ ...g, offers: g.offers.map(shown), deliveredOffers: g.deliveredOffers.map(shown), excludedOffers: g.excludedOffers.filter(o => o.eligibility.exclusionReasons.every(r => NOT_IDENTITY.has(r))).map(shown) }))
    .filter(g => g.offers.length + g.excludedOffers.length > 0);
}

export function identityOffers(card: CardIdentity, candidates: readonly CardOfferCandidateRow[]): { kept: Set<string>; comparableStores: number } {
  const kept = new Set<string>();
  let comparableStores = 0;
  for (const g of identityGroups(card, candidates)) {
    const offers = [...g.offers, ...g.excludedOffers];
    for (const o of offers) kept.add(o.listingId);
    const c = g.compatibility;
    if (c.isGraded ? c.gradingCompany && c.grade : c.condition && c.condition !== "UNKNOWN") {
      comparableStores = Math.max(comparableStores, new Set(offers.map(o => o.retailer.id)).size);
    }
  }
  return { kept, comparableStores };
}

interface Attr {
  id: number; language: string | null; finish: string | null; edition: string | null; artwork: string | null; series: string | null; rarity: string | null;
  parallel: string | null; serial: string | null; rookie: boolean; autograph: boolean; memorabilia: boolean; graded: boolean; condition: string | null;
  company: string | null; grade: string | null; sport: string | null; league: string | null; player: string | null; team: string | null; year: number | null; currency: string;
}
interface Dictionaries {
  attrs: Map<number, Attr>;
  hosts: Map<number, string>;
  hostStore: Map<number, { id: number; name: string; slug: string }>;
  shipping: Map<string, NonNullable<CardOfferCandidateRow["shippingPolicy"]>>;
  dictionary: Buffer;
}

/** SQL that identifies the published build. Offers can only be read with the dictionaries of their own build. */
export const CATALOG_VERSION = "(SELECT concat(extract(epoch FROM built_at), ' ', (SELECT md5(dictionary) FROM pack_dictionary), ' ', (SELECT count(*) FROM attr)) FROM summary)";

let loaded: { version: string; value: Promise<Dictionaries> } | null = null;
/** Loaded once per build, and again when the catalog is republished while this process runs. */
export function dictionaries(db: CatalogDb, version: string): Promise<Dictionaries> {
  if (loaded?.version === version) return loaded.value;
  const value = (async () => {
    const [attrs, hosts, shipping, dict] = await Promise.all([
      db.query<Attr>("SELECT * FROM attr"),
      db.query<{ id: number; prefix: string; store_id: number; name: string; slug: string }>(
        "SELECT h.id, h.prefix, s.id AS store_id, s.name, s.slug FROM host h JOIN store s ON s.id = h.retailer_id"),
      db.query<NonNullable<CardOfferCandidateRow["shippingPolicy"]>>(`SELECT retailer_id::text AS "retailerId", country_code AS "countryCode", currency, policy_status AS "policyStatus",
        flat_rate_cents::int AS "flatRateCents", free_shipping_threshold_cents::int AS "freeShippingThresholdCents", minimum_order_cents::int AS "minimumOrderCents",
        shipping_method AS "shippingMethod", exceptions_note AS "exceptionsNote", source_url AS "sourceUrl", verified_at::text AS "verifiedAt" FROM shipping`),
      db.query<{ dictionary: Buffer; version: string }>(`SELECT dictionary, ${CATALOG_VERSION} AS version FROM pack_dictionary`),
    ]);
    if (dict.rows[0]!.version !== version) throw new Error("The catalog was republished during this request");
    return {
      attrs: new Map(attrs.rows.map(a => [a.id, a])),
      hosts: new Map(hosts.rows.map(h => [h.id, h.prefix])),
      hostStore: new Map(hosts.rows.map(h => [h.id, { id: h.store_id, name: h.name, slug: h.slug }])),
      shipping: new Map(shipping.rows.map(p => [`${p.retailerId} ${p.currency}`, p])),
      dictionary: dict.rows[0]!.dictionary,
    };
  })();
  const entry = { version, value };
  loaded = entry;
  value.catch(() => { if (loaded === entry) loaded = null; });
  return value;
}

/** Rebuilds the offer rows the comparison service expects. */
export function unpackCandidates(item: CardIdentity, promo: boolean, pack: Buffer, d: Dictionaries): CardOfferCandidateRow[] {
  const now = Date.now();
  return decodePack(item.name, pack, d.hosts, d.dictionary).map((o): CardOfferCandidateRow => {
    const a = d.attrs.get(o.attrId)!;
    const store = d.hostStore.get(o.hostId)!;
    const checked = new Date(o.checkedAt * 1000).toISOString();
    const age = Math.max(0, Math.round(now / 1000 - o.checkedAt));
    return {
      listingId: `${store.id}:${o.offerKey}`, variantId: String(o.variantId), retailerId: String(store.id), retailerName: store.name, retailerSlug: store.slug,
      offerKey: o.offerKey, externalOfferId: o.offerKey.split(":")[2] ?? null, title: o.title, cardName: item.name, setCode: item.setCode, setName: item.setName,
      collectorNumber: item.number, language: a.language, finish: a.finish, isGraded: a.graded, cardCondition: a.condition, gradingCompany: a.company, grade: a.grade,
      collectibleDomain: item.domain as CardOfferCandidateRow["collectibleDomain"], game: item.game, productCategory: item.category as CardOfferCandidateRow["productCategory"],
      series: a.series, edition: a.edition, rarity: a.rarity, artworkVariant: a.artwork, certNumber: o.certNumber, barcode: null, availableQuantity: o.quantity,
      sport: a.sport, league: a.league, playerName: a.player, team: a.team, releaseYear: a.year, parallelName: a.parallel, serialNumbered: a.serial,
      isRookie: a.rookie, isAutograph: a.autograph, isMemorabilia: a.memorabilia, isPromo: promo, packCount: null, cardsPerPack: null, url: o.url, imageUrl: null,
      matchStatus: "MATCH", priceCents: o.priceCents, shippingCents: null, currency: a.currency, inStock: o.inStock,
      lastSeenAt: new Date(o.seenAt * 1000).toISOString(), lastCheckedAt: checked, observedAt: checked, ageSeconds: age,
      isFresh24h: o.checkedAt * 1000 <= now && age <= 86_400, shippingPolicy: d.shipping.get(`${store.id} ${a.currency}`) ?? null,
    };
  });
}
