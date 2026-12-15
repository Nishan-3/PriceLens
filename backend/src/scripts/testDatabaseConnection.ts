import { pool, shutdownPool } from "../config/database.js";

const tables = [
  "products",
  "product_variants",
  "retailers",
  "listings",
  "scrape_jobs",
  "price_history",
];

class VerificationError extends Error {}

async function testConnection(): Promise<void> {
  const url = new URL(process.env.DATABASE_URL!.trim());
  const { rows } = await pool.query<{ db: string; role: string; version: string }>(
    "SELECT current_database() AS db, current_user AS role, version() AS version",
  );
  const info = rows[0];
  if (!info) throw new VerificationError("Missing server metadata");
  console.log("PASS connection");

  if (info.db !== decodeURIComponent(url.pathname.slice(1))) {
    throw new VerificationError("Unexpected database");
  }
  console.log("PASS database name");

  if (!info.role || (url.username && info.role !== decodeURIComponent(url.username))) {
    throw new VerificationError("Unexpected database user");
  }
  console.log("PASS database user");

  const version = /^PostgreSQL (\d+(?:\.\d+)*)/.exec(info.version);
  if (!version) throw new VerificationError("Unexpected PostgreSQL version");
  console.log("PASS PostgreSQL version", version[1]);

  const result = await pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND table_name = ANY($1::text[])`,
    [tables],
  );
  const found = new Set(result.rows.map(row => row.table_name));
  for (const table of tables) {
    if (!found.has(table)) throw new VerificationError("Missing table " + table);
    console.log("PASS table", table);
  }
}

try {
  await testConnection();
} catch (error) {
  console.error(error instanceof VerificationError ? error.message : "Database connection test failed");
  process.exitCode = 1;
} finally {
  try {
    await shutdownPool();
    if (pool.totalCount !== 0) throw new VerificationError("Pool is still active");
    console.log("PASS pool shutdown");
  } catch {
    console.error("Pool shutdown failed");
    process.exitCode = 1;
  }
}
