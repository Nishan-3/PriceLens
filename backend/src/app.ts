import express, { type ErrorRequestHandler } from "express";
import { pool } from "./config/database.js";
import { createRateLimiter, rateLimitPerMinuteFromEnv, trustedProxyHopsFromEnv } from "./middleware/rateLimit.js";
import { localCatalogEnabled, publicCatalog } from "./catalog/config.js";
import { CatalogBusyError, catalogReady } from "./catalog/database.js";
import { catalogRoutes } from "./catalog/routes.js";
import { cardRoutes } from "./routes/cardRoutes.js";
import { productRoutes } from "./routes/productRoutes.js";

export const app = express();

app.disable("x-powered-by");
app.set("trust proxy", trustedProxyHopsFromEnv(process.env.TRUST_PROXY_HOPS));
const allowedOrigins = new Set(process.env.API_ALLOWED_ORIGINS?.split(",").map(origin => origin.trim()).filter(Boolean));

app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  // JSON only: nothing served here may load resources or be framed.
  res.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.vary("Origin");
  const origin = req.get("Origin");
  if (origin && allowedOrigins.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    // Browsers hide these from a cross-origin frontend unless they are listed.
    res.set("Access-Control-Expose-Headers", "Retry-After, RateLimit-Limit, RateLimit-Remaining");
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
  }
  next();
});
app.use(express.json({ limit: "100kb" }));

app.get("/health", (_req, res) => {
  res.json({ success: true, message: "PriceLens API is running" });
});

app.get("/ready", async (_req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    if (publicCatalog()) {
      if (!(await catalogReady())) throw new Error("not ready");
    } else await pool.query("SELECT 1");
    res.json({ success: true });
  } catch {
    res.status(503).json({ success: false, message: "Database unavailable" });
  }
});

// Per-client request cap for data endpoints only; /health and /ready stay unthrottled for probes.
app.use("/api", createRateLimiter({
  limit: rateLimitPerMinuteFromEnv(process.env.API_RATE_LIMIT_PER_MINUTE),
  windowMs: 60_000,
}));
// The hosted site has no master database behind it, so only the catalog routes exist there.
if (!publicCatalog()) {
  app.use("/api/products", productRoutes);
  app.use("/api/cards", cardRoutes);
}
if (localCatalogEnabled() || publicCatalog()) app.use("/api/catalog", catalogRoutes);

const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof SyntaxError && "type" in error && error.type === "entity.parse.failed") {
    res.status(400).json({ success: false, message: "Invalid JSON" });
    return;
  }

  if (typeof error === "object" && error !== null && "type" in error && error.type === "entity.too.large") {
    res.status(413).json({ success: false, message: "Request body too large" });
    return;
  }

  if (error instanceof URIError) {
    res.status(400).json({ success: false, message: "Invalid request URI" });
    return;
  }

  if (error instanceof CatalogBusyError) {
    res.set("Retry-After", String(error.retryAfterSeconds)).status(503).json({ success: false, message: "The catalog is busy. Try again later." });
    return;
  }

  console.error("Unhandled request error");
  res.status(500).json({ success: false, message: "Internal server error" });
};

app.use(handleError);
