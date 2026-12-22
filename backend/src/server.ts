import "dotenv/config";
import { shutdownPool } from "./config/database.js";
import { app } from "./app.js";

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
