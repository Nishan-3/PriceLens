import "dotenv/config";
import pg from "pg";
import { localCatalogEnabled } from "../catalog/config.js";

function databaseUrl(): string {
  const value = process.env.DATABASE_URL?.trim();
  if (!value) throw new Error("DATABASE_URL is required");

  try {
    const url = new URL(value);
    if (
      ["postgres:", "postgresql:"].includes(url.protocol) &&
      (url.hostname || url.searchParams.get("host")) &&
      url.pathname.length > 1
    ) {
      return value;
    }
  } catch {
    // Never include the connection string in an error.
  }
  throw new Error("DATABASE_URL must specify a PostgreSQL host and database");
}

export const pool = new pg.Pool({
  connectionString: databaseUrl(),
  max: 10,
  statement_timeout: 15_000,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  // The private local experience only ever reads the master database.
  ...(localCatalogEnabled() ? { options: "-c default_transaction_read_only=on" } : {}),
});

pool.on("error", () => {
  console.error("Unexpected PostgreSQL idle client error");
});

export async function shutdownPool(): Promise<void> {
  await pool.end();
}
