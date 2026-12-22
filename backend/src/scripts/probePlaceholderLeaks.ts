import "dotenv/config";
import path from "node:path";
import pg from "pg";

/**
 * Read-only rollout gate: asserts that no registered placeholder price (retailer_price_placeholders)
 * appears in any public card API response.
 *
 *   node --import tsx src/scripts/probePlaceholderLeaks.ts --base-url http://127.0.0.1:4000 [--max-products 50]
 *
 * It reads the registry and the affected product ids with a read-only transaction, then calls every
 * price-bearing public endpoint: search (several sorts and filters), stats, suggestions, card detail,
 * variants, offers and history, in both markets. Exits 1 if any response contains a registered value.
 */

const args = process.argv.slice(2);
const valueOf = (flag: string, fallback: string) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};

export async function loadProbeTargets(
  db: pg.Pool,
  maxProducts: number,
): Promise<{ values: string[]; productIds: string[] }> {
  const client = await db.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const values = (await client.query<{ v: string }>(
      `SELECT DISTINCT price_cents::text AS v FROM retailer_price_placeholders ORDER BY 1`,
    )).rows.map(r => r.v);
    const productIds = (await client.query<{ id: string }>(
      `SELECT DISTINCT v.product_id::text AS id
       FROM listings l
       JOIN retailer_price_placeholders p
         ON p.retailer_id = l.retailer_id AND p.currency = l.latest_currency AND p.price_cents = l.latest_price_cents
       JOIN tcg_item_variants v ON v.variant_id = l.variant_id
       ORDER BY 1 LIMIT $1`,
      [maxProducts],
    )).rows.map(r => r.id);
    await client.query("COMMIT");
    return { values, productIds };
  } finally {
    client.release();
  }
}

export function probePaths(productIds: readonly string[]): string[] {
  const paths = [
    "/api/cards?sort=price_desc&limit=100",
    "/api/cards?sort=price_desc&limit=100&market=ALL",
    "/api/cards?sort=price_desc&limit=100&inStockOnly=true",
    "/api/cards?sort=price_asc&minPriceCents=1000000&limit=100",
    "/api/cards?sort=price_asc&limit=100",
    "/api/cards/stats",
    "/api/cards?q=booster&sort=price_desc&limit=100",
    "/api/cards?q=sleeves&sort=price_desc&limit=100",
    "/api/cards/suggestions?q=booster",
  ];
  for (const id of productIds) {
    for (const suffix of ["", "/variants", "/offers", "/price-history"]) {
      paths.push(`/api/cards/${id}${suffix}`, `/api/cards/${id}${suffix}?market=ALL`);
    }
  }
  return paths;
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const baseUrl = valueOf("--base-url", "http://127.0.0.1:4000").replace(/\/$/, "");
  const maxProducts = Number(valueOf("--max-products", "50"));
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, application_name: "placeholder-leak-probe" });
  try {
    const { values, productIds } = await loadProbeTargets(pool, maxProducts);
    const leaks: string[] = [];
    const statuses: Record<string, number> = {};
    for (const p of probePaths(productIds)) {
      const res = await fetch(baseUrl + p, { signal: AbortSignal.timeout(60_000) });
      const body = await res.text();
      statuses[res.status] = (statuses[res.status] ?? 0) + 1;
      if (values.some(v => body.includes(v))) leaks.push(p);
    }
    console.log(JSON.stringify({ registeredValues: values.length, products: productIds.length, statuses, leaks }, null, 2));
    if (leaks.length > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
