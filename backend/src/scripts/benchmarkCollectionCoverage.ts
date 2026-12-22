/**
 * Offline benchmark of collection selection algorithms on a fixture extracted read-only from stored
 * checkpoint evidence (extractCoverageFixture.ts). No database, no network.
 *
 * For each retailer and algorithm: pages per interval, observed unique offers covered, redundancy,
 * deferred collections, low-yield collections, and planning time. Also in-stock feed verification.
 * Results describe previously observed offers only; they do not guarantee future completeness.
 *
 * Usage: node --import tsx src/scripts/benchmarkCollectionCoverage.ts <fixture.json> [out.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  SELECTION_ALGORITHMS,
  measureCollectionOverlap,
  planCollectionCoverage,
  uncoveredKeys,
  verifyInStockCollection,
  type CollectionEvidence,
} from "../ingestion/collectionCoverage.js";

export interface FixtureCollection {
  id: string; handle: string | null; title: string | null; status: string; reported: number | null;
  required: boolean; unavailable: boolean; complete: boolean; anchorAgeHours: number | null; pages: string[];
}
export interface FixtureRetailer {
  retailerId: string; slug: string; keyCount: number; attrs: string; ageHours: string; productOf: string;
  collections: FixtureCollection[];
}
export interface Fixture { snapshotAt: string; retailers: FixtureRetailer[]; totalMemberships: number }

export const fromB64Int32 = (s: string) => { const b = Buffer.from(s, "base64"); return new Int32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
export const fromB64Uint8 = (s: string) => { const b = Buffer.from(s, "base64"); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); };
export const fromB64Uint16 = (s: string) => { const b = Buffer.from(s, "base64"); return new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

/** CollectionEvidence for one retailer. Keys are "<product>:<key>" strings so product grouping works. */
export function evidenceOf(r: FixtureRetailer): { evidence: CollectionEvidence[]; stockOf: (k: string) => boolean | undefined } {
  const attrs = fromB64Uint8(r.attrs);
  const productOf = fromB64Int32(r.productOf);
  const name = (i: number) => `${productOf[i]}:${i}`;
  const evidence = r.collections.map<CollectionEvidence>(c => {
    const pages = c.pages.map(fromB64Int32);
    const keys = new Set<string>();
    for (const p of pages) for (const i of p) keys.add(name(i));
    return {
      id: c.id, handle: c.handle, title: c.title,
      pages: Math.max(1, pages.length),
      offerKeys: c.complete ? [...keys] : [],
      complete: c.complete, required: c.required, unavailable: c.unavailable,
    };
  });
  const stockOf = (k: string) => {
    const i = Number(k.slice(k.indexOf(":") + 1));
    const a = attrs[i];
    if (a === undefined || (a & 4) === 0) return undefined;
    return (a & 1) === 1;
  };
  return { evidence, stockOf };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const fixture = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Fixture;
  const out = process.argv[3];
  const rows: Record<string, unknown>[] = [];
  const totals: Record<string, { pages: number; covered: number; uncovered: number; deferred: number; lowYield: number; ms: number }> = {};
  const inStock: Record<string, unknown>[] = [];
  let allKeys = 0; let pagesAll = 0; let fetchedAll = 0; let collections = 0; let complete = 0; let incomplete = 0; let unavailable = 0;
  for (const r of fixture.retailers) {
    const { evidence, stockOf } = evidenceOf(r);
    const overlap = measureCollectionOverlap(evidence);
    allKeys += overlap.uniqueKeys; pagesAll += overlap.totalPages; fetchedAll += overlap.fetchedKeys;
    collections += evidence.length;
    complete += evidence.filter(e => e.complete && !e.unavailable).length;
    incomplete += evidence.filter(e => !e.complete && !e.unavailable).length;
    unavailable += evidence.filter(e => e.unavailable).length;
    const per: Record<string, unknown> = { slug: r.slug, collections: evidence.length, pages: overlap.totalPages, uniqueKeys: overlap.uniqueKeys, redundancy: +overlap.redundancy.toFixed(3) };
    for (const algorithm of [...SELECTION_ALGORITHMS, "GREEDY_PER_PAGE+IN_STOCK"] as const) {
      const t0 = performance.now();
      const plan = algorithm === "GREEDY_PER_PAGE+IN_STOCK"
        ? planCollectionCoverage(evidence, { algorithm: "GREEDY_PER_PAGE", preferInStock: true, stockOf })
        : planCollectionCoverage(evidence, { algorithm });
      const ms = performance.now() - t0;
      const missing = uncoveredKeys(evidence, plan).length;
      const t = (totals[algorithm] ??= { pages: 0, covered: 0, uncovered: 0, deferred: 0, lowYield: 0, ms: 0 });
      t.pages += plan.pagesPerInterval;
      t.covered += plan.keysRefreshedEachInterval;
      t.uncovered += missing;
      t.deferred += plan.entries.filter(e => e.decision === "DEFER_REDUNDANT").length;
      t.lowYield += plan.entries.filter(e => e.lowYield).length;
      t.ms += ms;
      per[algorithm] = { pages: plan.pagesPerInterval, keysEachInterval: plan.keysRefreshedEachInterval, reconcileOnly: plan.keysOnlyAtReconcile, uncovered: missing, ms: Math.round(ms) };
    }
    for (const c of evidence) {
      const v = verifyInStockCollection(c, stockOf);
      if (v.reason !== "name does not claim in-stock only") {
        inStock.push({ slug: r.slug, handle: c.handle, verified: v.verified, reason: v.reason, products: v.products, share: +v.productsWithStockShare.toFixed(3) });
      }
    }
    rows.push(per);
    process.stderr.write(`${r.slug} done\n`);
  }
  const result = {
    snapshotAt: fixture.snapshotAt,
    population: { retailers: fixture.retailers.length, collections, completeEvidence: complete, incompleteEvidence: incomplete, unavailable, pagesAll, uniqueKeys: allKeys, fetchedKeys: fetchedAll, redundancy: +(fetchedAll / Math.max(1, allKeys)).toFixed(3) },
    totals, retailers: rows, inStock,
  };
  if (out) writeFileSync(out, JSON.stringify(result, null, 1));
  console.log(JSON.stringify({ population: result.population, totals }, null, 1));
}
