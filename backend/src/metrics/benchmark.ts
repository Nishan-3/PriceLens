import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import type { Pool } from "pg";
import type { HttpClientMetrics } from "../ingestion/tcgHttpClient.js";

// Only attached to the opt-in mock benchmark pool. SQL, arguments and bodies are never saved.
export function instrument(pool: Pool) {
  let queries: number[] = [];
  let transactions: number[] = [];
  let bulk: number[] = [];
  let deadlocks = 0;
  let maxBusy = 0;
  const runs: object[] = [];
  pool.on("connect", client => {
    let began: number | undefined;
    client.query = new Proxy(client.query, {
      apply(target, receiver, args) {
        const start = performance.now();
        const sql = typeof args[0] === "string" ? args[0] : "";
        maxBusy = Math.max(maxBusy, pool.totalCount - pool.idleCount);
        if (/^BEGIN/i.test(sql)) began = start;
        function done(error?: unknown) {
          const end = performance.now();
          queries.push(end-start);
          if (/INSERT INTO listings/i.test(sql)) bulk.push(end-start);
          if ((error as {code?: string} | null)?.code === "40P01") deadlocks++;
          if (began !== undefined && /^COMMIT/i.test(sql)) {
            transactions.push(end-began);
            began = undefined;
          }
        }
        const callback = args.at(-1);
        if (typeof callback === "function") {
          args[args.length-1] = function(this: unknown, ...values: unknown[]) {
            done(values[0]);
            return callback.apply(this, values);
          };
          return Reflect.apply(target,receiver,args);
        }
        const result = Reflect.apply(target,receiver,args);
        return result.then((value: unknown) => { done(); return value; },
          (error: unknown) => { done(error); throw error; });
      },
    });
  });
  return {
    start() {
      queries = []; transactions = []; bulk = []; deadlocks = 0; maxBusy = 0;
    },
    async finish(label: string, http: HttpClientMetrics, elapsedMs: number,
      products: number, keys: string[], refreshed: number, estimated: number) {
      const samples = { query: queries.slice(), transaction: transactions.slice(), listingWrite: bulk.slice() };
      const stats = { deadlocks, maxBusy, calls: queries.length };
      // Count committed rows independently of the benchmark's internal statement estimates.
      const prefix = label.startsWith("LEGACY") ? "old-%" : "opt-%";
      const { rows } = await pool.query(`SELECT count(*)::int listings,
        (SELECT count(*)::int FROM price_history h JOIN retailers r ON h.retailer_id=r.id
          WHERE r.slug LIKE $1) history FROM listings l JOIN retailers r ON r.id=l.retailer_id
          WHERE r.slug LIKE $1`, [prefix]);
      runs.push({ label, http, elapsedMs, products, extracted: keys.length, unique: new Set(keys).size,
        refreshed, estimated, ...rows[0], ...stats, samples });
    },
    save() {
      mkdirSync(".metrics/benchmarks", { recursive: true });
      const date = new Date().toISOString();
      const commit = execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
      const dirty = !!execFileSync("git",["status","--porcelain"],{encoding:"utf8"}).trim();
      const file = ".metrics/benchmarks/" + date.replaceAll(":","-") + ".json";
      writeFileSync(file, JSON.stringify({date, commit, dirty, runs, peakKiB: process.resourceUsage().maxRSS,
        node: process.version, platform: process.platform }), {flag:"wx",mode:0o600});
      console.log("Saved offline telemetry", file);
    },
  };
}
