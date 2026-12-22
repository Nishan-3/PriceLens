import "dotenv/config";
import { pool, shutdownPool } from "./config/database.js";
import { app } from "./app.js";

// A master or administrator URL must never start the serving process.
try {
  const result = await pool.query("SELECT current_user AS role FROM beta_snapshot_meta WHERE published_at IS NOT NULL");
  if (result.rows[0]?.role !== "pricelens_api") throw new Error();
} catch {
  console.error("A published serving database and the read-only API login are required.");
  await shutdownPool();
  process.exit(1);
}

const PORT = Number(process.env.PORT || 4000);

const server = app.listen(PORT, () => {
  console.log(`PriceLens API listening on port ${PORT}`);
});

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => {
    server.closeAllConnections();
    process.exitCode = 1;
  }, 20_000);
  deadline.unref();
  server.close(async error => {
    try {
      await shutdownPool();
      if (error) process.exitCode = 1;
    } catch {
      process.exitCode = 1;
    } finally {
      clearTimeout(deadline);
    }
  });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
