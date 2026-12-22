import "dotenv/config";
import pg from "pg";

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

function poolMax(): number {
  const parsed = Number(process.env.DATABASE_POOL_MAX || 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 50 ? parsed : 10;
}

export const pool = new pg.Pool({
  connectionString: databaseUrl(),
  max: poolMax(),
  statement_timeout: 15_000,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

pool.on("error", () => {
  console.error("Unexpected PostgreSQL idle client error");
});

export async function shutdownPool(): Promise<void> {
  await pool.end();
}
