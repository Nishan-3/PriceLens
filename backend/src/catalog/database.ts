import { readFileSync } from "node:fs";
import pg from "pg";
import { indexDatabaseUrl, publicCatalog, snapshotMode } from "./config.js";

export interface CatalogDb {
  query<T extends pg.QueryResultRow>(sql: string | { name: string; text: string }, params?: unknown[]): Promise<pg.QueryResult<T>>;
}

/** The month's allowance of database statements is being used too fast; answers from memory still work. */
export class CatalogBusyError extends Error {
  readonly retryAfterSeconds = 900;
}

/**
 * A free database plan stops completely when its monthly statement allowance is used up. This spreads the
 * allowance over the month: `perMonth / 730` statements an hour, plus a reserve of about half a day for bursts.
 */
export function createStatementBudget(perMonth: number, now: () => number = Date.now): () => void {
  const perMs = perMonth / (730 * 3_600_000);
  const reserve = Math.ceil(perMonth / 60);
  let left = reserve;
  let at = now();
  return () => {
    const t = now();
    left = Math.min(reserve, left + (t - at) * perMs);
    at = t;
    if (left < 1) throw new CatalogBusyError("Statement budget used up");
    left--;
  };
}

function monthlyStatements(): number {
  const n = Number(process.env.DATABASE_STATEMENTS_PER_MONTH?.trim() || 180_000);
  if (!Number.isInteger(n) || n < 1000) throw new Error("DATABASE_STATEMENTS_PER_MONTH must be a whole number of at least 1000");
  return n;
}

/** Refuses to serve anything but stores cleared for publication, whatever DATABASE_URL points at. */
async function assertPublishable(db: CatalogDb): Promise<void> {
  const policy = JSON.parse(readFileSync(new URL("../../config/compact-catalog-policy.json", import.meta.url), "utf8")) as { publicRetailers: string[] };
  const { rows } = await db.query<{ stores: string[] | null; photos: boolean }>(
    "SELECT (SELECT array_agg(slug) FROM store) AS stores, EXISTS (SELECT 1 FROM product WHERE photo IS NOT NULL) AS photos");
  const { stores, photos } = rows[0]!;
  if (!stores?.length || photos || stores.some(s => !policy.publicRetailers.includes(s))) {
    throw new Error("This database is not a catalog cleared for publication");
  }
}

function hosted(): { db: CatalogDb; pool: pg.Pool } {
  const spend = createStatementBudget(monthlyStatements());
  const pool = new pg.Pool({
    connectionString: indexDatabaseUrl(),
    max: Number(process.env.DATABASE_POOL_MAX) || 5,
    // Reconnecting costs several round trips, so connections stay open until the server or the host ends.
    idleTimeoutMillis: 0,
    keepAlive: true,
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
    // The host has no read-only logins and may refuse start-up options, so each session makes itself
    // read-only before its first use. One message, so it counts as one statement.
    verify: (client, done) => {
      try {
        spend();
      } catch (error) {
        return done(error as Error);
      }
      client.query("SET default_transaction_read_only = on; SET statement_timeout = '10s'").then(() => done(), done);
    },
  });
  const raw: CatalogDb = {
    async query(sql, params) {
      spend();
      return pool.query(sql, params);
    },
  };
  let checked: Promise<void> | null = null;
  return {
    pool,
    db: {
      async query(sql, params) {
        checked ??= assertPublishable(raw);
        await checked.catch(error => {
          checked = null;
          throw error;
        });
        return raw.query(sql, params);
      },
    },
  };
}

function local(): { db: CatalogDb; pool: pg.Pool } {
  const pool = new pg.Pool({
    connectionString: indexDatabaseUrl(),
    max: 8,
    statement_timeout: 10_000,
    connectionTimeoutMillis: 5_000,
    options: `${snapshotMode() ? "" : "-c search_path=catalog,public "}-c default_transaction_read_only=on -c work_mem=32MB`,
  });
  return { pool, db: { query: (sql, params) => pool.query(sql, params) } };
}

let current: { db: CatalogDb; pool: pg.Pool } | null = null;
export function db(): CatalogDb {
  if (!current) {
    current = publicCatalog() ? hosted() : local();
    current.pool.on("error", () => console.error("Unexpected catalog client error"));
  }
  return current.db;
}

export async function shutdownCatalogPool(): Promise<void> {
  await current?.pool.end();
  current = null;
}

let ready: { at: number; ok: Promise<boolean> } | null = null;
/** Public health checks are answered from memory for 10 minutes, so probes cannot spend the allowance. */
export function catalogReady(): Promise<boolean> {
  if (!ready || Date.now() - ready.at > 10 * 60_000) {
    const ok = db().query("SELECT 1").then(() => true, () => false);
    ready = { at: Date.now(), ok };
    void ok.then(value => { if (!value) ready = null; });
  }
  return ready.ok;
}
