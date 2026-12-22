import { lookup as dnsLookupNative } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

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
    /** Allow-listed diagnostic response headers (rate-limit and edge identifiers only). */
    readonly responseHeaders: Readonly<Record<string, string>> | null = null,
  ) {
    super(message, { cause });
    this.name = "TcgHttpError";
  }
}

/**
 * Response headers worth keeping when a request is throttled or rejected. Only rate-limit and edge
 * diagnostics: never cookies, auth or body-derived values.
 */
export const DIAGNOSTIC_RESPONSE_HEADERS = [
  "retry-after",
  "ratelimit",
  "ratelimit-policy",
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-shopify-shop-api-call-limit",
  "x-shopify-api-deprecated-reason",
  "x-request-id",
  "x-shopid",
  "x-sorting-hat-shopid",
  "server",
  "server-timing",
  "cf-ray",
  "cf-cache-status",
  "cf-mitigated",
  "via",
  "date",
] as const;

export function pickDiagnosticHeaders(headers: Headers): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of DIAGNOSTIC_RESPONSE_HEADERS) {
    const value = headers.get(name);
    if (value !== null) picked[name] = value.slice(0, 512);
  }
  return picked;
}

/** The most recent HTTP 429 seen by a client: what the scheduler records and paces on. */
export interface RateLimitObservation {
  url: string;
  host: string;
  status: number;
  retryAfterRaw: string | null;
  /** Parsed Retry-After in milliseconds (delta-seconds or HTTP date), uncapped; null when absent. */
  retryAfterMs: number | null;
  headers: Record<string, string>;
  observedAt: string;
}

export interface SharedRequestBudget {
  readonly maxRequests: number | null;
  readonly used: number;
  /** `url` is the request about to be sent, for budgets that treat request kinds differently. */
  remaining(url?: string): number | null;
  tryConsume(url?: string): boolean;
}

export class RequestBudget implements SharedRequestBudget {
  private count = 0;
  private stopped = false;

  constructor(readonly maxRequests: number | null) {
    if (maxRequests !== null && (!Number.isInteger(maxRequests) || maxRequests < 0)) {
      throw new RangeError("maxRequests must be a non-negative integer or null");
    }
  }

  get used(): number {
    return this.count;
  }

  /** True once stop() was called: every later request through this budget is refused. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /**
   * Refuses all further requests (they fail with BUDGET_EXCEEDED, which adapters treat as a clean
   * partial stop that keeps their checkpoint). Used to halt in-flight jobs when a platform cooldown starts.
   */
  stop(): void {
    this.stopped = true;
  }

  remaining(_url?: string): number | null {
    if (this.stopped) return 0;
    return this.maxRequests === null ? null : Math.max(0, this.maxRequests - this.count);
  }

  tryConsume(_url?: string): boolean {
    if (this.stopped || (this.maxRequests !== null && this.count >= this.maxRequests)) {
      return false;
    }
    this.count++;
    return true;
  }
}

function isRobotsPolicyUrl(url: string): boolean {
  try {
    return new URL(url).pathname === "/robots.txt";
  } catch {
    return false;
  }
}

/**
 * Budget of a platform recovery probe: at most ONE catalog (non-policy) request, plus at most one
 * robots.txt fetch when the policy is not already cached. Retries, redirects and further pages are
 * refused (BUDGET_EXCEEDED), so a probe can never send a second catalog request. A request whose URL
 * is unknown counts as a catalog request.
 */
export class RecoveryProbeBudget extends RequestBudget {
  private policyUsed = false;
  private catalogUsed = false;

  constructor() {
    super(2);
  }

  override remaining(url?: string): number | null {
    if (this.isStopped) return 0;
    if (url !== undefined && isRobotsPolicyUrl(url)) return this.policyUsed ? 0 : 1;
    if (url !== undefined) return this.catalogUsed ? 0 : 1;
    return (this.policyUsed ? 0 : 1) + (this.catalogUsed ? 0 : 1);
  }

  override tryConsume(url?: string): boolean {
    const policy = url !== undefined && isRobotsPolicyUrl(url);
    if (this.isStopped || (policy ? this.policyUsed : this.catalogUsed)) return false;
    if (!super.tryConsume(url)) return false;
    if (policy) this.policyUsed = true;
    else this.catalogUsed = true;
    return true;
  }

  /** Catalog requests actually allowed (0 or 1). */
  get catalogRequestsUsed(): number {
    return this.catalogUsed ? 1 : 0;
  }
}

export interface DnsLookupAddress {
  address: string;
  family: 4 | 6;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsLookupAddress[]>;

/** One network request as seen by the client (each redirect hop is its own request). */
export interface HttpRequestObservation {
  url: string;
  host: string;
  /** HTTP status, or null when no response arrived (timeout, network error, pre-flight rejection). */
  status: number | null;
  errorCode: TcgHttpErrorCode | null;
  bytes: number;
  durationMs: number;
  retryAfterRaw: string | null;
  startedAt: string;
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
  allowCrossHostRedirects?: boolean;
  allowNonStandardPorts?: boolean;
  userAgent?: string;
  respectRobots?: boolean;
  ifNoneMatch?: string | null;
  ifModifiedSince?: string | null;
  dnsLookup?: DnsLookupFn;
  fetcher?: typeof fetch;
  /** How long a fetched robots.txt is reused before it is fetched again (default 24 h). */
  robotsCacheTtlMs?: number;
  /** Called once per network request actually sent; errors thrown by the observer are ignored. */
  onRequest?: (observation: HttpRequestObservation) => void;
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
  /** WordPress/WooCommerce total-items header (X-WP-Total), when sent: the catalog size at no extra request. */
  totalCountHeader?: string | null;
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
  /** HTTP 429 responses received (each counts once, whether or not it was retried). */
  rateLimitedResponses: number;
}

interface RobotsRules {
  disallow: string[];
  allow: string[];
  crawlDelayMs: number | null;
  sitemaps: string[];
}

function stripIpv6BracketsAndZone(host: string): string {
  const withoutBrackets = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const zoneIdx = withoutBrackets.indexOf("%");
  return zoneIdx === -1 ? withoutBrackets : withoutBrackets.slice(0, zoneIdx);
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map(p => Number(p));
  if (octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return octets as [number, number, number, number];
}

function isUnsafeIpv4Octets([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6Words(rawIp: string): number[] | null {
  const ip = stripIpv6BracketsAndZone(rawIp).toLowerCase();
  const lastColon = ip.lastIndexOf(":");
  let normalized = ip;
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes(".")) {
    const embedded = parseIpv4Octets(ip.slice(lastColon + 1));
    if (!embedded) return null;
    const hi = ((embedded[0] << 8) | embedded[1]).toString(16);
    const lo = ((embedded[2] << 8) | embedded[3]).toString(16);
    normalized = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  const words = groups.map(g => (/^[0-9a-f]{1,4}$/.test(g) ? Number.parseInt(g, 16) : Number.NaN));
  return words.some(Number.isNaN) ? null : words;
}

export function isUnsafeIpAddress(rawIp: string): boolean {
  const clean = stripIpv6BracketsAndZone(rawIp.trim().toLowerCase());
  const ipVersion = isIP(clean);
  if (ipVersion === 4) {
    const octets = parseIpv4Octets(clean);
    return octets === null || isUnsafeIpv4Octets(octets);
  }
  if (ipVersion === 6) {
    const words = expandIpv6Words(clean);
    if (!words) return true;
    const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [
      number, number, number, number, number, number, number, number,
    ];
    // :: (unspecified) and ::1 (loopback)
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) {
      return true;
    }
    // ::ffff:0:0/96 (IPv4-mapped IPv6) and ::/96 (IPv4-compatible IPv6)
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
      return isUnsafeIpv4Octets([(w6 >> 8) & 0xff, w6 & 0xff, (w7 >> 8) & 0xff, w7 & 0xff]);
    }
    // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
    if (w0 === 0x0064 && w1 === 0xff9b && ((w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) || w2 === 1)) {
      return isUnsafeIpv4Octets([(w6 >> 8) & 0xff, w6 & 0xff, (w7 >> 8) & 0xff, w7 & 0xff]);
    }
    if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true; // 100::/64 discard
    if (w0 === 0x2001 && (w1 === 0 || w1 === 0x0db8)) return true; // 2001::/32 Teredo, 2001:db8::/32 docs
    if (w0 === 0x2002) return true; // 2002::/16 6to4
    if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((w0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return false;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = stripIpv6BracketsAndZone(hostname.trim().toLowerCase()).replace(/\.+$/, "");
  if (!lower) return true;
  if (
    lower === "localhost" ||
    lower === "metadata" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".localdomain") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".arpa")
  ) {
    return true;
  }
  if (isIP(lower) !== 0) {
    return isUnsafeIpAddress(lower);
  }
  // Reject unqualified single-label hostnames (e.g., "redis", "postgres", "metadata").
  if (!lower.includes(".")) {
    return true;
  }
  return false;
}

function normalizeHost(hostname: string): string {
  return stripIpv6BracketsAndZone(hostname.toLowerCase()).replace(/\.+$/, "").replace(/^www\./, "");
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

function validateUrl(
  rawUrl: string,
  allowedHosts?: ReadonlySet<string>,
  allowNonStandardPorts = false,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause) {
    throw new TcgHttpError("INVALID_URL", `Invalid URL: ${rawUrl}`, rawUrl, undefined, null, cause);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new TcgHttpError("INVALID_URL", `Only credential-free HTTPS URLs are allowed: ${rawUrl}`, rawUrl);
  }
  if (!allowNonStandardPorts && parsed.port !== "" && parsed.port !== "443") {
    throw new TcgHttpError(
      "DISALLOWED_HOST",
      `Non-standard port rejected (${parsed.port}): ${rawUrl}`,
      rawUrl,
    );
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

async function defaultDnsLookup(hostname: string): Promise<DnsLookupAddress[]> {
  const results = await dnsLookupNative(hostname, { all: true, verbatim: true });
  return results.map(r => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4,
  }));
}

async function resolveAndValidatePinnedAddress(
  targetUrl: URL,
  dnsLookup: DnsLookupFn,
  signal: AbortSignal,
): Promise<DnsLookupAddress> {
  const cleanHost = stripIpv6BracketsAndZone(targetUrl.hostname).replace(/\.+$/, "");
  const literalFamily = isIP(cleanHost);
  if (literalFamily === 4 || literalFamily === 6) {
    if (isUnsafeIpAddress(cleanHost)) {
      throw new TcgHttpError("DISALLOWED_HOST", `Private/unsafe IP rejected: ${cleanHost}`, targetUrl.href);
    }
    return { address: cleanHost, family: literalFamily };
  }

  let addresses: DnsLookupAddress[];
  try {
    signal.throwIfAborted();
    addresses = await new Promise((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve().then(() => dnsLookup(cleanHost)).then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", onAbort));
    });
  } catch (cause) {
    if (cause instanceof TcgHttpError) throw cause;
    const msg = cause instanceof Error ? cause.message : String(cause);
    throw new TcgHttpError("NETWORK", `DNS lookup failed for ${cleanHost}: ${msg}`, targetUrl.href, undefined, null, cause);
  }

  if (addresses.length === 0) {
    throw new TcgHttpError("DISALLOWED_HOST", `DNS lookup returned no addresses for ${cleanHost}`, targetUrl.href);
  }

  // Reject if ANY resolved address is private, loopback, link-local, CGNAT, or reserved.
  for (const addr of addresses) {
    if (isUnsafeIpAddress(addr.address)) {
      throw new TcgHttpError(
        "DISALLOWED_HOST",
        `DNS resolved ${cleanHost} to unsafe IP ${addr.address}`,
        targetUrl.href,
      );
    }
  }

  const ipv4 = addresses.find(a => a.family === 4);
  return ipv4 ?? addresses[0]!;
}

/**
 * Converts a Node response into a Fetch API Response. Throws TcgHttpError (never a raw
 * RangeError/TypeError) when the server's status line or headers cannot be represented.
 */
export function incomingMessageToResponse(
  res: Readable & { statusCode?: number | undefined; statusMessage?: string | undefined; headers: Record<string, string | string[] | undefined> },
  url: string,
): Response {
  const status = res.statusCode ?? 0;
  if (!Number.isInteger(status) || status < 200 || status > 599) {
    throw new TcgHttpError("NETWORK", `Invalid HTTP status ${status}`, url);
  }
  try {
    const responseHeaders = new Headers();
    for (const [k, v] of Object.entries(res.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) responseHeaders.append(k, item);
      } else {
        responseHeaders.set(k, v);
      }
    }
    const hasBody = status !== 204 && status !== 205 && status !== 304 && !(status >= 300 && status < 400);
    const bodyStream = hasBody ? (Readable.toWeb(res) as ReadableStream<Uint8Array>) : null;
    if (!hasBody) res.resume();
    let statusText = res.statusMessage ?? "";
    if (!/^[\t\x20-\x7e\x80-\xff]*$/.test(statusText)) statusText = "";
    return new Response(bodyStream, { status, statusText, headers: responseHeaders });
  } catch (cause) {
    throw new TcgHttpError("NETWORK", "Malformed HTTP response", url, status, null, cause);
  }
}

async function pinnedHttpsFetch(
  targetUrl: URL,
  pinned: DnsLookupAddress,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const port = targetUrl.port ? Number(targetUrl.port) : 443;
    const req = https.request(
      {
        protocol: "https:",
        hostname: stripIpv6BracketsAndZone(targetUrl.hostname),
        agent: false,
        family: pinned.family,
        port,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: "GET",
        headers: {
          ...headers,
          Host: targetUrl.host,
        },
        servername: isIP(stripIpv6BracketsAndZone(targetUrl.hostname)) ? undefined : targetUrl.hostname,
        lookup: (_hostname, _opts, cb) => {
          cb(null, pinned.address, pinned.family);
        },
        signal,
      },
      res => {
        if (settled) return;
        settled = true;
        try {
          resolve(incomingMessageToResponse(res, targetUrl.href));
        } catch (error) {
          // A hostile server can send a status/header the Fetch API rejects; this callback runs
          // outside any promise chain, so an uncaught throw here would crash the process.
          res.destroy();
          reject(error);
        }
      },
    );

    req.on("error", err => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.end();
  });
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
  robotsFetchedAt: Map<string, number>;
}

/** robots.txt is reused for a day: re-fetching it on every cycle was pure request overhead. */
export const DEFAULT_ROBOTS_CACHE_TTL_MS = 24 * 3_600_000;

function createSharedHostState(): SharedHostState {
  return {
    hostNextAllowedAt: new Map(),
    hostLocks: new Map(),
    hostActiveCount: new Map(),
    hostWaiters: new Map(),
    robotsCache: new Map(),
    robotsFetchedAt: new Map(),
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
    rateLimitedResponses: 0,
  };
  private lastRateLimit: RateLimitObservation | null = null;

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
      rateLimitedResponses: 0,
    };
    this.lastRateLimit = null;
  }

  /** Most recent HTTP 429 observed through this client (scoped clients track their own). */
  getLastRateLimitObservation(): RateLimitObservation | null {
    return this.lastRateLimit ? { ...this.lastRateLimit, headers: { ...this.lastRateLimit.headers } } : null;
  }

  seedRobotsRules(origin: string, robotsText: string | null): void {
    this.robotsCache.set(origin, robotsText === null ? null : parseRobotsTxt(robotsText));
    this.sharedState.robotsFetchedAt.set(origin, Date.now());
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
    const ttlMs = Math.max(0, options.robotsCacheTtlMs ?? DEFAULT_ROBOTS_CACHE_TTL_MS);
    const fetchedAt = this.sharedState.robotsFetchedAt.get(origin);
    if (this.robotsCache.has(origin) && (fetchedAt === undefined || Date.now() - fetchedAt < ttlMs)) {
      return this.robotsCache.get(origin) ?? null;
    }
    const robotsUrl = `${origin}/robots.txt`;
    try {
      const res = await this.rawFetchWithRetries(robotsUrl, { ...options, respectRobots: false, maxRetries: 0 });
      if (res.status >= 200 && res.status < 300) {
        const parsed = parseRobotsTxt(res.body);
        this.robotsCache.set(origin, parsed);
        this.sharedState.robotsFetchedAt.set(origin, Date.now());
        return parsed;
      }
    } catch (error) {
      // A missing robots file permits normal crawling. A failed policy check does not.
      if (!(error instanceof TcgHttpError) || (error.status !== 404 && error.status !== 410)) throw error;
    }
    this.robotsCache.set(origin, null);
    this.sharedState.robotsFetchedAt.set(origin, Date.now());
    return null;
  }

  private observe(merged: FetchPolicyOptions, observation: HttpRequestObservation): void {
    if (!merged.onRequest) return;
    try {
      merged.onRequest(observation);
    } catch {
      // Observability must never break a fetch.
    }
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
    const customFetcher = merged.fetcher;
    const allowNonStandardPorts = Boolean(merged.allowNonStandardPorts);

    let currentUrl = validateUrl(targetUrl, merged.allowedHosts, allowNonStandardPorts);
    const initialRegDomain = getRegistrableDomain(currentUrl.hostname);
    const visitedUrls = new Set<string>([currentUrl.href]);

    for (let hop = 0; hop <= maxRedirects; hop++) {
      throwIfAborted(merged.signal, currentUrl.href);
      if (merged.maxRequests != null && this.metrics.requestsSent >= merged.maxRequests) {
        throw new TcgHttpError(
          "BUDGET_EXCEEDED",
          `HTTP request budget exhausted (${merged.maxRequests})`,
          currentUrl.href,
        );
      }
      if (merged.requestBudget && merged.requestBudget.remaining(currentUrl.href) === 0) {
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
        if (merged.requestBudget && !merged.requestBudget.tryConsume(currentUrl.href)) {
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
        let sent = false;
        const startedMs = Date.now();
        let obsStatus: number | null = null;
        let obsBytes = 0;
        let obsError: TcgHttpErrorCode | null = null;
        let obsRetryAfter: string | null = null;
        try {
          const pinnedAddress =
            !customFetcher || merged.dnsLookup
              ? await resolveAndValidatePinnedAddress(currentUrl, merged.dnsLookup ?? defaultDnsLookup, controller.signal)
              : null;
          this.metrics.requestsSent++;
          sent = true;
          const response = customFetcher
            ? await customFetcher(currentUrl.href, {
                redirect: "manual",
                signal: controller.signal,
                headers,
              })
            : await pinnedHttpsFetch(currentUrl, pinnedAddress!, headers, controller.signal);
          obsStatus = response.status;
          if (response.status === 429 || response.status === 503) obsRetryAfter = response.headers.get("retry-after");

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
              totalCountHeader: response.headers.get("x-wp-total"),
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
            let nextUrl: URL;
            try {
              nextUrl = new URL(location, currentUrl);
            } catch (cause) {
              throw new TcgHttpError("INVALID_URL", `Invalid redirect Location: ${location}`, currentUrl.href, response.status, null, cause);
            }
            const validatedNext = validateUrl(nextUrl.href, merged.allowedHosts, allowNonStandardPorts);
            const nextHost = normalizeHost(validatedNext.hostname);
            const sameRegistrable = getRegistrableDomain(validatedNext.hostname) === initialRegDomain;
            const hostAllowed =
              nextHost === host ||
              (merged.allowedHosts ? isAllowedHostname(validatedNext.hostname, merged.allowedHosts) : sameRegistrable || Boolean(merged.allowCrossHostRedirects));
            if (!hostAllowed) {
              throw new TcgHttpError(
                "DISALLOWED_HOST",
                `Cross-host redirect blocked (${currentUrl.hostname} -> ${validatedNext.hostname})`,
                currentUrl.href,
                response.status,
              );
            }
            if (visitedUrls.has(validatedNext.href)) {
              throw new TcgHttpError("REDIRECT_LOOP", `Redirect cycle detected (${validatedNext.href})`, currentUrl.href, response.status);
            }
            visitedUrls.add(validatedNext.href);
            currentUrl = validatedNext;
            continue;
          }

          const contentType = response.headers.get("content-type") ?? "";
          if (contentType) validateCharset(contentType, currentUrl.href);
          const { text: body, bytes } = await readStreamText(response, currentUrl.href, maxBytes);
          this.metrics.bytesDownloaded += bytes;
          obsBytes = bytes;

          if (isAntiBotChallenge(response.status, response.headers, body.slice(0, 4096))) {
            this.metrics.blockedErrors++;
            throw new TcgHttpError(
              "ANTI_BOT_BLOCKED",
              `Blocked by anti-bot challenge (HTTP ${response.status})`,
              currentUrl.href,
              response.status,
              response.headers.get("retry-after"),
              undefined,
              pickDiagnosticHeaders(response.headers),
            );
          }

          if (!response.ok) {
            const code = classifyHttpStatus(response.status);
            if (isAccessRestrictionError(code)) this.metrics.blockedErrors++;
            if (isTransientHttpError(code)) this.metrics.transientErrors++;
            const diagnosticHeaders = pickDiagnosticHeaders(response.headers);
            const retryAfterRaw = response.headers.get("retry-after");
            if (response.status === 429) {
              this.metrics.rateLimitedResponses++;
              this.lastRateLimit = {
                url: currentUrl.href,
                host,
                status: response.status,
                retryAfterRaw,
                retryAfterMs: parseRetryAfterMs(retryAfterRaw, Number.MAX_SAFE_INTEGER),
                headers: diagnosticHeaders,
                observedAt: new Date().toISOString(),
              };
            }
            throw new TcgHttpError(
              code,
              `HTTP ${response.status}: ${code}`,
              currentUrl.href,
              response.status,
              retryAfterRaw,
              undefined,
              diagnosticHeaders,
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
            totalCountHeader: response.headers.get("x-wp-total"),
            body,
          };
        } catch (cause) {
          this.metrics.failedRequests++;
          if (cause instanceof TcgHttpError) {
            obsError = cause.code;
            throw cause;
          }
          this.metrics.transientErrors++;
          const timedOut = controller.signal.aborted;
          obsError = timedOut ? "TIMEOUT" : "NETWORK";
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
          if (sent) {
            this.observe(merged, {
              url: currentUrl.href,
              host,
              status: obsStatus,
              errorCode: obsError,
              bytes: obsBytes,
              durationMs: Date.now() - startedMs,
              retryAfterRaw: obsRetryAfter,
              startedAt: new Date(startedMs).toISOString(),
            });
          }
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
        // A 429 without Retry-After is retried by the scheduler after a persisted pause, never
        // immediately: blind in-client retries tripled the request rate against throttled hosts.
        if (error.code === "RATE_LIMITED" && retryAfterMs === null) throw error;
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
    const parsed = validateUrl(targetUrl, merged.allowedHosts, Boolean(merged.allowNonStandardPorts));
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
