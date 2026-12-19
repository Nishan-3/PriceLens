import "dotenv/config";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
// The benchmark is one client by design; measure the query path, not the per-client limiter.
process.env.API_RATE_LIMIT_PER_MINUTE ??= "0";
const { app } = await import("../app.js");
import { pool, shutdownPool } from "../config/database.js";

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx]!.toFixed(3));
}

function summarize(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    n: sorted.length,
    minMs: Number((sorted[0] ?? 0).toFixed(3)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(3)),
    meanMs: Number((sum / Math.max(1, sorted.length)).toFixed(3)),
  };
}

let activeQueryCounter = 0;
const originalPoolQuery = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
(pool as unknown as { query: (...args: unknown[]) => Promise<unknown> }).query = (...args: unknown[]) => {
  activeQueryCounter++;
  return originalPoolQuery(...args);
};

/**
 * Bounded concurrent mixed workload: `total` requests over `concurrency` workers. Reports latency
 * percentiles, non-2xx responses and achieved throughput. Opt-in via --concurrency N [--requests M].
 */
async function measureConcurrentMix(baseUrl: string, paths: string[], concurrency: number, total: number) {
  const timings: number[] = [];
  const statusCounts: Record<string, number> = {};
  let next = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < total) {
      const path = paths[next++ % paths.length]!;
      const start = performance.now();
      try {
        const res = await fetch(`${baseUrl}${path}`);
        await res.arrayBuffer();
        statusCounts[res.status] = (statusCounts[res.status] ?? 0) + 1;
      } catch {
        statusCounts["network_error"] = (statusCounts["network_error"] ?? 0) + 1;
      }
      timings.push(performance.now() - start);
    }
  }));
  const elapsedS = (performance.now() - t0) / 1000;
  const errors = Object.entries(statusCounts).filter(([code]) => !code.startsWith("2")).reduce((a, [, n]) => a + n, 0);
  return { concurrency, total, ...summarize(timings), statusCounts, errorRate: Number((errors / total).toFixed(4)),
    requestsPerSecond: Number((total / elapsedS).toFixed(2)) };
}

async function measureEndpoint(
  baseUrl: string,
  label: string,
  urlPath: string,
  iterations = 25,
  warmups = 3,
) {
  for (let i = 0; i < warmups; i++) {
    const res = await fetch(`${baseUrl}${urlPath}`);
    if (!res.ok) throw new Error(`Warmup failed for ${urlPath}: HTTP ${res.status}`);
    await res.arrayBuffer();
  }

  const timings: number[] = [];
  const queryCounts: number[] = [];

  for (let i = 0; i < iterations; i++) {
    activeQueryCounter = 0;
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}${urlPath}`);
    if (!res.ok) throw new Error(`Benchmark failed for ${urlPath}: HTTP ${res.status}`);
    await res.json();
    const dt = performance.now() - t0;
    timings.push(dt);
    queryCounts.push(activeQueryCounter);
  }

  const maxQueries = Math.max(...queryCounts);
  const minQueries = Math.min(...queryCounts);
  return {
    label,
    path: urlPath,
    dbQueriesPerRequest: minQueries === maxQueries ? minQueries : `${minQueries}-${maxQueries}`,
    ...summarize(timings),
  };
}

async function runExplain(label: string, sql: string, params: unknown[] = []) {
  // EXPLAIN ANALYZE of these hand-written approximations is diagnostic only: a
  // statement timeout here is recorded rather than aborting the HTTP measurements.
  let rows: { "QUERY PLAN": string }[];
  try {
    ({ rows } = await pool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`,
      params,
    ));
  } catch (error) {
    return { label, planningLine: "", executionLine: "", planPreview: [], error: (error as Error).message };
  }
  const lines = rows.map(r => r["QUERY PLAN"]);
  const executionLine = lines.find(l => l.startsWith("Execution Time:")) ?? "";
  const planningLine = lines.find(l => l.startsWith("Planning Time:")) ?? "";
  return {
    label,
    planningLine,
    executionLine,
    planPreview: lines.slice(0, 12),
  };
}

const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address() as AddressInfo;
const baseUrl = `http://127.0.0.1:${address.port}`;

try {
  // Discover sample card IDs (read-only).
  const sampleRes = await pool.query<{
    popular_card_id: string;
    history_card_id: string;
    sealed_card_id: string;
  }>(`
    SELECT
      (
        SELECT tv.product_id::text
        FROM listings l
        JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
        WHERE l.listing_domain = 'TCG' AND l.is_active AND l.match_status = 'MATCH' AND l.latest_in_stock
        GROUP BY tv.product_id
        ORDER BY count(*) DESC, tv.product_id ASC
        LIMIT 1
      ) AS popular_card_id,
      (
        SELECT tv.product_id::text
        FROM price_history ph
        JOIN listings l ON l.id = ph.listing_id AND l.retailer_id = ph.retailer_id
        JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
        GROUP BY tv.product_id
        ORDER BY count(*) DESC, tv.product_id ASC
        LIMIT 1
      ) AS history_card_id,
      (
        SELECT product_id::text
        FROM tcg_items
        WHERE product_category = 'SEALED'
        ORDER BY product_id ASC
        LIMIT 1
      ) AS sealed_card_id
  `);

  const sample = sampleRes.rows[0]!;
  const popularId = sample.popular_card_id;
  const historyId = sample.history_card_id ?? popularId;

  const endpointResults = [
    await measureEndpoint(baseUrl, "Search (name + game)", "/api/cards?q=charizard&game=POKEMON&limit=20&page=1"),
    await measureEndpoint(baseUrl, "Search (filtered + price_asc)", "/api/cards?domain=TCG&category=SINGLE&inStockOnly=true&currency=USD&sort=price_asc&limit=20&page=1"),
    await measureEndpoint(baseUrl, "Search (page 1 default)", "/api/cards?limit=20&page=1"),
    await measureEndpoint(baseUrl, "Search (deep page 100)", "/api/cards?limit=20&page=100"),
    await measureEndpoint(baseUrl, "Search (deep page 1000)", "/api/cards?limit=20&page=1000"),
    await measureEndpoint(baseUrl, "Card detail", `/api/cards/${popularId}`),
    await measureEndpoint(baseUrl, "Card variants", `/api/cards/${popularId}/variants`),
    await measureEndpoint(baseUrl, "Card offers comparison", `/api/cards/${popularId}/offers`),
    await measureEndpoint(baseUrl, "Card price history", `/api/cards/${historyId}/price-history?limit=50&page=1`),
  ];

  const explainResults = [
    await runExplain(
      "Search q=charizard&game=POKEMON",
      `WITH filtered AS NOT MATERIALIZED (
         SELECT ti.product_id, ti.name, ti.normalized_name
         FROM tcg_items ti
         WHERE ti.game = $1 AND strpos(ti.normalized_name, $2) > 0
       )
       SELECT ti.product_id, ti.name
       FROM filtered ti
       ORDER BY ti.name ASC, ti.product_id ASC
       LIMIT 20 OFFSET 0`,
      ["POKEMON", "charizard"],
    ),
    await runExplain(
      "Search inStockOnly + USD + price_asc",
      `WITH filtered AS NOT MATERIALIZED (
         SELECT ti.product_id AS raw_product_id, ti.name
         FROM tcg_items ti
         WHERE ti.collectible_domain = 'TCG'
           AND ti.product_category = 'SINGLE'
           AND EXISTS (
             SELECT 1 FROM tcg_item_variants tv
             JOIN listings l ON l.variant_id = tv.variant_id
             JOIN retailers r ON r.id = l.retailer_id
             WHERE tv.product_id = ti.product_id
               AND l.listing_domain = 'TCG' AND l.is_active = TRUE AND r.is_active = TRUE
               AND l.match_status = 'MATCH' AND l.latest_in_stock = TRUE AND l.latest_currency = 'USD'
           )
       ),
       sort_metrics AS (
         SELECT
           tv.product_id AS raw_product_id,
           min(l.latest_price_cents)::bigint AS sort_price_cents
         FROM filtered f
         JOIN tcg_item_variants tv ON tv.product_id = f.raw_product_id
         JOIN listings l
           ON l.variant_id = tv.variant_id
          AND l.listing_domain = 'TCG'
          AND l.is_active = TRUE
          AND l.match_status = 'MATCH'
          AND l.latest_in_stock = TRUE
          AND l.latest_price_cents > 0
          AND COALESCE(l.available_quantity, 1) > 0
          AND l.latest_currency = 'USD'
         JOIN retailers r ON r.id = l.retailer_id AND r.is_active = TRUE
         GROUP BY tv.product_id
       )
       SELECT ti.raw_product_id, sm.sort_price_cents
       FROM filtered ti
       LEFT JOIN sort_metrics sm ON sm.raw_product_id = ti.raw_product_id
       ORDER BY sm.sort_price_cents ASC NULLS LAST, ti.name ASC, ti.raw_product_id ASC
       LIMIT 20 OFFSET 0`,
    ),
    await runExplain(
      "Card offers candidate lookup",
      `SELECT l.id, tv.variant_id, r.name, l.latest_price_cents
       FROM tcg_item_variants tv
       JOIN tcg_items ti ON ti.product_id = tv.product_id
       JOIN product_variants pv ON pv.id = tv.variant_id
       JOIN listings l ON l.variant_id = tv.variant_id
       JOIN retailers r ON r.id = l.retailer_id
       WHERE tv.product_id = $1::bigint
         AND l.listing_domain = 'TCG' AND l.is_active = TRUE AND r.is_active = TRUE
       ORDER BY l.latest_price_cents ASC NULLS LAST, r.name ASC, l.id ASC`,
      [popularId],
    ),
    await runExplain(
      "Card price history series",
      `SELECT ph.id, ph.price_cents, ph.observed_at
       FROM price_history ph
       JOIN listings l ON l.id = ph.listing_id AND l.retailer_id = ph.retailer_id
       JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
       JOIN retailers r ON r.id = ph.retailer_id
       WHERE tv.product_id = $1::bigint AND l.listing_domain = 'TCG'
       ORDER BY ph.observed_at DESC, ph.id DESC
       LIMIT 50 OFFSET 0`,
      [historyId],
    ),
  ];

  const concurrencyArg = process.argv.indexOf("--concurrency");
  const requestsArg = process.argv.indexOf("--requests");
  const concurrency = concurrencyArg === -1 ? 0 : Math.min(32, Math.max(1, Number(process.argv[concurrencyArg + 1]) || 1));
  const totalRequests = requestsArg === -1 ? 200 : Math.min(2000, Math.max(1, Number(process.argv[requestsArg + 1]) || 200));
  const concurrentMix = concurrency > 0
    ? await measureConcurrentMix(baseUrl, [
        "/api/cards?q=charizard&game=POKEMON&limit=20&page=1",
        "/api/cards/suggestions?q=char&limit=8",
        `/api/cards/${popularId}`,
        `/api/cards/${popularId}/offers`,
        `/api/cards/${historyId}/price-history?limit=50&page=1`,
        "/api/cards?domain=TCG&category=SINGLE&inStockOnly=true&currency=USD&sort=price_asc&limit=20&page=1",
      ], concurrency, totalRequests)
    : null;

  // Reporting-only full-table statistics: a statement timeout is recorded, not fatal.
  const dataQualityRes = await pool.query(`
    SELECT
      pg_database_size(current_database())::bigint AS database_bytes,
      (SELECT count(*)::int FROM tcg_items) AS canonical_items,
      (SELECT count(*)::int FROM tcg_item_variants) AS canonical_variants,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG') AS tcg_listings,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND match_status = 'MATCH') AS matched_listings,
      (SELECT round(100.0 * count(*) FILTER (WHERE match_status = 'MATCH') / NULLIF(count(*), 0), 2)::float8 FROM listings WHERE listing_domain = 'TCG') AS match_coverage_pct,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND is_active AND latest_in_stock) AS available_listings,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND is_active AND latest_in_stock AND last_checked_at BETWEEN now() - interval '24 hours' AND now()) AS fresh_available_24h,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND is_active AND latest_in_stock AND (last_checked_at IS NULL OR last_checked_at < now() - interval '24 hours')) AS stale_available_24h,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND latest_shipping_cents IS NULL) AS unknown_shipping_listings,
      (SELECT count(*)::int FROM (
         SELECT tv.product_id
         FROM listings l
         JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
         JOIN retailers r ON r.id = l.retailer_id
         WHERE l.listing_domain = 'TCG' AND l.is_active AND r.is_active AND l.match_status = 'MATCH'
           AND l.latest_in_stock = TRUE AND l.latest_price_cents > 0 AND l.latest_currency <> 'UNKNOWN'
         GROUP BY tv.product_id
         HAVING count(DISTINCT l.retailer_id) >= 2
       ) c) AS multi_retailer_comparable_items
  `).catch((error: Error) => ({ rows: [{ error: error.message }] }));

  console.log(
    JSON.stringify(
      {
        sampledAt: new Date().toISOString(),
        sampleIds: { popularId, historyId },
        endpoints: endpointResults,
        ...(concurrentMix ? { concurrentMix } : {}),
        explain: explainResults,
        dataQuality: dataQualityRes.rows[0],
      },
      null,
      2,
    ),
  );
} finally {
  await new Promise<void>((resolve, reject) => {
    server.close(err => (err ? reject(err) : resolve()));
  });
  await shutdownPool();
}
