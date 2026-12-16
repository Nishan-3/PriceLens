import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { QueryExecutor } from "../repositories/productRepository.js";

// Set startup options before loading the shared pool or any repository.
export const schema = "pricelens_test_" + randomUUID().replaceAll("-", "");
const databaseUrl = new URL(process.env.DATABASE_URL!);
databaseUrl.searchParams.set("options", "-c search_path=" + schema);
process.env.DATABASE_URL = databaseUrl.href;
const { pool, shutdownPool } = await import("../config/database.js");
export { pool };

export async function checkIsolation(client: QueryExecutor): Promise<void> {
  const { rows } = await client.query(
    `SELECT current_setting('search_path') AS path,
            to_regclass('products') = to_regclass($1) AS isolated`,
    [schema + ".products"],
  );
  assert.equal(rows[0]?.path, schema);
  assert.equal(rows[0]?.isolated, true);
}

export async function inRollbackTransaction(work: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  let destroy = true;
  try {
    await client.query("BEGIN");
    try {
      await work(client);
    } finally {
      await client.query("ROLLBACK");
      destroy = false;
    }
  } finally {
    client.release(destroy);
  }
}

export async function withClients<T>(
  count: number,
  work: (client: PoolClient, index: number) => Promise<T>,
  acquire: () => Promise<PoolClient> = () => pool.connect(),
): Promise<T[]> {
  const clients: PoolClient[] = [];
  try {
    const acquisitions = await Promise.allSettled(
      Array.from({ length: count }, async () => acquire()),
    );
    for (const result of acquisitions) {
      if (result.status === "fulfilled") clients.push(result.value);
    }
    const failure = acquisitions.find(result => result.status === "rejected");
    if (failure) throw failure.reason;

    const results = await Promise.allSettled(clients.map(async (client, index) => {
      await checkIsolation(client);
      return work(client, index);
    }));
    return results.map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
  } finally {
    for (const client of clients) client.release();
  }
}

async function runIsolated(runTests: () => Promise<void>): Promise<void> {
  const path = await pool.query("SHOW search_path");
  assert.equal(path.rows[0]?.search_path, schema);
  await pool.query(`CREATE SCHEMA ${schema}`);
  try {
    await pool.query(`CREATE TABLE ${schema}.products (
      LIKE public.products INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_products_identity UNIQUE (normalized_brand, normalized_model)
    )`);
    await checkIsolation(pool);
    await runTests();
  } finally {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    const result = await pool.query("SELECT to_regnamespace($1) AS leftover", [schema]);
    assert.equal(result.rows[0]?.leftover, null);
    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, pool.totalCount);
    console.log("PASS disposable schema removed and all clients returned");
  }
}

export async function runRepositoryTests(runTests: () => Promise<void>): Promise<void> {
  try {
    await runIsolated(runTests);
  } finally {
    await shutdownPool();
    assert.equal(pool.totalCount, 0);
    console.log("PASS pool shutdown");
  }
}
