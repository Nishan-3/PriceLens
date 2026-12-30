import "dotenv/config";
import { shutdownPool } from "./config/database.js";
import { app } from "./app.js";
import { localCatalogEnabled, publicCatalog, snapshotMode } from "./catalog/config.js";
import { shutdownCatalogPool } from "./catalog/database.js";
import { warmCatalog } from "./catalog/repository.js";

const PORT = Number(process.env.PORT || 4000);

// The local catalog includes privately collected history: it is reachable from this machine only.
const onListen = () => console.log(`PriceLens API listening on port ${PORT}`);
const server = localCatalogEnabled() ? app.listen(PORT, "127.0.0.1", onListen) : app.listen(PORT, onListen);

if (snapshotMode()) warmCatalog().catch(() => console.error("Could not warm the catalog"));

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
      await shutdownCatalogPool();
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
