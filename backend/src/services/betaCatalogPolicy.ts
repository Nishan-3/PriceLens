/**
 * Decides which cards the hosted beta carries. Pure functions: no database and no clock, so a policy can be
 * previewed (`npm run beta:plan`) and tested before anything is published. Settings: config/beta-catalog-policy.json,
 * explained in docs/HOSTED_BETA.md.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";

const bytes = z.int().positive();
const weight = z.number().nonnegative();

export const catalogPolicySchema = z.strictObject({
  version: z.literal(1),
  /**
   * PREMIUM: cards at or above the minimum reference price.
   * COMPARISON_FIRST: cards that several stores sell, at any price, plus the PREMIUM cards.
   * BROAD_CATALOG: every eligible card.
   */
  mode: z.enum(["PREMIUM", "COMPARISON_FIRST", "BROAD_CATALOG"]),
  minimumReferencePriceCents: z.int().nonnegative(),
  storage: z.strictObject({
    maxBytes: bytes.max(800_000_000),
    preferredBytes: bytes,
    /** Bytes the database may grow for each byte sent (indexes, old row versions). */
    writeAmplification: z.number().min(1),
    /** Measured estimates used to choose cards before anything is written. */
    baseBytes: bytes, bytesPerOffer: bytes, bytesPerCard: bytes,
  }).refine(s => s.preferredBytes <= s.maxBytes, "preferredBytes must not exceed maxBytes"),
  games: z.union([z.literal("ALL"), z.array(z.string().regex(/^[A-Z0-9_]+$/)).min(1)]),
  categories: z.array(z.enum(["SINGLE", "SEALED"])).min(1),
  rarity: z.strictObject({
    preferred: z.array(z.string().min(1)),
    includeBelowMinimumPrice: z.boolean(),
    vintageUntilYear: z.int(),
  }),
  priority: z.strictObject({
    comparison: weight, rarity: weight, alternateArt: weight, specialEdition: weight, promo: weight, vintage: weight,
    sports: weight, completeIdentity: weight, sealed: weight, inStock: weight,
  }),
  comparison: z.strictObject({ minimumRetailers: z.int().min(2) }),
  quality: z.strictObject({
    /** An out-of-stock price this many times the in-stock median does not count toward the reference price. */
    outOfStockInflation: z.number().min(1),
    /** Nor does an ungraded single-store price this many times the card's other ungraded prices. */
    unsupportedOutlier: z.number().min(1),
  }),
  history: z.enum(["NONE", "ELIGIBLE"]),
  images: z.enum(["NONE", "ELIGIBLE_RETAILERS"]),
  retailers: z.strictObject({ reviewedList: z.string().regex(/^[a-z0-9-]+\.json$/), exclude: z.array(z.string()) }),
});
export type CatalogPolicy = z.infer<typeof catalogPolicySchema>;

export function parsePolicy(value: unknown): CatalogPolicy {
  const parsed = catalogPolicySchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid catalog policy: ${parsed.error.issues.map(i => `${i.path.join(".") || "policy"}: ${i.message}`).join("; ")}`);
}

export function loadPolicy(path: string): CatalogPolicy {
  return parsePolicy(JSON.parse(readFileSync(path, "utf8")));
}

/** One matched, active listing of an eligible store. IDs stay strings: they are 64-bit. */
export interface CandidateOffer {
  id: string; productId: string; variantId: string; retailer: string;
  title: string; url: string; baseUrl: string;
  priceCents: number | null; currency: string | null; inStock: boolean | null; placeholder: boolean;
  condition: string | null; isGraded: boolean; gradingCompany: string | null; grade: string | null;
  listingGame: string | null; listingCategory: string | null; listingNumber: string | null;
  game: string; category: string; name: string; collectorNumber: string | null; setName: string | null;
  domain: string; rarity: string | null; edition: string | null; artworkVariant: string | null; isPromo: boolean;
  releaseYear: number | null; serialNumbered: string | null; isAutograph: boolean; isMemorabilia: boolean;
}

export type HoldReason =
  | "NO_VALID_PRICE" | "NOT_USD" | "PLACEHOLDER_PRICE" | "DECIMAL_ERROR" | "OUTSIDE_STORE_SITE"
  | "SEALED_LABEL_ON_SINGLE" | "SINGLE_LABEL_ON_SEALED" | "GRADED_AS_RAW" | "IDENTITY_MISMATCH" | "DUPLICATE_OFFER";

const PACKAGING = /\b(box(es)?|packs?|bundles?|decks?|tins?|cases?|blisters?|collections?|kits?|displays?|sets?|boosters?|trainers?|chests?|binders?)\b/i;
const SEALED_TITLE = /\b(booster (box|bundle|case|display)|elite trainer box|display box|sealed case)\b/i;
const GRADED_TITLE = /\b(PSA|BGS|CGC|SGC)[\s-]*(10|[1-9](\.5)?)\b/;
/** "028/072" and "28/72" are the same collector number. */
const key = (s: string | null) => (s ?? "").toUpperCase().replace(/\b0+(?=\d)/g, "").replace(/[^A-Z0-9]/g, "");

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Only prices for the same printing, condition and grade are ever compared. */
const groupKey = (o: CandidateOffer) =>
  [o.variantId, o.condition ?? "", o.isGraded, o.gradingCompany ?? "", o.grade ?? ""].join("|");

function groupBy<T>(items: T[], by: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = by(item);
    const list = map.get(k);
    if (list) list.push(item); else map.set(k, [item]);
  }
  return map;
}

/** One vote per store: its lowest price. A store that lists a card ten times does not outvote the others. */
const byStore = (offers: CandidateOffer[]) =>
  [...groupBy(offers, o => o.retailer).values()].map(list => Math.min(...list.map(o => o.priceCents!)));

function holdReason(o: CandidateOffer): HoldReason | null {
  if (o.currency !== "USD") return "NOT_USD";
  if (o.priceCents === null || o.priceCents <= 0) return "NO_VALID_PRICE";
  if (o.placeholder) return "PLACEHOLDER_PRICE";
  if (!o.url.startsWith(`${o.baseUrl.replace(/\/+$/, "")}/`)) return "OUTSIDE_STORE_SITE";
  if ((o.listingGame !== null && o.listingGame !== o.game) || (o.listingCategory !== null && o.listingCategory !== o.category)
    || (o.category === "SINGLE" && o.listingNumber !== null && key(o.listingNumber) !== key(o.collectorNumber))) return "IDENTITY_MISMATCH";
  if (o.category === "SEALED" && !PACKAGING.test(o.title)) return "SEALED_LABEL_ON_SINGLE";
  if (o.category === "SINGLE" && SEALED_TITLE.test(o.title)) return "SINGLE_LABEL_ON_SEALED";
  if (!o.isGraded && GRADED_TITLE.test(o.title)) return "GRADED_AS_RAW";
  return null;
}

/** Holds back listings with evidence of an error. A low price alone is never a reason. */
export function reviewOffers(offers: CandidateOffer[]): { kept: CandidateOffer[]; held: Map<string, HoldReason> } {
  const held = new Map<string, HoldReason>();
  for (const o of offers) {
    const reason = holdReason(o);
    if (reason) held.set(o.id, reason);
  }
  const seen = new Set<string>();
  for (const o of offers) {
    if (held.has(o.id)) continue;
    const same = [o.retailer, o.url, groupKey(o), o.priceCents, o.inStock].join("\n");
    if (seen.has(same)) held.set(o.id, "DUPLICATE_OFFER"); else seen.add(same);
  }
  for (const group of groupBy(offers.filter(o => !held.has(o.id)), groupKey).values()) {
    if (new Set(group.map(o => o.retailer)).size < 3) continue;
    for (const o of group) {
      // A slipped decimal point is exactly 100 times off what two or more other stores ask, not merely far off.
      const others = byStore(group.filter(x => x.retailer !== o.retailer));
      const ratio = o.priceCents! / median(others);
      const agree = Math.max(...others) <= 2 * Math.min(...others);
      if (agree && [100, 0.01].some(r => Math.abs(ratio / r - 1) < 0.05)) held.set(o.id, "DECIMAL_ERROR");
    }
  }
  return { kept: offers.filter(o => !held.has(o.id)), held };
}

export interface SelectedCard {
  productId: string; name: string; game: string; category: string;
  /** Median across stores for the card's most valuable supported printing and condition; null when none is supported. */
  referenceCents: number | null;
  /** Most stores that offer one same printing, condition and grade. */
  comparableRetailers: number;
  comparableOffers: number;
  score: number; signals: string[]; offers: CandidateOffer[];
}

function describeCard(offers: CandidateOffer[], policy: CatalogPolicy): SelectedCard {
  const first = offers[0]!;
  const groups = [...groupBy(offers, groupKey).values()].map(list => {
    const stocked = list.filter(o => o.inStock === true);
    const ceiling = stocked.length ? median(byStore(stocked)) * policy.quality.outOfStockInflation : Infinity;
    const usable = list.filter(o => o.inStock === true || o.priceCents! <= ceiling);
    return { graded: list[0]!.isGraded, size: list.length, stores: new Set(list.map(o => o.retailer)).size, price: median(byStore(usable)) };
  });
  const supported = groups.filter(g => {
    if (g.graded || g.stores > 1) return true;
    const others = groups.filter(x => x !== g && !x.graded).map(x => x.price);
    return !others.length || g.price <= median(others) * policy.quality.unsupportedOutlier;
  });
  const min = policy.comparison.minimumRetailers;
  const comparable = groups.filter(g => g.stores >= min);

  const w = policy.priority;
  const signals: [string, number][] = [];
  const add = (name: keyof typeof w, on: boolean) => { if (on) signals.push([name, w[name]]); };
  const plain = (s: string | null) => s !== null && !/^(none|unspecified|unknown|n\/a|standard|normal|unlimited)$/i.test(s.trim());
  add("comparison", comparable.length > 0);
  // Every collectibility signal comes from catalog metadata. Price is never evidence of rarity.
  add("rarity", first.rarity !== null && policy.rarity.preferred.some(r => r.toLowerCase() === first.rarity!.trim().toLowerCase()));
  add("alternateArt", plain(first.artworkVariant));
  add("specialEdition", plain(first.edition));
  add("promo", first.isPromo);
  add("vintage", first.releaseYear !== null && first.releaseYear <= policy.rarity.vintageUntilYear);
  add("sports", first.domain === "SPORTS" && (first.serialNumbered !== null || first.isAutograph || first.isMemorabilia));
  add("completeIdentity", first.category === "SEALED" ? first.setName !== null : first.setName !== null && first.collectorNumber !== null && first.rarity !== null);
  add("sealed", first.category === "SEALED");
  add("inStock", offers.some(o => o.inStock === true));
  return {
    productId: first.productId, name: first.name, game: first.game, category: first.category,
    referenceCents: supported.length ? Math.round(Math.max(...supported.map(g => g.price))) : null,
    comparableRetailers: Math.max(0, ...comparable.map(g => g.stores)),
    comparableOffers: comparable.reduce((n, g) => n + g.size, 0),
    score: signals.reduce((n, [, v]) => n + v, 0), signals: signals.map(([n]) => n), offers,
  };
}

export interface Selection {
  /** In priority order. Every kept offer of a selected card is included, whatever its price. */
  cards: SelectedCard[];
  held: Map<string, HoldReason>;
  /** Cards the policy does not ask for, and cards that did not fit the preferred size. */
  notSelected: number; leftOutForStorage: number;
  estimatedBytes: number;
}

export function selectCatalog(offers: CandidateOffer[], policy: CatalogPolicy): Selection {
  const { kept, held } = reviewOffers(offers);
  const all = [...groupBy(kept, o => o.productId).values()].map(list => describeCard(list, policy));
  const wanted = all.filter(c => {
    if (policy.games !== "ALL" && !policy.games.includes(c.game)) return false;
    if (!(policy.categories as string[]).includes(c.category)) return false;
    if (policy.mode === "BROAD_CATALOG") return true;
    if (policy.mode === "COMPARISON_FIRST" && c.comparableRetailers > 0) return true;
    if (policy.rarity.includeBelowMinimumPrice && c.signals.includes("rarity")) return true;
    return c.referenceCents !== null && c.referenceCents >= policy.minimumReferencePriceCents;
  });
  wanted.sort((a, b) => b.score - a.score || b.comparableRetailers - a.comparableRetailers
    || (b.referenceCents ?? 0) - (a.referenceCents ?? 0) || (BigInt(a.productId) < BigInt(b.productId) ? -1 : 1));

  const { baseBytes, bytesPerOffer, bytesPerCard, preferredBytes } = policy.storage;
  const cards: SelectedCard[] = [];
  let estimatedBytes = baseBytes;
  for (const card of wanted) {
    const cost = bytesPerCard + card.offers.length * bytesPerOffer;
    // Stop at the first card that does not fit, so a lower priority card never replaces a higher one.
    if (estimatedBytes + cost > preferredBytes) break;
    estimatedBytes += cost;
    cards.push(card);
  }
  return { cards, held, notSelected: all.length - wanted.length, leftOutForStorage: wanted.length - cards.length, estimatedBytes };
}

const BANDS: [string, number][] = [
  ["Under $10", 0], ["$10-$24.99", 1000], ["$25-$49.99", 2500], ["$50-$99.99", 5000], ["$100-$249.99", 10000],
  ["$250-$499.99", 25000], ["$500-$999.99", 50000], ["$1,000 and above", 100000],
];

/** Counts for the dry run and the publish log. */
export function summarize(selection: Selection, policy: CatalogPolicy) {
  const { cards, held } = selection;
  const offers = cards.flatMap(c => c.offers);
  const tally = (values: string[]) => {
    const out: Record<string, number> = {};
    for (const v of values) out[v] = (out[v] ?? 0) + 1;
    return out;
  };
  const band = (cents: number) => BANDS.filter(([, from]) => cents >= from).at(-1)![0];
  return {
    mode: policy.mode, minimumReferencePriceCents: policy.minimumReferencePriceCents,
    cards: cards.length, offers: offers.length, inStockOffers: offers.filter(o => o.inStock === true).length,
    retailers: tally(offers.map(o => o.retailer)),
    comparableCards: cards.filter(c => c.comparableRetailers > 0).length,
    comparableOffers: cards.reduce((n, c) => n + c.comparableOffers, 0),
    games: tally(cards.map(c => c.game)), categories: tally(cards.map(c => c.category)), signals: tally(cards.flatMap(c => c.signals)),
    priceBands: Object.fromEntries(BANDS.map(([name]) => {
      const inBand = cards.filter(c => c.referenceCents !== null && band(c.referenceCents) === name);
      return [name, { cards: inBand.length, offers: inBand.reduce((n, c) => n + c.offers.length, 0) }];
    })),
    heldForReview: tally([...held.values()]),
    notSelected: selection.notSelected, leftOutForStorage: selection.leftOutForStorage,
    estimatedBytes: selection.estimatedBytes, preferredBytes: policy.storage.preferredBytes, maxBytes: policy.storage.maxBytes,
  };
}
