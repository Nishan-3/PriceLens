/**
 * Read-only cost measurement of the scheduler, monitoring and coverage queries (P1 item 5).
 *
 * Runs the real service functions through an executor that (1) holds one dedicated connection made
 * read-only (default_transaction_read_only=on, verified before anything else), (2) refuses any
 * statement that is not SELECT/WITH, and (3) for each statement records wall time and the
 * EXPLAIN (ANALYZE, BUFFERS) totals. No writes and no network requests to retailers.
 *
 * Usage: DATABASE_URL=... node --import tsx src/scripts/measureSchedulerQueries.ts <out.json> [retailer-slug...]
 * Migration-018 columns are measured only when the database has them (--with-018 skips the check).
 */
import { writeFileSync } from "node:fs";
import pg from "pg";
import type { QueryExecutor } from "../repositories/productRepository.js";
import {
  collectSchedulerMonitoringSnapshot,
  loadRetailerDeadlinePressure,
  loadRetailerDemandSummary,
  loadRetailerRefreshCandidates,
} from "../services/priceRefreshScheduler.js";
import { loadCatalogSubfeeds } from "../services/tcgPersistenceService.js";
import { loadCollectionEvidence } from "../services/collectionCoverageService.js";

const [out, ...slugs] = process.argv.slice(2);
if (!out) throw new Error("usage: measureSchedulerQueries <out.json> [retailer-slug...]");

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query("SET default_transaction_read_only = on; SET statement_timeout = '120s'; SET application_name = 'p1-query-cost'");
const ro = (await client.query<{ v: string }>("SELECT current_setting('default_transaction_read_only') AS v")).rows[0]?.v;
if (ro !== "on") throw new Error(`refusing to run: session is not read-only (${ro})`);
const has018 = (await client.query(`SELECT 1 FROM information_schema.columns
  WHERE table_name = 'catalog_subfeed_checkpoints' AND column_name = 'coverage_deferred_until'`)).rowCount === 1;

interface Measured { label: string; wallMs: number[]; planMs: number; execMs: number; sharedHit: number; sharedRead: number; rows: number; topNodes: string[] }
const results: Measured[] = [];
let current = "";
let repeats = 2;

function nodesOf(plan: any, depth = 0, acc: string[] = []): string[] {
  if (depth < 6) {
    const rel = plan["Relation Name"] ? ` on ${plan["Relation Name"]}` : "";
    const idx = plan["Index Name"] ? ` using ${plan["Index Name"]}` : "";
    acc.push(`${"  ".repeat(depth)}${plan["Node Type"]}${rel}${idx} rows=${plan["Actual Rows"]} loops=${plan["Actual Loops"]} t=${plan["Actual Total Time"]}`);
    for (const c of plan.Plans ?? []) nodesOf(c, depth + 1, acc);
  }
  return acc;
}

const executor: QueryExecutor = {
  async query(text: string, params?: unknown[]) {
    if (!/^\s*(SELECT|WITH)\b/i.test(text)) throw new Error(`refusing non-read statement: ${text.slice(0, 60)}`);
    const wallMs: number[] = [];
    let result: any;
    for (let i = 0; i < repeats; i++) {
      const t0 = performance.now();
      result = await client.query(text, params as any[]);
      wallMs.push(+(performance.now() - t0).toFixed(1));
    }
    const explain = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, params as any[]);
    const plan = (explain.rows[0] as any)["QUERY PLAN"][0];
    results.push({
      label: current,
      wallMs,
      planMs: plan["Planning Time"],
      execMs: plan["Execution Time"],
      sharedHit: plan.Plan["Shared Hit Blocks"] ?? 0,
      sharedRead: plan.Plan["Shared Read Blocks"] ?? 0,
      rows: result.rowCount ?? 0,
      topNodes: nodesOf(plan.Plan),
    });
    return result;
  },
} as QueryExecutor;

async function measure(label: string, fn: () => Promise<unknown>) {
  current = label;
  const before = results.length;
  try { await fn(); } catch (e) { results.push({ label: `${label} (FAILED: ${(e as Error).message.slice(0, 120)})`, wallMs: [], planMs: 0, execMs: 0, sharedHit: 0, sharedRead: 0, rows: 0, topNodes: [] }); }
  for (const r of results.slice(before)) console.log(`${r.label}: wall ${r.wallMs.join("/")} ms, exec ${r.execMs?.toFixed?.(1)} ms, hit ${r.sharedHit} read ${r.sharedRead}, rows ${r.rows}`);
}

await measure("candidates P0 (us only)", () => loadRetailerRefreshCandidates(executor, { usOnly: true }));
await measure("candidates P1 lead (us only)", () => loadRetailerRefreshCandidates(executor, { usOnly: true, subfeedDue: { lead: { minMinutes: 30, maxMinutes: 150 } } }));
if (has018) await measure("candidates P1 coverage+lead (us only)", () => loadRetailerRefreshCandidates(executor, { usOnly: true, subfeedDue: { honourCoverage: true, lead: { minMinutes: 30, maxMinutes: 150 } } }));
let demand: Awaited<ReturnType<typeof loadRetailerDemandSummary>>["byRetailer"] | undefined;
await measure("demand summary (P1, cached between cycles)", async () => { demand = (await loadRetailerDemandSummary(executor as any, { ttlSeconds: 0 })).byRetailer; });
await measure("candidates P1 with cached demand (per cycle)", () => loadRetailerRefreshCandidates(executor, { usOnly: true, demand }));
await measure("deadline pressure summary", () => loadRetailerDeadlinePressure(executor, { ttlSeconds: 0 }));
await measure("monitoring snapshot", () => collectSchedulerMonitoringSnapshot(executor));
repeats = 1;
for (const slug of slugs) {
  const id = (await client.query<{ id: string }>("SELECT id::text FROM retailers WHERE slug = $1", [slug])).rows[0]?.id;
  if (!id) continue;
  let subfeeds: Awaited<ReturnType<typeof loadCatalogSubfeeds>> = [];
  await measure(`subfeeds ${slug}`, async () => { subfeeds = await loadCatalogSubfeeds(id, executor as any); });
  await measure(`evidence ${slug}`, () => loadCollectionEvidence(executor as any, id, subfeeds, { schedulable: () => true }));
  await measure(`evidence+stock ${slug}`, () => loadCollectionEvidence(executor as any, id, subfeeds, { schedulable: () => true, withStock: true }));
}
await client.end();
writeFileSync(out, JSON.stringify({ kind: "READ-ONLY EXPLAIN ANALYZE on the database named by DATABASE_URL", at: new Date().toISOString(), has018, results }, null, 2), { mode: 0o600 });
