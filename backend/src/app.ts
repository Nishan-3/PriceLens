import express, { type ErrorRequestHandler } from "express";
import { pool } from "./config/database.js";
import { createRateLimiter, rateLimitPerMinuteFromEnv, trustedProxyHopsFromEnv } from "./middleware/rateLimit.js";
import { cardRoutes } from "./routes/cardRoutes.js";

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
    await pool.query("SELECT 1 FROM beta_snapshot_meta");
    res.json({ success: true });
  } catch {
    res.status(503).json({ success: false, message: "Database unavailable" });
  }
});

// Per-client request cap for data endpoints only; /health and /ready stay unthrottled for probes.
app.use("/api", (_req,res,next) => { res.set("Cache-Control","no-store"); next(); });
app.use("/api", createRateLimiter({
  limit: rateLimitPerMinuteFromEnv(process.env.API_RATE_LIMIT_PER_MINUTE),
  windowMs: 60_000,
}));
app.use("/api/cards", cardRoutes);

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

  console.error("Unhandled request error");
  res.status(500).json({ success: false, message: "Internal server error" });
};

app.use(handleError);
