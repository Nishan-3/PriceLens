/**
 * Collection coverage planning (P1).
 *
 * A Shopify store exposes overlapping collections ("Pokemon singles", "Pokemon singles - in stock",
 * "New arrivals"...). Fetching every collection downloads many offers more than once. This module
 * measures that overlap from evidence we already store (the offer keys of every checkpoint page)
 * and chooses which collections to refresh so every previously observed offer is still refreshed,
 * with fewer page requests.
 *
 * Everything here is a pure function of its inputs: no database, no network, no clock. Decisions are
 * scheduling decisions only. A deferred collection is still a collection: it is fetched again at its
 * revalidation time, and the next plan is computed from what that fetch observed. Nothing is ever
 * deleted, and absence from a collection never means a product was delisted.
 */

/** Evidence about one collection, built from its stored checkpoint pages. */
export interface CollectionEvidence {
  /** Stable identifier (catalog_subfeed_checkpoints.id). */
  id: string;
  handle: string | null;
  title: string | null;
  /** Pages one complete pass costs (the requests to refresh it once). */
  pages: number;
  /** Distinct offer keys observed on those pages. */
  offerKeys: readonly string[];
  /**
   * True when the pages describe one complete pass (contiguous from page 1 to the last page, or to
   * the platform's depth limit). Only complete evidence may justify deferring a collection.
   */
  complete: boolean;
  /** Never deferred: the root catalog head, and any collection the caller marks as required. */
  required?: boolean;
  /** Excluded from planning entirely (for example BLOCKED): never refreshed, so it covers nothing. */
  unavailable?: boolean;
}

/** Last observed stock state of an offer key (from listings.latest_in_stock). */
export type StockLookup = (offerKey: string) => boolean | undefined;

export type SelectionAlgorithm =
  /** Refresh every collection (the P0 behaviour). */
  | "ALL"
  /** Drop a collection only when its keys are a subset of one other kept collection. */
  | "SUBSET_ELIMINATION"
  /** Each key is owned by the largest collection containing it; keep collections that own a key. */
  | "LARGEST_OWNER"
  /** Weighted greedy set cover: most new keys per page first, then remove any collection made redundant. */
  | "GREEDY_PER_PAGE";

export const SELECTION_ALGORITHMS: readonly SelectionAlgorithm[] = [
  "ALL", "SUBSET_ELIMINATION", "LARGEST_OWNER", "GREEDY_PER_PAGE",
];

export interface CollectionOverlap {
  id: string;
  pages: number;
  /** Offers fetched by one pass (= distinct keys here; checkpoint pages store keys once). */
  keys: number;
  /** Keys found in no other collection of the retailer. */
  exclusiveKeys: number;
  /** Keys found in at least one other collection. */
  sharedKeys: number;
  /** exclusiveKeys / pages. */
  exclusiveKeysPerPage: number;
}

export interface OverlapReport {
  collections: CollectionOverlap[];
  /** Distinct keys over all collections. */
  uniqueKeys: number;
  /** Sum of keys over collections (what refreshing everything downloads). */
  fetchedKeys: number;
  totalPages: number;
  /** fetchedKeys / uniqueKeys (1 means no overlap). */
  redundancy: number;
}

/** Measures overlap between the collections of one retailer. O(total keys). */
export function measureCollectionOverlap(collections: readonly CollectionEvidence[]): OverlapReport {
  const usable = collections.filter(c => !c.unavailable);
  const membership = new Map<string, number>();
  for (const c of usable) for (const k of new Set(c.offerKeys)) membership.set(k, (membership.get(k) ?? 0) + 1);
  let fetchedKeys = 0;
  let totalPages = 0;
  const rows = usable.map(c => {
    const keys = new Set(c.offerKeys);
    let exclusive = 0;
    for (const k of keys) if (membership.get(k) === 1) exclusive++;
    fetchedKeys += keys.size;
    totalPages += c.pages;
    return {
      id: c.id,
      pages: c.pages,
      keys: keys.size,
      exclusiveKeys: exclusive,
      sharedKeys: keys.size - exclusive,
      exclusiveKeysPerPage: c.pages > 0 ? exclusive / c.pages : 0,
    };
  });
  return {
    collections: rows,
    uniqueKeys: membership.size,
    fetchedKeys,
    totalPages,
    redundancy: membership.size > 0 ? fetchedKeys / membership.size : 1,
  };
}

/** Deterministic order: larger first, then fewer pages, then id. */
function bySizeDesc(a: { id: string; size: number; pages: number }, b: { id: string; size: number; pages: number }): number {
  if (a.size !== b.size) return b.size - a.size;
  if (a.pages !== b.pages) return a.pages - b.pages;
  return compareIds(a.id, b.id);
}

function compareIds(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A collection must be refreshed regardless of overlap. */
function isForced(c: CollectionEvidence): boolean {
  return Boolean(c.required) || !c.complete || c.pages <= 0;
}

/**
 * Chooses the collections to refresh. Every algorithm returns a cover: each key observed in any
 * usable collection is in at least one selected collection. Forced collections (required, or with
 * incomplete evidence) are always selected. Unavailable collections are never selected.
 */
export function selectCollections(
  collections: readonly CollectionEvidence[],
  algorithm: SelectionAlgorithm,
): Set<string> {
  const usable = collections.filter(c => !c.unavailable);
  const keySets = new Map(usable.map(c => [c.id, new Set(c.offerKeys)]));
  const forced = usable.filter(isForced).map(c => c.id);
  const optional = usable.filter(c => !isForced(c));
  const selected = new Set<string>(forced);

  switch (algorithm) {
    case "ALL":
      for (const c of optional) selected.add(c.id);
      return selected;

    case "SUBSET_ELIMINATION": {
      // Index key -> collections containing it. X is a subset of Y when Y contains all |X| keys.
      const holders = new Map<string, string[]>();
      for (const c of usable) for (const k of keySets.get(c.id)!) {
        const list = holders.get(k);
        if (list) list.push(c.id); else holders.set(k, [c.id]);
      }
      const order = usable
        .map(c => ({ id: c.id, size: keySets.get(c.id)!.size, pages: c.pages }))
        .sort(bySizeDesc);
      const rank = new Map(order.map((c, i) => [c.id, i]));
      const dropped = new Set<string>();
      // Smallest first; a collection is dropped only for a kept superset that ranks before it (so two
      // identical collections never drop each other).
      for (const c of [...order].reverse()) {
        if (selected.has(c.id) || c.size === 0) continue;
        const counts = new Map<string, number>();
        for (const k of keySets.get(c.id)!) for (const other of holders.get(k)!) {
          if (other !== c.id) counts.set(other, (counts.get(other) ?? 0) + 1);
        }
        const superset = [...counts].some(([other, n]) =>
          n === c.size && !dropped.has(other) && rank.get(other)! < rank.get(c.id)!);
        if (superset) dropped.add(c.id);
      }
      for (const c of optional) if (!dropped.has(c.id)) selected.add(c.id);
      return selected;
    }

    case "LARGEST_OWNER": {
      const order = usable
        .map(c => ({ id: c.id, size: keySets.get(c.id)!.size, pages: c.pages }))
        .sort(bySizeDesc);
      const owner = new Map<string, string>();
      // Forced collections own their keys first, so an optional collection is not kept for keys a
      // forced one refreshes anyway.
      for (const c of order.filter(c => selected.has(c.id))) for (const k of keySets.get(c.id)!) if (!owner.has(k)) owner.set(k, c.id);
      for (const c of order) for (const k of keySets.get(c.id)!) if (!owner.has(k)) owner.set(k, c.id);
      for (const id of owner.values()) selected.add(id);
      return selected;
    }

    case "GREEDY_PER_PAGE": {
      const covered = new Set<string>();
      for (const id of selected) for (const k of keySets.get(id)!) covered.add(k);
      const remaining = optional.map(c => ({ c, gain: 0 }));
      const gainOf = (c: CollectionEvidence) => {
        let g = 0;
        for (const k of keySets.get(c.id)!) if (!covered.has(k)) g++;
        return g;
      };
      for (const r of remaining) r.gain = gainOf(r.c);
      // Lazy greedy: a stored gain is an upper bound (gains only fall), so recompute the best
      // candidate's gain and accept it if it still ranks first.
      const better = (a: { c: CollectionEvidence; gain: number }, b: { c: CollectionEvidence; gain: number }) => {
        const ra = a.gain / Math.max(1, a.c.pages);
        const rb = b.gain / Math.max(1, b.c.pages);
        if (ra !== rb) return ra > rb;
        if (a.gain !== b.gain) return a.gain > b.gain;
        return compareIds(a.c.id, b.c.id) < 0;
      };
      while (remaining.length > 0) {
        // Linear scan for the best stored ratio (O(n)); stored gains are upper bounds.
        let bestIdx = 0;
        for (let i = 1; i < remaining.length; i++) if (better(remaining[i]!, remaining[bestIdx]!)) bestIdx = i;
        const top = remaining[bestIdx]!;
        const fresh = gainOf(top.c);
        if (fresh !== top.gain) {
          top.gain = fresh;
          continue;
        }
        if (top.gain === 0) break;
        remaining.splice(bestIdx, 1);
        selected.add(top.c.id);
        for (const k of keySets.get(top.c.id)!) covered.add(k);
      }
      // Reverse delete: drop selected optional collections whose every key another selected
      // collection already refreshes, most expensive first.
      const count = new Map<string, number>();
      for (const id of selected) for (const k of keySets.get(id)!) count.set(k, (count.get(k) ?? 0) + 1);
      const optionalSelected = optional
        .filter(c => selected.has(c.id))
        .sort((a, b) => (b.pages - a.pages) || compareIds(b.id, a.id));
      for (const c of optionalSelected) {
        const keys = keySets.get(c.id)!;
        let redundant = true;
        for (const k of keys) if (count.get(k)! <= 1) { redundant = false; break; }
        if (redundant) {
          selected.delete(c.id);
          for (const k of keys) count.set(k, count.get(k)! - 1);
        }
      }
      return selected;
    }
  }
}

/** Collection names that claim to list only products in stock. */
const IN_STOCK_NAME = /(^|[^a-z])(in[-_ ]?stock|instock|available[-_ ]now|not[-_ ]zero)([^a-z]|$)/i;

export function looksInStockOnly(handle: string | null, title: string | null): boolean {
  return IN_STOCK_NAME.test(handle ?? "") || IN_STOCK_NAME.test(title ?? "");
}

/** Product part of an offer key: everything before the last ':' (shopify:<product>:<variant>). */
export function productOfOfferKey(offerKey: string): string {
  const i = offerKey.lastIndexOf(":");
  return i > 0 ? offerKey.slice(0, i) : offerKey;
}

export interface InStockVerification {
  id: string;
  verified: boolean;
  reason: string;
  products: number;
  /** Share of observed products with at least one in-stock variant at last observation. */
  productsWithStockShare: number;
}

/** Minimum share of products with stock for a collection to count as in-stock-only. */
export const DEFAULT_IN_STOCK_MIN_PRODUCT_SHARE = 0.95;
/** Fewer products than this is too little evidence to trust a stock-only claim. */
export const DEFAULT_IN_STOCK_MIN_PRODUCTS = 20;

/**
 * A collection counts as verified in-stock-only when (1) its name says so, (2) its evidence is a
 * complete pass, and (3) at least `minProductShare` of the products it returned had an in-stock
 * variant when last observed. Shopify stock collections are product-level: an in-stock product still
 * returns its sold-out variants, so variants are not expected to be in stock individually.
 */
export function verifyInStockCollection(
  c: CollectionEvidence,
  stockOf: StockLookup,
  options: { minProductShare?: number; minProducts?: number } = {},
): InStockVerification {
  const minShare = options.minProductShare ?? DEFAULT_IN_STOCK_MIN_PRODUCT_SHARE;
  const minProducts = options.minProducts ?? DEFAULT_IN_STOCK_MIN_PRODUCTS;
  const productStock = new Map<string, boolean>();
  for (const k of c.offerKeys) {
    const p = productOfOfferKey(k);
    const s = stockOf(k);
    if (s === undefined) continue;
    productStock.set(p, (productStock.get(p) ?? false) || s);
  }
  const products = productStock.size;
  const withStock = [...productStock.values()].filter(Boolean).length;
  const share = products > 0 ? withStock / products : 0;
  const base = { id: c.id, products, productsWithStockShare: share };
  if (!looksInStockOnly(c.handle, c.title)) return { ...base, verified: false, reason: "name does not claim in-stock only" };
  if (!c.complete) return { ...base, verified: false, reason: "no complete pass observed" };
  if (products < minProducts) return { ...base, verified: false, reason: `fewer than ${minProducts} observed products` };
  if (share < minShare) return { ...base, verified: false, reason: `only ${(share * 100).toFixed(1)}% of products had stock` };
  return { ...base, verified: true, reason: "name and observed stock agree" };
}

export type CollectionDecision =
  /** Refresh on the normal interval. */
  | "REFRESH"
  /** Every observed key is refreshed by selected collections: fetch again only at revalidation. */
  | "DEFER_REDUNDANT"
  /** A full collection whose in-stock products verified in-stock feeds refresh: full pass at reconciliation. */
  | "RECONCILE"
  /** Verified in-stock feed refreshed on the normal interval in place of its full collection. */
  | "REFRESH_IN_STOCK";

export interface CollectionPlanEntry {
  id: string;
  decision: CollectionDecision;
  reason: string;
  pages: number;
  keys: number;
  /** For DEFER_REDUNDANT: selected collections that contain this collection's keys (up to 5). */
  coveredBy: string[];
  /** Keys refreshed by no other selected collection (low-yield when below the threshold). */
  marginalKeys: number;
  lowYield: boolean;
}

export interface CollectionPlanOptions {
  algorithm?: SelectionAlgorithm;
  /** Prefer verified in-stock feeds for the normal interval; full collections reconcile less often. */
  preferInStock?: boolean;
  stockOf?: StockLookup;
  /** Minimum share of a full collection's in-stock keys the in-stock feeds must contain. */
  inStockCoverageMin?: number;
  /** Selected collections refreshing fewer exclusive keys than this are reported as low-yield. */
  lowYieldKeys?: number;
}

export interface CollectionPlan {
  algorithm: SelectionAlgorithm;
  entries: CollectionPlanEntry[];
  /** Pages per normal interval: REFRESH and REFRESH_IN_STOCK collections. */
  pagesPerInterval: number;
  /** Pages of every usable collection (the ALL plan). */
  pagesAll: number;
  uniqueKeys: number;
  /** Keys contained in a collection refreshed every interval. */
  keysRefreshedEachInterval: number;
  /** Keys refreshed only by RECONCILE passes (their freshness waits for reconciliation). */
  keysOnlyAtReconcile: number;
}

export const DEFAULT_LOW_YIELD_KEYS = 50;

/**
 * Builds the refresh plan for one retailer's collections.
 *
 * 1. Choose a cover with `algorithm`. Selected collections are REFRESH; the rest DEFER_REDUNDANT,
 *    which only ever applies to complete evidence whose every key a selected collection contains.
 * 2. With preferInStock: for each selected full collection whose observed in-stock keys are at least
 *    `inStockCoverageMin` contained in verified in-stock collections, those in-stock collections are
 *    REFRESH_IN_STOCK and the full collection RECONCILE. A deferred in-stock collection is promoted.
 */
export function planCollectionCoverage(
  collections: readonly CollectionEvidence[],
  options: CollectionPlanOptions = {},
): CollectionPlan {
  const algorithm = options.algorithm ?? "GREEDY_PER_PAGE";
  const lowYieldKeys = options.lowYieldKeys ?? DEFAULT_LOW_YIELD_KEYS;
  const usable = collections.filter(c => !c.unavailable);
  const keySets = new Map(usable.map(c => [c.id, new Set(c.offerKeys)]));
  const selected = selectCollections(usable, algorithm);
  const decisions = new Map<string, { decision: CollectionDecision; reason: string }>();
  for (const c of usable) {
    decisions.set(c.id, selected.has(c.id)
      ? { decision: "REFRESH", reason: isForced(c) ? (c.required ? "required feed" : "evidence incomplete") : "selected for coverage" }
      : { decision: "DEFER_REDUNDANT", reason: "every observed offer is in a selected collection" });
  }

  if (options.preferInStock && options.stockOf) {
    const stockOf = options.stockOf;
    const inStockFeeds = usable.filter(c => verifyInStockCollection(c, stockOf).verified);
    if (inStockFeeds.length > 0) {
      const inStockKeyUnion = new Set<string>();
      for (const s of inStockFeeds) for (const k of keySets.get(s.id)!) inStockKeyUnion.add(k);
      for (const c of usable) {
        if (decisions.get(c.id)!.decision !== "REFRESH" || isForced(c) || inStockFeeds.includes(c)) continue;
        const keys = keySets.get(c.id)!;
        const inStockKeys = [...keys].filter(k => stockOf(k) === true);
        if (inStockKeys.length === 0) continue;
        const contained = inStockKeys.filter(k => inStockKeyUnion.has(k)).length / inStockKeys.length;
        if (contained < (options.inStockCoverageMin ?? 0.98)) continue;
        // Promote the in-stock feeds that overlap this collection; the full collection reconciles.
        const helpers = inStockFeeds.filter(s => {
          for (const k of keySets.get(s.id)!) if (keys.has(k)) return true;
          return false;
        });
        for (const s of helpers) decisions.set(s.id, { decision: "REFRESH_IN_STOCK", reason: `verified in-stock feed for ${c.id}` });
        decisions.set(c.id, {
          decision: "RECONCILE",
          reason: `${(contained * 100).toFixed(1)}% of its in-stock offers are in verified in-stock feeds`,
        });
      }
    }
  }

  const refreshedEach = usable.filter(c => {
    const d = decisions.get(c.id)!.decision;
    return d === "REFRESH" || d === "REFRESH_IN_STOCK";
  });
  const reconcile = usable.filter(c => decisions.get(c.id)!.decision === "RECONCILE");
  const eachKeys = new Set<string>();
  for (const c of refreshedEach) for (const k of keySets.get(c.id)!) eachKeys.add(k);
  const allKeys = new Set<string>();
  for (const c of usable) for (const k of keySets.get(c.id)!) allKeys.add(k);
  const reconcileOnly = new Set<string>();
  for (const c of reconcile) for (const k of keySets.get(c.id)!) if (!eachKeys.has(k)) reconcileOnly.add(k);

  // Marginal keys of each refreshed collection: keys no other refreshed/reconciled collection holds.
  const active = [...refreshedEach, ...reconcile];
  const activeCount = new Map<string, number>();
  for (const c of active) for (const k of keySets.get(c.id)!) activeCount.set(k, (activeCount.get(k) ?? 0) + 1);

  // key -> first few active holders, to name what covers each deferred collection.
  const holders = new Map<string, string[]>();
  for (const c of active) for (const k of keySets.get(c.id)!) {
    const list = holders.get(k);
    if (!list) holders.set(k, [c.id]);
    else if (list.length < 5) list.push(c.id);
  }
  const entries = usable.map<CollectionPlanEntry>(c => {
    const { decision, reason } = decisions.get(c.id)!;
    const keys = keySets.get(c.id)!;
    const isActive = decision !== "DEFER_REDUNDANT";
    let marginal = 0;
    if (isActive) for (const k of keys) if (activeCount.get(k) === 1) marginal++;
    const coveredBy: string[] = [];
    if (!isActive) {
      const seen = new Set<string>();
      for (const k of keys) {
        for (const h of holders.get(k) ?? []) if (!seen.has(h)) { seen.add(h); coveredBy.push(h); }
        if (coveredBy.length >= 5) break;
      }
      coveredBy.sort(compareIds);
    }
    return {
      id: c.id,
      decision,
      reason,
      pages: c.pages,
      keys: keys.size,
      coveredBy: coveredBy.slice(0, 5),
      marginalKeys: marginal,
      lowYield: isActive && !isForced(c) && marginal < lowYieldKeys,
    };
  });

  return {
    algorithm,
    entries,
    pagesPerInterval: refreshedEach.reduce((n, c) => n + c.pages, 0),
    pagesAll: usable.reduce((n, c) => n + c.pages, 0),
    uniqueKeys: allKeys.size,
    keysRefreshedEachInterval: eachKeys.size,
    keysOnlyAtReconcile: reconcileOnly.size,
  };
}

/**
 * Verifies a plan is a cover: every key observed in a usable collection is in a collection the plan
 * still fetches (REFRESH, REFRESH_IN_STOCK or RECONCILE). Returns the uncovered keys (empty = sound).
 */
export function uncoveredKeys(collections: readonly CollectionEvidence[], plan: CollectionPlan): string[] {
  const fetched = new Set(plan.entries.filter(e => e.decision !== "DEFER_REDUNDANT").map(e => e.id));
  const covered = new Set<string>();
  for (const c of collections) if (fetched.has(c.id)) for (const k of c.offerKeys) covered.add(k);
  const missing = new Set<string>();
  for (const c of collections) if (!c.unavailable) for (const k of c.offerKeys) if (!covered.has(k)) missing.add(k);
  return [...missing];
}
