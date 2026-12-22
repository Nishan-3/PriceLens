import type { RequestHandler } from "express";

export interface RateLimitOptions {
  /** Requests allowed per client per window. 0 disables the limiter. */
  limit: number;
  windowMs: number;
  /** Hard cap on tracked clients so a flood of distinct addresses cannot grow memory without bound. */
  maxTrackedClients?: number;
  now?: () => number;
}

/**
 * Fixed-window, per-client request limiter for a single API process.
 *
 * This is an application-level guard against one client exhausting the database pool. It is not
 * a substitute for edge rate limiting: counts are per process, and the client key is the socket
 * address unless Express `trust proxy` is configured for a known reverse proxy.
 */
export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const limit = Math.floor(options.limit);
  if (!Number.isFinite(limit) || limit <= 0) {
    return (_req, _res, next) => next();
  }
  const windowMs = Math.max(1000, Math.floor(options.windowMs));
  const maxTracked = Math.max(1, options.maxTrackedClients ?? 50_000);
  const now = options.now ?? Date.now;
  let windowStart = now();
  let counts = new Map<string, number>();

  return (req, res, next) => {
    const t = now();
    if (t - windowStart >= windowMs) {
      windowStart = t - ((t - windowStart) % windowMs);
      counts = new Map();
    }
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const used = counts.get(key);
    if (used === undefined && counts.size >= maxTracked) {
      // Table full: fail closed for new clients until the window resets, rather than growing memory.
      res.set("Retry-After", String(Math.max(1, Math.ceil((windowStart + windowMs - t) / 1000))));
      res.status(429).json({ success: false, message: "Too many requests" });
      return;
    }
    const next_ = (used ?? 0) + 1;
    counts.set(key, next_);
    res.set("RateLimit-Limit", String(limit));
    res.set("RateLimit-Remaining", String(Math.max(0, limit - next_)));
    if (next_ > limit) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((windowStart + windowMs - t) / 1000))));
      res.status(429).json({ success: false, message: "Too many requests" });
      return;
    }
    next();
  };
}

export function rateLimitPerMinuteFromEnv(value: string | undefined, fallback = 600): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Number of reverse proxies in front of the API, for Express `trust proxy`.
 * 0 (default) ignores X-Forwarded-For. Too low groups visitors under a proxy address; too high lets a
 * caller invent an address and escape the limiter, so anything unreadable falls back to 0.
 */
export function trustedProxyHopsFromEnv(value: string | undefined): number {
  const parsed = Number(value?.trim() || 0);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 5 ? parsed : 0;
}
