import { isIP } from "node:net";

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MIN_HOST_DELAY_MS = 1_000;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_MS = 400;
const DEFAULT_MAX_RETRY_WAIT_MS = 10_000;
const DEFAULT_MAX_CONCURRENT_PER_HOST = 1;
const DEFAULT_USER_AGENT = "PriceLensBot/0.1 (+https://github.com/Nishan-3/priceLens)";

export type TcgHttpErrorCode =
  | "INVALID_URL"
  | "DISALLOWED_HOST"
  | "ROBOTS_DISALLOWED"
  | "ANTI_BOT_BLOCKED"
  | "BUDGET_EXCEEDED"
  | "TIMEOUT"
  | "NETWORK"
  | "REDIRECT_LOOP"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "SERVER"
  | "HTTP"
  | "CONTENT_TYPE"
  | "UNSUPPORTED_CHARSET"
  | "BODY_TOO_LARGE";

export class TcgHttpError extends Error {
  constructor(
    readonly code: TcgHttpErrorCode,
    message: string,
    readonly url: string,
    readonly status?: number,
    readonly retryAfter: string | null = null,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "TcgHttpError";
  }
}

export interface SharedRequestBudget {
  readonly maxRequests: number | null;
  readonly used: number;
  remaining(): number | null;
  tryConsume(): boolean;
}

export class RequestBudget implements SharedRequestBudget {
  private count = 0;

  constructor(readonly maxRequests: number | null) {
    if (maxRequests !== null && (!Number.isInteger(maxRequests) || maxRequests < 0)) {
      throw new RangeError("maxRequests must be a non-negative integer or null");
    }
  }

  get used(): number {
    return this.count;
  }

  remaining(): number | null {
    return this.maxRequests === null ? null : Math.max(0, this.maxRequests - this.count);
  }

  tryConsume(): boolean {
    if (this.maxRequests !== null && this.count >= this.maxRequests) {
      return false;
    }
    this.count++;
    return true;
  }
}

export interface FetchPolicyOptions {
  timeoutMs?: number;
  maxBytes?: number;
  minHostDelayMs?: number;
  maxRedirects?: number;
  maxConcurrentPerHost?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  maxRetryWaitMs?: number;
  retryJitterRatio?: number;
  random?: () => number;
  maxRequests?: number | null;
  requestBudget?: SharedRequestBudget;
  signal?: AbortSignal;
  allowedHosts?: ReadonlySet<string>;
  userAgent?: string;
  respectRobots?: boolean;
  ifNoneMatch?: string | null;
  ifModifiedSince?: string | null;
  fetcher?: typeof fetch;
}

export interface FetchedDocument {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  notModified: boolean;
  contentType: string;
  etag: string | null;
  lastModified: string | null;
  linkHeader: string | null;
  body: string;
}

export interface HttpClientMetrics {
  requestsSent: number;
  responses2xx: number;
  responses304: number;
  failedRequests: number;
  retriesCount: number;
  rateLimitWaitMs: number;
  bytesDownloaded: number;
  blockedErrors: number;
  transientErrors: number;
}

interface RobotsRules {
  disallow: string[];
  allow: string[];
  crawlDelayMs: number | null;
  sitemaps: string[];
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local")) {
    return true;
  }
  const ipVersion = isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split(".").map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (ipVersion === 6) {
    if (lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80")) {
      return true;
    }
  }
  return false;
}

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

const MULTI_PART_TLDS = new Set([
  "com.au", "net.au", "org.au", "co.uk", "org.uk", "me.uk",
  "co.jp", "ne.jp", "com.br", "com.mx", "co.nz", "co.za",
]);

export function getRegistrableDomain(hostname: string): string {
  const parts = hostname.toLowerCase().split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const tail2 = parts.slice(-2).join(".");
  if (MULTI_PART_TLDS.has(tail2) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return tail2;
}

function isAllowedHostname(hostname: string, allowedHosts?: ReadonlySet<string>): boolean {
  if (!allowedHosts) return true;
  const norm = normalizeHost(hostname);
  if (allowedHosts.has(norm)) return true;
  const reg = getRegistrableDomain(norm);
  for (const allowed of allowedHosts) {
    if (getRegistrableDomain(allowed) === reg) return true;
  }
  return false;
}

function validateUrl(rawUrl: string, allowedHosts?: ReadonlySet<string>): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause) {
    throw new TcgHttpError("INVALID_URL", `Invalid URL: ${rawUrl}`, rawUrl, undefined, null, cause);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new TcgHttpError("INVALID_URL", `Only credential-free HTTPS URLs are allowed: ${rawUrl}`, rawUrl);
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new TcgHttpError("DISALLOWED_HOST", `Private/local host rejected: ${parsed.hostname}`, rawUrl);
  }
  if (allowedHosts && !isAllowedHostname(parsed.hostname, allowedHosts)) {
    throw new TcgHttpError(
      "DISALLOWED_HOST",
      `Host ${parsed.hostname} is not in the retailer allowlist`,
      rawUrl,
    );
  }
  return parsed;
}

export function parseRetryAfterMs(headerValue: string | null, maxWaitMs = DEFAULT_MAX_RETRY_WAIT_MS): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Math.round(Number(trimmed) * 1000);
    return Math.min(maxWaitMs, Math.max(0, ms));
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isNaN(timestamp)) {
    const ms = Math.max(0, timestamp - Date.now());
    return Math.min(maxWaitMs, ms);
  }
  return null;
}

function parseRobotsTxt(text: string): RobotsRules {
  const disallow: string[] = [];
  const allow: string[] = [];
  const sitemaps: string[] = [];
  let crawlDelayMs: number | null = null;
  let inStarOrBot = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "sitemap" && value) {
      sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      const agent = value.toLowerCase();
      inStarOrBot = agent === "*" || agent === "pricelensbot";
      continue;
    }
    if (!inStarOrBot) continue;
    if (key === "disallow" && value) disallow.push(value);
    if (key === "allow" && value) allow.push(value);
    if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds > 0 && seconds <= 30) {
        crawlDelayMs = Math.round(seconds * 1000);
      }
    }
  }
  return { disallow, allow, crawlDelayMs, sitemaps };
}

function matchesRule(pathWithQuery: string, rule: string): boolean {
  if (!rule) return false;
  const escaped = rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  const anchored = rule.endsWith("$") ? `^${escaped.slice(0, -2)}$` : `^${escaped}`;
  return new RegExp(anchored).test(pathWithQuery);
}

function isAllowedByRobots(pathWithQuery: string, rules: RobotsRules): boolean {
  let bestAllow = -1;
  let bestDisallow = -1;
  for (const rule of rules.allow) {
    if (matchesRule(pathWithQuery, rule) && rule.length > bestAllow) bestAllow = rule.length;
  }
  for (const rule of rules.disallow) {
    if (matchesRule(pathWithQuery, rule) && rule.length > bestDisallow) bestDisallow = rule.length;
  }
  if (bestDisallow === -1) return true;
  return bestAllow >= bestDisallow;
}

export function isAntiBotChallenge(status: number, headers: Headers, bodySnippet: string): boolean {
  const server = (headers.get("server") ?? "").toLowerCase();
  const cfMitigated = (headers.get("cf-mitigated") ?? "").toLowerCase();
  if (cfMitigated === "challenge") return true;
  if (status === 403 || status === 429 || status === 503) {
    if (/just a moment|enable javascript and cookies|cf-browser-verification|\/cdn-cgi\/challenge-platform|attention required! \| cloudflare|px-captcha|datadome/i.test(bodySnippet)) {
      return true;
    }
    if (server.includes("cloudflare") && status === 403 && /challenge|captcha|verify you are human/i.test(bodySnippet)) {
      return true;
    }
  }
  return false;
}

function classifyHttpStatus(status: number): TcgHttpErrorCode {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500 && status < 600) return "SERVER";
  return "HTTP";
}

function isTransientHttpError(code: TcgHttpErrorCode): boolean {
  return code === "RATE_LIMITED" || code === "SERVER" || code === "TIMEOUT" || code === "NETWORK";
}

export function isAccessRestrictionError(code: TcgHttpErrorCode): boolean {
  return (
    code === "ANTI_BOT_BLOCKED" ||
    code === "ROBOTS_DISALLOWED" ||
    code === "UNAUTHORIZED" ||
    code === "FORBIDDEN"
  );
}

function validateCharset(contentType: string, url: string): void {
  const parameters = /;\s*([^\s;=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;]*))/g;
  for (const [, name, dq, sq, raw] of contentType.matchAll(parameters)) {
    if (name?.toLowerCase() !== "charset") continue;
    const charset = (dq ?? sq ?? raw ?? "").trim().toLowerCase();
    if (charset !== "utf-8" && charset !== "utf8") {
      throw new TcgHttpError(
        "UNSUPPORTED_CHARSET",
        `Expected UTF-8 response, received ${charset || "empty"}`,
        url,
      );
    }
  }
}

async function readStreamText(
  response: Response,
  url: string,
  maxBytes: number,
): Promise<{ text: string; bytes: number }> {
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  if (response.body) {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) {
        throw new TcgHttpError("BODY_TOO_LARGE", `Response exceeds ${maxBytes} bytes`, url);
      }
      text += decoder.decode(chunk, { stream: true });
    }
  }
  return { text: text + decoder.decode(), bytes };
}

interface SharedHostState {
  hostNextAllowedAt: Map<string, number>;
  hostLocks: Map<string, Promise<void>>;
  hostActiveCount: Map<string, number>;
  hostWaiters: Map<string, Array<() => void>>;
  robotsCache: Map<string, RobotsRules | null>;
}

function createSharedHostState(): SharedHostState {
  return {
    hostNextAllowedAt: new Map(),
    hostLocks: new Map(),
    hostActiveCount: new Map(),
    hostWaiters: new Map(),
    robotsCache: new Map(),
  };
}

function throwIfAborted(signal: AbortSignal | undefined, url: string): void {
  if (signal?.aborted) {
    throw new TcgHttpError("NETWORK", "Request aborted by shutdown signal", url, undefined, null, signal.reason);
  }
}

async function sleepWithAbort(ms: number, signal: AbortSignal | undefined, url: string): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal, url);
    return;
  }
  throwIfAborted(signal, url);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new TcgHttpError("NETWORK", "Request aborted by shutdown signal", url, undefined, null, signal?.reason));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class PoliteHttpClient {
  private readonly hostNextAllowedAt: Map<string, number>;
  private readonly hostLocks: Map<string, Promise<void>>;
  private readonly hostActiveCount: Map<string, number>;
  private readonly hostWaiters: Map<string, Array<() => void>>;
  private readonly robotsCache: Map<string, RobotsRules | null>;
  private readonly sharedState: SharedHostState;
  private metrics: HttpClientMetrics = {
    requestsSent: 0,
    responses2xx: 0,
    responses304: 0,
    failedRequests: 0,
    retriesCount: 0,
    rateLimitWaitMs: 0,
    bytesDownloaded: 0,
    blockedErrors: 0,
    transientErrors: 0,
  };

  constructor(
    private readonly defaults: FetchPolicyOptions = {},
    sharedState?: SharedHostState,
  ) {
    this.sharedState = sharedState ?? createSharedHostState();
    this.hostNextAllowedAt = this.sharedState.hostNextAllowedAt;
    this.hostLocks = this.sharedState.hostLocks;
    this.hostActiveCount = this.sharedState.hostActiveCount;
    this.hostWaiters = this.sharedState.hostWaiters;
    this.robotsCache = this.sharedState.robotsCache;
  }

  /**
   * Returns a scoped client sharing host concurrency, cooldowns, and robots.txt cache
   * with this client while applying job- or retailer-specific budgets and policy overrides.
   */
  createScopedClient(overrides: FetchPolicyOptions = {}): PoliteHttpClient {
    return new PoliteHttpClient({ ...this.defaults, ...overrides }, this.sharedState);
  }

  getHostCooldownRemainingMs(hostOrUrl: string): number {
    let host = hostOrUrl;
    try {
      if (hostOrUrl.includes("://")) {
        host = normalizeHost(new URL(hostOrUrl).hostname);
      } else {
        host = normalizeHost(hostOrUrl);
      }
    } catch {
      host = normalizeHost(hostOrUrl);
    }
    const nextAt = this.hostNextAllowedAt.get(host) ?? 0;
    return Math.max(0, nextAt - Date.now());
  }

  getMetrics(): HttpClientMetrics {
    return { ...this.metrics };
  }

  resetMetrics(): void {
    this.metrics = {
      requestsSent: 0,
      responses2xx: 0,
      responses304: 0,
    failedRequests: 0,
      retriesCount: 0,
      rateLimitWaitMs: 0,
      bytesDownloaded: 0,
      blockedErrors: 0,
      transientErrors: 0,
    };
  }

  seedRobotsRules(origin: string, robotsText: string | null): void {
    this.robotsCache.set(origin, robotsText === null ? null : parseRobotsTxt(robotsText));
  }

  getCachedSitemaps(origin: string): string[] {
    return [...(this.robotsCache.get(origin)?.sitemaps ?? [])];
  }

  private async acquireHostConcurrency(host: string, maxConcurrent: number): Promise<void> {
    const active = this.hostActiveCount.get(host) ?? 0;
    if (active < maxConcurrent) {
      this.hostActiveCount.set(host, active + 1);
      return;
    }
    await new Promise<void>(resolve => {
      const queue = this.hostWaiters.get(host) ?? [];
      queue.push(resolve);
      this.hostWaiters.set(host, queue);
    });
  }

  private releaseHostConcurrency(host: string): void {
    const queue = this.hostWaiters.get(host);
    const next = queue?.shift();
    if (next) {
      next();
      return;
    }
    const current = this.hostActiveCount.get(host) ?? 1;
    if (current <= 1) {
      this.hostActiveCount.delete(host);
    } else {
      this.hostActiveCount.set(host, current - 1);
    }
  }

  private async scheduleHostSlot(host: string, minDelayMs: number): Promise<void> {
    const previous = this.hostLocks.get(host) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolve => {
      release = resolve;
    });
    const chain = previous.then(() => current);
    this.hostLocks.set(host, chain);

    await previous;
    try {
      const now = Date.now();
      const allowedAt = this.hostNextAllowedAt.get(host) ?? 0;
      const waitMs = Math.max(0, allowedAt - now);
      if (waitMs > 0) {
        await sleepWithAbort(waitMs, undefined, host);
      }
      this.hostNextAllowedAt.set(host, Date.now() + minDelayMs);
    } finally {
      release();
    }
  }

  private bumpHostCooldown(host: string, waitMs: number): void {
    if (waitMs <= 0) return;
    const targetAt = Date.now() + waitMs;
    const current = this.hostNextAllowedAt.get(host) ?? 0;
    if (targetAt > current) {
      this.hostNextAllowedAt.set(host, targetAt);
    }
  }

  private async getRobots(origin: string, options: FetchPolicyOptions): Promise<RobotsRules | null> {
    if (this.robotsCache.has(origin)) {
      return this.robotsCache.get(origin) ?? null;
    }
    const robotsUrl = `${origin}/robots.txt`;
    try {
      const res = await this.rawFetchWithRetries(robotsUrl, { ...options, respectRobots: false, maxRetries: 0 });
      if (res.status >= 200 && res.status < 300) {
        const parsed = parseRobotsTxt(res.body);
        this.robotsCache.set(origin, parsed);
        return parsed;
      }
    } catch (error) {
      // A missing robots file permits normal crawling. A failed policy check does not.
      if (!(error instanceof TcgHttpError) || (error.status !== 404 && error.status !== 410)) throw error;
    }
    this.robotsCache.set(origin, null);
    return null;
  }

  private async rawFetchOnce(
    targetUrl: string,
    merged: FetchPolicyOptions,
  ): Promise<FetchedDocument> {
    const timeoutMs = merged.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = merged.maxBytes ?? DEFAULT_MAX_BYTES;
    const maxRedirects = merged.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const maxConcurrentPerHost = merged.maxConcurrentPerHost ?? DEFAULT_MAX_CONCURRENT_PER_HOST;
    const userAgent = merged.userAgent ?? DEFAULT_USER_AGENT;
    const fetcher = merged.fetcher ?? globalThis.fetch;

    let currentUrl = validateUrl(targetUrl, merged.allowedHosts);
    for (let hop = 0; hop <= maxRedirects; hop++) {
      throwIfAborted(merged.signal, currentUrl.href);
      if (merged.maxRequests != null && this.metrics.requestsSent >= merged.maxRequests) {
        throw new TcgHttpError(
          "BUDGET_EXCEEDED",
          `HTTP request budget exhausted (${merged.maxRequests})`,
          currentUrl.href,
        );
      }
      if (merged.requestBudget && merged.requestBudget.remaining() === 0) {
        throw new TcgHttpError(
          "BUDGET_EXCEEDED",
          `Shared request budget exhausted (${merged.requestBudget.maxRequests})`,
          currentUrl.href,
        );
      }

      const host = normalizeHost(currentUrl.hostname);
      const robotsDelay = this.robotsCache.get(currentUrl.origin)?.crawlDelayMs ?? 0;
      const delayMs = Math.max(merged.minHostDelayMs ?? DEFAULT_MIN_HOST_DELAY_MS, robotsDelay);

      await this.acquireHostConcurrency(host, maxConcurrentPerHost);
      try {
        await this.scheduleHostSlot(host, delayMs);
        throwIfAborted(merged.signal, currentUrl.href);

        if (merged.maxRequests != null && this.metrics.requestsSent >= merged.maxRequests) {
          throw new TcgHttpError(
            "BUDGET_EXCEEDED",
            `HTTP request budget exhausted (${merged.maxRequests})`,
            currentUrl.href,
          );
        }
        if (merged.requestBudget && !merged.requestBudget.tryConsume()) {
          throw new TcgHttpError(
            "BUDGET_EXCEEDED",
            `Shared request budget exhausted (${merged.requestBudget.maxRequests})`,
            currentUrl.href,
          );
        }

        const headers: Record<string, string> = {
          "User-Agent": userAgent,
          Accept: "application/json, text/html, application/xml, text/plain;q=0.9, */*;q=0.8",
        };
        if (hop === 0) {
          if (merged.ifNoneMatch) headers["If-None-Match"] = merged.ifNoneMatch;
          if (merged.ifModifiedSince) headers["If-Modified-Since"] = merged.ifModifiedSince;
        }

        const controller = new AbortController();
        const onParentAbort = () => controller.abort(merged.signal?.reason);
        merged.signal?.addEventListener("abort", onParentAbort, { once: true });
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          this.metrics.requestsSent++;
          const response = await fetcher(currentUrl.href, {
            redirect: "manual",
            signal: controller.signal,
            headers,
          });

          if (response.status === 304) {
            await response.body?.cancel();
            this.metrics.responses304++;
            return {
              requestedUrl: targetUrl,
              finalUrl: currentUrl.href,
              status: 304,
              notModified: true,
              contentType: "",
              etag: response.headers.get("etag") ?? merged.ifNoneMatch ?? null,
              lastModified: response.headers.get("last-modified") ?? merged.ifModifiedSince ?? null,
              linkHeader: response.headers.get("link"),
              body: "",
            };
          }

          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("location");
            await response.body?.cancel();
            if (!location) {
              throw new TcgHttpError("HTTP", `Redirect ${response.status} missing Location`, currentUrl.href, response.status);
            }
            if (hop === maxRedirects) {
              throw new TcgHttpError("REDIRECT_LOOP", `Exceeded ${maxRedirects} redirects`, currentUrl.href, response.status);
            }
            const nextUrl = new URL(location, currentUrl);
            const nextHost = normalizeHost(nextUrl.hostname);
            const hostAllowed = nextHost === host || isAllowedHostname(nextUrl.hostname, merged.allowedHosts);
            if (!hostAllowed) {
              throw new TcgHttpError(
                "DISALLOWED_HOST",
                `Cross-host redirect blocked (${currentUrl.hostname} -> ${nextUrl.hostname})`,
                currentUrl.href,
                response.status,
              );
            }
            currentUrl = validateUrl(nextUrl.href, merged.allowedHosts);
            continue;
          }

          const contentType = response.headers.get("content-type") ?? "";
          if (contentType) validateCharset(contentType, currentUrl.href);
          const { text: body, bytes } = await readStreamText(response, currentUrl.href, maxBytes);
          this.metrics.bytesDownloaded += bytes;

          if (isAntiBotChallenge(response.status, response.headers, body.slice(0, 4096))) {
            this.metrics.blockedErrors++;
            throw new TcgHttpError(
              "ANTI_BOT_BLOCKED",
              `Blocked by anti-bot challenge (HTTP ${response.status})`,
              currentUrl.href,
              response.status,
              response.headers.get("retry-after"),
            );
          }

          if (!response.ok) {
            const code = classifyHttpStatus(response.status);
            if (isAccessRestrictionError(code)) this.metrics.blockedErrors++;
            if (isTransientHttpError(code)) this.metrics.transientErrors++;
            throw new TcgHttpError(
              code,
              `HTTP ${response.status}: ${code}`,
              currentUrl.href,
              response.status,
              response.headers.get("retry-after"),
            );
          }

          this.metrics.responses2xx++;
          return {
            requestedUrl: targetUrl,
            finalUrl: currentUrl.href,
            status: response.status,
            notModified: false,
            contentType: contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "",
            etag: response.headers.get("etag"),
            lastModified: response.headers.get("last-modified"),
            linkHeader: response.headers.get("link"),
            body,
          };
        } catch (cause) {
          this.metrics.failedRequests++;
          if (cause instanceof TcgHttpError) throw cause;
          this.metrics.transientErrors++;
          const timedOut = controller.signal.aborted;
          const detail = cause instanceof Error ? cause.message : "unknown error";
          throw new TcgHttpError(
            timedOut ? "TIMEOUT" : "NETWORK",
            timedOut ? `Request timed out after ${timeoutMs} ms` : `Network failure: ${detail}`,
            currentUrl.href,
            undefined,
            null,
            cause,
          );
        } finally {
          clearTimeout(timer);
          merged.signal?.removeEventListener("abort", onParentAbort);
          controller.abort();
        }
      } finally {
        this.releaseHostConcurrency(host);
      }
    }

    throw new TcgHttpError("REDIRECT_LOOP", `Exceeded ${maxRedirects} redirects`, targetUrl);
  }

  private async rawFetchWithRetries(
    targetUrl: string,
    merged: FetchPolicyOptions,
  ): Promise<FetchedDocument> {
    const maxRetries = Math.max(0, merged.maxRetries ?? DEFAULT_MAX_RETRIES);
    const baseDelayMs = Math.max(1, merged.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS);
    const maxWaitMs = Math.max(baseDelayMs, merged.maxRetryWaitMs ?? DEFAULT_MAX_RETRY_WAIT_MS);
    const jitterRatio = Math.min(1, Math.max(0, merged.retryJitterRatio ?? 0.25));
    const randomFn = merged.random ?? Math.random;

    let attempt = 0;
    while (true) {
      throwIfAborted(merged.signal, targetUrl);
      try {
        return await this.rawFetchOnce(targetUrl, merged);
      } catch (error) {
        if (
          merged.signal?.aborted ||
          !(error instanceof TcgHttpError) ||
          !isTransientHttpError(error.code) ||
          attempt >= maxRetries
        ) {
          throw error;
        }
        const retryAfterMs = parseRetryAfterMs(error.retryAfter, Number.MAX_SAFE_INTEGER);
        // Return long provider cooldowns to the scheduler instead of retrying early.
        if (retryAfterMs !== null && retryAfterMs > maxWaitMs) throw error;
        attempt++;
        this.metrics.retriesCount++;
        const expMs = Math.min(maxWaitMs, baseDelayMs * 2 ** (attempt - 1));
        const jitterSpan = expMs * jitterRatio;
        const jitteredMs = Math.round(
          Math.min(maxWaitMs, Math.max(0, expMs - jitterSpan + randomFn() * 2 * jitterSpan)),
        );
        const waitMs = Math.max(jitteredMs, retryAfterMs ?? 0);
        const host = normalizeHost(new URL(error.url).hostname);
        this.bumpHostCooldown(host, waitMs);
        this.metrics.rateLimitWaitMs += waitMs;
        await sleepWithAbort(waitMs, merged.signal, error.url);
      }
    }
  }

  async fetchText(targetUrl: string, options: FetchPolicyOptions = {}): Promise<FetchedDocument> {
    const merged = { ...this.defaults, ...options };
    const parsed = validateUrl(targetUrl, merged.allowedHosts);
    if (merged.respectRobots !== false) {
      const rules = await this.getRobots(parsed.origin, merged);
      if (rules && !isAllowedByRobots(parsed.pathname + parsed.search, rules)) {
        this.metrics.blockedErrors++;
        throw new TcgHttpError(
          "ROBOTS_DISALLOWED",
          `Disallowed by robots.txt: ${parsed.pathname}`,
          targetUrl,
        );
      }
    }
    return this.rawFetchWithRetries(targetUrl, merged);
  }

  async fetchJsonConditional<T = unknown>(
    targetUrl: string,
    options: FetchPolicyOptions = {},
  ): Promise<{ doc: FetchedDocument; data: T | null; notModified: boolean }> {
    const doc = await this.fetchText(targetUrl, options);
    if (doc.notModified) {
      return { doc, data: null, notModified: true };
    }
    if (!doc.contentType.includes("json") && !doc.body.trimStart().startsWith("{") && !doc.body.trimStart().startsWith("[")) {
      throw new TcgHttpError("CONTENT_TYPE", `Expected JSON, received ${doc.contentType || "unknown"}`, doc.finalUrl);
    }
    try {
      return { doc, data: JSON.parse(doc.body) as T, notModified: false };
    } catch (cause) {
      throw new TcgHttpError("CONTENT_TYPE", "Invalid JSON payload", doc.finalUrl, doc.status, null, cause);
    }
  }

  async fetchJson<T = unknown>(targetUrl: string, options: FetchPolicyOptions = {}): Promise<{ doc: FetchedDocument; data: T }> {
    const result = await this.fetchJsonConditional<T>(targetUrl, {
      ...options,
      ifNoneMatch: null,
      ifModifiedSince: null,
    });
    if (result.data === null) {
      throw new TcgHttpError("HTTP", "Unexpected 304 Not Modified without conditional headers", result.doc.finalUrl, result.doc.status);
    }
    return { doc: result.doc, data: result.data };
  }
}

export async function runWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError("Concurrency must be a positive integer");
  }
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      const item = items[index]!;
      results[index] = await worker(item, index);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}
