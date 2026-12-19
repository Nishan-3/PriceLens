import "dotenv/config";
import { randomUUID } from "node:crypto";
import path from "node:path";
import pg from "pg";

/**
 * Quarantines listings that were already active at a confirmed retailer placeholder price
 * (retailer_price_placeholders, migration 016) before ingestion started rejecting them.
 *
 *   --dry-run (default)        report what would change; writes nothing
 *   --apply --expect N         deactivate exactly N listings in one transaction, ledgered
 *   --rollback RUN_ID          restore every listing of a run that has not changed since
 *
 * Only listings.is_active changes. price_history and every other listing value stay as observed;
 * rollups follow through the existing listing triggers. Requires separate approval on production.
 */

export interface PlaceholderCandidate {
  retailerSlug: string;
  currency: string;
  priceCents: number;
  listings: number;
}

const CANDIDATES_SQL = `
  SELECT l.id, l.retailer_id, l.latest_price_cents, l.latest_currency
  FROM listings l
  JOIN retailer_price_placeholders p
    ON p.retailer_id = l.retailer_id AND p.currency = l.latest_currency AND p.price_cents = l.latest_price_cents
  WHERE l.is_active`;

export async function planPlaceholderRemediation(db: pg.Pool | pg.PoolClient): Promise<PlaceholderCandidate[]> {
  const { rows } = await db.query<{ slug: string; currency: string; price_cents: string; n: number }>(
    `SELECT r.slug, c.latest_currency AS currency, c.latest_price_cents::text AS price_cents, count(*)::int AS n
     FROM (${CANDIDATES_SQL}) c JOIN retailers r ON r.id = c.retailer_id
     GROUP BY r.slug, c.latest_currency, c.latest_price_cents
     ORDER BY r.slug, c.latest_price_cents DESC`,
  );
  return rows.map(r => ({ retailerSlug: r.slug, currency: r.currency, priceCents: Number(r.price_cents), listings: r.n }));
}

export async function applyPlaceholderRemediation(
  pool: pg.Pool,
  expectedCount: number,
): Promise<{ runId: string; deactivated: number }> {
  const runId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    const ledger = await client.query(
      `INSERT INTO price_placeholder_remediations
         (run_id, listing_id, retailer_id, price_cents, currency, previous_is_active)
       SELECT $1::uuid, c.id, c.retailer_id, c.latest_price_cents, c.latest_currency, TRUE
       FROM (${CANDIDATES_SQL} FOR UPDATE OF l) c`,
      [runId],
    );
    if (ledger.rowCount !== expectedCount) {
      throw new Error(`Expected ${expectedCount} listings but found ${ledger.rowCount}; nothing was changed`);
    }
    const updated = await client.query(
      `UPDATE listings l SET is_active = FALSE, updated_at = clock_timestamp()
       FROM price_placeholder_remediations x
       WHERE x.run_id = $1::uuid AND x.listing_id = l.id AND l.is_active`,
      [runId],
    );
    if (updated.rowCount !== expectedCount) throw new Error("Concurrent change detected; nothing was changed");
    await client.query("COMMIT");
    return { runId, deactivated: updated.rowCount };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function rollbackPlaceholderRemediation(
  pool: pg.Pool,
  runId: string,
): Promise<{ restored: number; leftUnchanged: number }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    // Restoring the prior state re-activates placeholder-priced rows, which the migration 016 guard
    // trigger otherwise refuses. The bypass is transaction-local and used only here.
    await client.query("SET LOCAL pricelens.allow_placeholder_activation = 'on'");
    const pending = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM price_placeholder_remediations WHERE run_id = $1::uuid AND rolled_back_at IS NULL`,
      [runId],
    );
    // A listing re-observed since the run (new price or already re-activated) keeps its current state.
    const restored = await client.query(
      `UPDATE listings l SET is_active = x.previous_is_active, updated_at = clock_timestamp()
       FROM price_placeholder_remediations x
       WHERE x.run_id = $1::uuid AND x.rolled_back_at IS NULL AND x.listing_id = l.id
         AND l.is_active = FALSE AND l.latest_price_cents = x.price_cents AND l.latest_currency = x.currency`,
      [runId],
    );
    await client.query(
      `UPDATE price_placeholder_remediations SET rolled_back_at = clock_timestamp()
       WHERE run_id = $1::uuid AND rolled_back_at IS NULL`,
      [runId],
    );
    await client.query("COMMIT");
    const total = pending.rows[0]?.n ?? 0;
    return { restored: restored.rowCount ?? 0, leftUnchanged: total - (restored.rowCount ?? 0) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const valueOf = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, application_name: "placeholder-remediation" });
  try {
    const rollbackRun = valueOf("--rollback");
    if (rollbackRun) {
      console.log(JSON.stringify({ mode: "rollback", runId: rollbackRun, ...(await rollbackPlaceholderRemediation(pool, rollbackRun)) }));
      return;
    }
    const plan = await planPlaceholderRemediation(pool);
    const total = plan.reduce((sum, p) => sum + p.listings, 0);
    if (!args.includes("--apply")) {
      console.log(JSON.stringify({ mode: "dry-run", total, plan }, null, 2));
      return;
    }
    const expected = Number(valueOf("--expect"));
    if (!Number.isInteger(expected) || expected < 0) throw new Error("--apply requires --expect N (from the dry run)");
    console.log(JSON.stringify({ mode: "apply", ...(await applyPlaceholderRemediation(pool, expected)) }));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
