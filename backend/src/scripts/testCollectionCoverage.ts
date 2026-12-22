/**
 * Offline tests for P1 collection coverage planning and deadline ordering (no database, no network).
 * Run: npm run test:coverage
 */
import assert from "node:assert/strict";
import {
  SELECTION_ALGORITHMS,
  looksInStockOnly,
  measureCollectionOverlap,
  planCollectionCoverage,
  productOfOfferKey,
  selectCollections,
  uncoveredKeys,
  verifyInStockCollection,
  type CollectionEvidence,
} from "../ingestion/collectionCoverage.js";
import { completePassPages, deferralEnd } from "../services/collectionCoverageService.js";
import {
  deadlinePriority,
  fairnessDeficit,
  orderDueByDeadline,
  subfeedLeadMs,
  type RetailerDeadlinePressure,
} from "../services/refreshPriority.js";

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

const keys = (prefix: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `shopify:${prefix}${from + i}:${from + i}`);
const col = (id: string, offerKeys: string[], pages: number, extra: Partial<CollectionEvidence> = {}): CollectionEvidence => ({
  id, handle: `c-${id}`, title: `Collection ${id}`, pages, offerKeys, complete: true, ...extra,
});

// A small store: "all singles" (10 pages), a subset "pokemon" (4 pages), a subset "new arrivals"
// that overlaps both (1 page), and "sealed" with 30 keys only it has (1 page).
const ALL = keys("p", 1, 1000);
const POKEMON = keys("p", 1, 400);
const NEW = keys("p", 380, 420);
const SEALED = keys("s", 1, 30);
const store = (): CollectionEvidence[] => [
  col("1", ALL, 10),
  col("2", POKEMON, 4),
  col("3", NEW, 1),
  col("4", SEALED, 1),
];

test("overlap: exclusive and shared keys, redundancy ratio", () => {
  const r = measureCollectionOverlap(store());
  assert.equal(r.uniqueKeys, 1030);
  assert.equal(r.fetchedKeys, 1000 + 400 + 41 + 30);
  assert.equal(r.totalPages, 16);
  const byId = new Map(r.collections.map(c => [c.id, c]));
  assert.equal(byId.get("1")!.exclusiveKeys, 1000 - 420);
  assert.equal(byId.get("2")!.exclusiveKeys, 0);
  assert.equal(byId.get("4")!.exclusiveKeys, 30);
  assert.ok(Math.abs(r.redundancy - 1471 / 1030) < 1e-9);
});

test("every algorithm returns a cover of all observed keys", () => {
  for (const algorithm of SELECTION_ALGORITHMS) {
    const plan = planCollectionCoverage(store(), { algorithm });
    assert.deepEqual(uncoveredKeys(store(), plan), [], algorithm);
    assert.equal(plan.uniqueKeys, 1030);
  }
});

test("greedy keeps the full collection and the exclusive one; subsets are deferred", () => {
  const plan = planCollectionCoverage(store(), { algorithm: "GREEDY_PER_PAGE" });
  const d = Object.fromEntries(plan.entries.map(e => [e.id, e.decision]));
  assert.deepEqual(d, { 1: "REFRESH", 2: "DEFER_REDUNDANT", 3: "DEFER_REDUNDANT", 4: "REFRESH" });
  assert.equal(plan.pagesPerInterval, 11);
  assert.equal(plan.pagesAll, 16);
  const deferred = plan.entries.find(e => e.id === "2")!;
  assert.deepEqual(deferred.coveredBy, ["1"]);
});

test("greedy can beat largest-owner: two halves cost less than one large collection", () => {
  // A (20 pages) holds 1..1000; B (5 pages) holds 1..500 plus 1001..1100; C (5 pages) holds 501..1000.
  const cols = [
    col("A", keys("k", 1, 1000), 20),
    col("B", [...keys("k", 1, 500), ...keys("k", 1001, 1100)], 5),
    col("C", keys("k", 501, 1000), 5),
  ];
  const owner = planCollectionCoverage(cols, { algorithm: "LARGEST_OWNER" });
  const greedy = planCollectionCoverage(cols, { algorithm: "GREEDY_PER_PAGE" });
  assert.equal(owner.pagesPerInterval, 25);
  assert.equal(greedy.pagesPerInterval, 10);
  assert.deepEqual(uncoveredKeys(cols, greedy), []);
});

test("subset elimination never drops both of two identical collections", () => {
  const cols = [col("10", keys("x", 1, 50), 1), col("11", keys("x", 1, 50), 1)];
  const sel = selectCollections(cols, "SUBSET_ELIMINATION");
  assert.equal(sel.size, 1);
  assert.ok(sel.has("10"), "lowest id is kept");
});

test("incomplete evidence and required feeds are never deferred", () => {
  const cols = [
    col("1", ALL, 10),
    col("2", POKEMON, 4, { complete: false }),
    col("root", keys("p", 1, 250), 1, { required: true }),
  ];
  const plan = planCollectionCoverage(cols);
  const d = Object.fromEntries(plan.entries.map(e => [e.id, e.decision]));
  assert.equal(d["2"], "REFRESH");
  assert.equal(d["root"], "REFRESH");
});

test("unavailable (blocked) collections never count as covering another", () => {
  const cols = [col("1", ALL, 10, { unavailable: true }), col("2", POKEMON, 4)];
  const plan = planCollectionCoverage(cols);
  assert.equal(plan.entries.find(e => e.id === "2")!.decision, "REFRESH");
  assert.equal(plan.entries.some(e => e.id === "1"), false);
});

test("membership change: a new product in a previously redundant feed makes it necessary again", () => {
  const before = planCollectionCoverage(store());
  assert.equal(before.entries.find(e => e.id === "3")!.decision, "DEFER_REDUNDANT");
  // Revalidation fetched "new arrivals" and saw 5 products no other collection has.
  const after = store().map(c => (c.id === "3" ? { ...c, offerKeys: [...NEW, ...keys("n", 1, 5)] } : c));
  const plan = planCollectionCoverage(after);
  assert.equal(plan.entries.find(e => e.id === "3")!.decision, "REFRESH");
  assert.deepEqual(uncoveredKeys(after, plan), []);
});

test("membership change: products leaving the large collection are still covered", () => {
  // "all singles" lost 1..400 (moved out); "pokemon" is now their only source.
  const after = store().map(c => (c.id === "1" ? { ...c, offerKeys: keys("p", 401, 1000) } : c));
  const plan = planCollectionCoverage(after);
  assert.equal(plan.entries.find(e => e.id === "2")!.decision, "REFRESH");
  assert.deepEqual(uncoveredKeys(after, plan), []);
});

test("low-yield collections are identified, not dropped", () => {
  const cols = [col("1", ALL, 10), col("2", [...POKEMON, ...keys("z", 1, 3)], 4)];
  const plan = planCollectionCoverage(cols);
  const e = plan.entries.find(x => x.id === "2")!;
  assert.equal(e.decision, "REFRESH", "its 3 exclusive offers must still be refreshed");
  assert.equal(e.marginalKeys, 3);
  assert.equal(e.lowYield, true);
});

test("price and retailer count are not inputs: a $0.10 single-retailer card is covered like any other", () => {
  // The planner sees only offer keys; nothing about price, stock or other retailers can drop a key.
  const cheap = ["shopify:9:9"];
  const cols = [col("1", ALL, 10), col("cheap", cheap, 1)];
  for (const algorithm of SELECTION_ALGORITHMS) {
    const plan = planCollectionCoverage(cols, { algorithm });
    assert.equal(plan.entries.find(e => e.id === "cheap")!.decision, "REFRESH", algorithm);
  }
});

test("in-stock naming: handle or title, case-insensitive", () => {
  assert.ok(looksInStockOnly("pokemon-singles-instock", null));
  assert.ok(looksInStockOnly("x", "Yu-Gi-Oh Singles - In Stock"));
  assert.ok(looksInStockOnly("magic-sealed-instock", "Magic Sealed (Not Zero)"));
  assert.equal(looksInStockOnly("pokemon-singles", "Pokemon Singles"), false);
  assert.equal(looksInStockOnly("restocking-soon", "Restocking soon"), false);
  assert.equal(productOfOfferKey("shopify:123:456"), "shopify:123");
});

// Product-level stock: each product has 3 variants; only one variant of each listed product is in
// stock (as Shopify in-stock collections return all variants of an in-stock product).
const variants = (prefix: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => [0, 1, 2].map(v => `shopify:${prefix}${from + i}:${v}`)).flat();
const stockMap = new Map<string, boolean>();
for (const k of variants("q", 1, 200)) stockMap.set(k, k.endsWith(":0") && Number(k.split(":")[1]!.slice(1)) <= 120);
const stockOf = (k: string) => stockMap.get(k);

test("in-stock verification is product-level and needs name, complete pass and observed stock", () => {
  const inStock = col("s", variants("q", 1, 120), 2, { handle: "pokemon-singles-instock" });
  const v = verifyInStockCollection(inStock, stockOf);
  assert.equal(v.verified, true, v.reason);
  assert.equal(v.products, 120);
  // Variant-level share is only 1/3; product-level share is 1.
  assert.equal(v.productsWithStockShare, 1);
  const mislabeled = col("m", variants("q", 1, 200), 3, { handle: "mtg-singles-instock" });
  assert.equal(verifyInStockCollection(mislabeled, stockOf).verified, false, "40% of products have no stock");
  assert.equal(verifyInStockCollection({ ...inStock, complete: false }, stockOf).verified, false);
  assert.equal(verifyInStockCollection({ ...inStock, handle: "pokemon-singles", title: "Pokemon" }, stockOf).verified, false);
});

test("prefer in-stock: verified feed refreshes each interval, full collection reconciles", () => {
  const cols = [
    col("full", variants("q", 1, 200), 3, { handle: "pokemon-singles" }),
    col("s", variants("q", 1, 120), 2, { handle: "pokemon-singles-instock" }),
  ];
  const off = planCollectionCoverage(cols, { stockOf });
  assert.equal(off.entries.find(e => e.id === "s")!.decision, "DEFER_REDUNDANT", "without the preference it is a plain subset");
  const on = planCollectionCoverage(cols, { stockOf, preferInStock: true });
  const d = Object.fromEntries(on.entries.map(e => [e.id, e.decision]));
  assert.deepEqual(d, { full: "RECONCILE", s: "REFRESH_IN_STOCK" });
  assert.equal(on.pagesPerInterval, 2);
  // Out-of-stock products (121..200) are refreshed only by reconciliation: reported, not hidden.
  assert.equal(on.keysOnlyAtReconcile, 80 * 3);
  assert.deepEqual(uncoveredKeys(cols, on), [], "reconciling collections are still fetched");
});

test("prefer in-stock: no swap when the in-stock feed misses in-stock products of the full collection", () => {
  const cols = [
    col("full", variants("q", 1, 200), 3, { handle: "pokemon-singles" }),
    col("s", variants("q", 1, 60), 1, { handle: "pokemon-singles-instock" }),
  ];
  const plan = planCollectionCoverage(cols, { stockOf, preferInStock: true });
  assert.equal(plan.entries.find(e => e.id === "full")!.decision, "REFRESH");
});

test("complete-pass evidence: contiguous pages to the last page; leftovers ignored; gaps rejected", () => {
  const sf = { scanStatus: "EXHAUSTED" as const, lastError: null, nextCursor: null, nextPage: 3, pageSize: 250 };
  const pages = [
    { pageNo: 1, isLastPage: false, offerKeys: ["a", "b"] },
    { pageNo: 2, isLastPage: true, offerKeys: ["c"] },
    { pageNo: 3, isLastPage: false, offerKeys: ["stale-leftover"] },
  ];
  assert.deepEqual(completePassPages(sf, pages), { pages: 2, offerKeys: ["a", "b", "c"] });
  assert.equal(completePassPages(sf, [pages[1]!]), null, "page 1 missing");
  assert.equal(completePassPages({ ...sf, scanStatus: "IN_PROGRESS" as never }, pages), null, "pass still under way");
  // A pass that ended at the depth limit (250 per page -> page 100) without a last-page marker.
  const depth = Array.from({ length: 100 }, (_, i) => ({ pageNo: i + 1, isLastPage: false, offerKeys: [`k${i}`] }));
  const capped = completePassPages({ ...sf, lastError: "DEPTH_LIMIT_REACHED at page 101" }, depth);
  assert.equal(capped?.pages, 100);
});

test("deferral ends at revalidation or reconciliation, anchored on the last pass start", () => {
  const anchor = new Date("2026-12-20T00:00:00Z");
  const sf = { scanStartedAt: anchor, lastSyncedAt: null };
  assert.equal(deferralEnd("DEFER_REDUNDANT", sf, { revalidateHours: 72 })!.toISOString(), "2026-12-23T00:00:00.000Z");
  assert.equal(deferralEnd("RECONCILE", sf, { reconcileHours: 48 })!.toISOString(), "2026-12-22T00:00:00.000Z");
  assert.equal(deferralEnd("REFRESH", sf, {}), null);
  assert.equal(deferralEnd("DEFER_REDUNDANT", { scanStartedAt: null, lastSyncedAt: null }, {}), null);
});

test("planner is deterministic and fast on a large store (1,000 collections, 250k keys)", () => {
  const big: CollectionEvidence[] = [];
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let i = 0; i < 1000; i++) {
    const start = Math.floor(rnd() * 240_000);
    const len = 20 + Math.floor(rnd() * 2000);
    big.push(col(String(i + 1), keys("b", start, start + len), Math.ceil(len / 250)));
  }
  const t0 = Date.now();
  const a = planCollectionCoverage(big);
  const ms = Date.now() - t0;
  const b = planCollectionCoverage(big);
  assert.deepEqual(a.entries.map(e => e.decision), b.entries.map(e => e.decision));
  assert.deepEqual(uncoveredKeys(big, a), []);
  assert.ok(a.pagesPerInterval < a.pagesAll);
  assert.ok(ms < 20_000, `planning took ${ms} ms`);
  console.log(`  large store: ${a.pagesAll} -> ${a.pagesPerInterval} pages, ${ms} ms`);
});

// Deadline ordering.
const pressure = (id: string, stale: number, inStock = 0, expiring = 0, comparable = 0): RetailerDeadlinePressure =>
  ({ retailerId: id, staleListings: stale, staleInStock: inStock, expiringSoon: expiring, staleComparable: comparable });

test("deadline priority: stale and expiring inventory, in-stock and comparable weigh more; failures discount", () => {
  const healthy = { consecutiveFailures: 0, rateLimitStrikes: 0 };
  assert.equal(deadlinePriority(pressure("1", 100, 50, 30, 10), healthy), 190);
  assert.equal(deadlinePriority(pressure("1", 100, 50, 30, 10), { consecutiveFailures: 2, rateLimitStrikes: 0 }), 190 / 4);
  assert.equal(deadlinePriority(pressure("1", 100, 50, 30, 10), { consecutiveFailures: 9, rateLimitStrikes: 1 }), 190 / 32);
  assert.equal(deadlinePriority(undefined, healthy), 0);
});

test("deadline ordering: half the slots go to the retailer furthest behind its own size", () => {
  // Retailers 1..11 are large and mostly fresh; 12 is small and entirely stale.
  const due = Array.from({ length: 12 }, (_, i) => ({ retailerId: String(i + 1) }));
  const p = new Map(due.map(e => {
    const id = e.retailerId;
    return [id, id === "12"
      ? { ...pressure(id, 300), totalListings: 300 }
      : { ...pressure(id, 10_000 - Number(id)), totalListings: 200_000 }];
  }));
  const waited = (id: string) => new Date(Date.UTC(2026, 11, 20, Number(id)));
  const order = orderDueByDeadline(due, id => p.get(id), () => ({ consecutiveFailures: 0, rateLimitStrikes: 0 }), waited);
  assert.equal(order.length, 12);
  assert.equal(new Set(order.map(e => e.retailerId)).size, 12, "a permutation");
  assert.equal(order[0]!.retailerId, "1", "first slot: most inventory at risk");
  assert.equal(order[1]!.retailerId, "12", "second slot (fairness): the small retailer whose whole catalog is stale");
  assert.equal(order[2]!.retailerId, "2");
  // Deterministic.
  assert.deepEqual(orderDueByDeadline(due, id => p.get(id), () => ({ consecutiveFailures: 0, rateLimitStrikes: 0 }), waited), order);
  // With equal stale shares the fairness slot falls back to the longest wait.
  const eq = orderDueByDeadline(due, id => ({ ...pressure(id, 100, 0, 100 - Number(id)), totalListings: 1000 }),
    () => ({ consecutiveFailures: 0, rateLimitStrikes: 0 }), id => (id === "9" ? new Date(0) : waited(id)));
  assert.equal(eq[1]!.retailerId, "9");
});

test("deadline ordering: fairness slots rotate between cycles, so one selection per cycle alternates", () => {
  const due = [{ retailerId: "1" }, { retailerId: "2" }];
  const p = (id: string) => (id === "1" ? { ...pressure(id, 1000), totalListings: 100_000 } : { ...pressure(id, 10), totalListings: 10 });
  const healthy = () => ({ consecutiveFailures: 0, rateLimitStrikes: 0 });
  const firsts = [0, 1, 2, 3].map(rotation => orderDueByDeadline(due, p, healthy, () => null, { rotation })[0]!.retailerId);
  assert.deepEqual(firsts, ["1", "2", "1", "2"]);
});

test("deadline ordering: a failing retailer cannot monopolise the fairness slots", () => {
  const due = [{ retailerId: "1" }, { retailerId: "2" }, { retailerId: "3" }];
  const p = (id: string) => ({ ...pressure(id, id === "3" ? 1000 : 500), totalListings: 1000 });
  const health = (id: string) => ({ consecutiveFailures: id === "3" ? 4 : 0, rateLimitStrikes: 0 });
  const order = orderDueByDeadline(due, p, health, () => null);
  // Retailer 3 is fully stale but failing: its deficit (1/16) ranks below the healthy 50% ones.
  assert.equal(order[2]!.retailerId, "3");
});

test("fairness deficit: own stale share, discounted for failures and throttling", () => {
  const healthy = { consecutiveFailures: 0, rateLimitStrikes: 0 };
  assert.equal(fairnessDeficit({ ...pressure("1", 25), totalListings: 100 }, healthy), 0.25);
  assert.equal(fairnessDeficit({ ...pressure("1", 25), totalListings: 100 }, { consecutiveFailures: 1, rateLimitStrikes: 1 }), 0.25 / 4);
  assert.equal(fairnessDeficit(undefined, healthy), 0);
  assert.equal(fairnessDeficit(pressure("1", 5), healthy), 1, "unknown size counts as fully behind");
});

test("collection lead: deterministic, within bounds, and spreads collections apart", () => {
  const leads = Array.from({ length: 500 }, (_, i) => subfeedLeadMs(String(1000 + i), 30, 150) / 60_000);
  assert.ok(leads.every(m => m >= 30 && m <= 150));
  assert.equal(subfeedLeadMs("1234", 30, 150), subfeedLeadMs("1234", 30, 150));
  assert.ok(new Set(leads).size > 100, "leads differ between collections");
  assert.equal(subfeedLeadMs("1234", 0, 0), 0);
});

console.log(`Collection coverage and deadline ordering tests passed (${passed}).`);
