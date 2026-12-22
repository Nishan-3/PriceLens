import { detectPlatformFromHints } from "./platformDetector.js";
import { RequestBudget, TcgHttpError, type FetchPolicyOptions, type FetchedDocument } from "./tcgHttpClient.js";

/**
 * Bounded, read-only verification of a candidate retailer's public catalog.
 *
 * At most `maxRequestsPerCandidate` requests per candidate (default 3, robots.txt included; the client
 * fetches robots.txt before the first allowed URL). No retries. robots.txt is always respected, and a
 * disallowed path is never worked around through another endpoint. A rate-limit or anti-bot response
 * halts the whole run, because the verifier shares an egress IP with production refresh.
 *
 * Two probe plans:
 *  - SHOPIFY hint:   /meta.json (country, currency) then /products.json?limit=1.
 *  - any other hint: the home page (platform markers) then ONE catalog probe for the detected platform:
 *                    Shopify /products.json?limit=1 or the WooCommerce Store API ?per_page=1.
 *                    Other platforms get no further request; they are classified, not adapted.
 * Only the Shopify meta.json path can establish the store country; for every other platform the
 * country must come from documented evidence, so those results are never QUALIFIED automatically.
 * Nothing is written anywhere; the result is a classification with evidence, never an inferred attribute.
 */

export interface CandidateInput {
  domain: string;
  name: string;
  source: string;
  /** SHOPIFY selects the meta.json plan; anything else (or nothing) detects the platform first. */
  platformHint?: string;
}

export type CandidateStatus =
  | "QUALIFIED_US_SHOPIFY_PUBLIC"   // US + USD (meta.json) + public products.json with a TCG signal
  | "PUBLIC_CATALOG_NEEDS_REVIEW"   // public Shopify catalog, but country, currency or TCG evidence missing or non-US
  | "ADAPTER_FIT_NEEDS_REVIEW"      // public catalog an existing adapter can read (e.g. WooCommerce Store API); country from documented evidence only
  | "UNSUPPORTED_PLATFORM"          // platform detected, no permitted adapter (CrystalCommerce, TCGplayer Pro, Square Online, Lightspeed, ...)
  | "ROBOTS_DISALLOWED"
  | "ACCESS_RESTRICTED"             // 401/403: needs merchant authorization
  | "NO_PUBLIC_SHOPIFY_CATALOG"     // 404 or non-JSON catalog endpoint: other platform or private
  | "REDIRECTS_TO_CANONICAL_HOST"   // the host redirected (e.g. bare -> www) and the 3-request budget ran out: re-run with the canonical host
  | "UNREACHABLE"
  | "INVALID_DOMAIN";

export type AdapterFit = "SHOPIFY_PRODUCTS_JSON" | "WOOCOMMERCE_STORE_API" | "NONE" | null;

export interface CandidateResult {
  domain: string;
  name: string;
  source: string;
  status: CandidateStatus;
  platform: string | null;
  adapterFit: AdapterFit;
  country: string | null;
  currency: string | null;
  city: string | null;
  sampleProductTitle: string | null;
  samplePriceCents: number | null;
  /** Catalog size the platform reports (WooCommerce X-WP-Total); null when not reported. */
  catalogSizeReported: number | null;
  /** Requests one full catalog pass would need at the platform's maximum page size; null when unknown. */
  estimatedRequestsPerPass: number | null;
  tcgSignal: boolean;
  structuredDataOnHome: boolean;
  requestsUsed: number;
  evidence: string[];
}

export interface TextFetcher {
  fetchText(url: string, options?: FetchPolicyOptions): Promise<FetchedDocument>;
}

const TCG_PATTERN =
  /\b(magic|mtg|pok[eé]mon|yu-?gi-?oh|lorcana|one piece|flesh and blood|digimon|star wars unlimited|sorcery|weiss|cardfight|riftbound|booster|singles?|tcg|ccg|trading card)\b/i;

/** Halts the verification run (shared egress IP). */
export class VerificationHalt extends Error {
  constructor(readonly domain: string, readonly code: string) {
    super(`Halted at ${domain}: ${code}`);
  }
}

export function normalizeCandidateDomain(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(trimmed)) return null;
  // "www." is kept: it is often the canonical host, and stripping it turns every probe into a redirect.
  return trimmed;
}

function parseJson(doc: FetchedDocument): unknown {
  if (!/json/i.test(doc.contentType) && !/^\s*[{[]/.test(doc.body)) return null;
  try {
    return JSON.parse(doc.body);
  } catch {
    return null;
  }
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function textOf(values: unknown[]): string {
  return values
    .flatMap(v => (Array.isArray(v) ? v : [v]))
    .map(v => (typeof v === "string" ? v : v && typeof v === "object" && "name" in v ? String((v as { name: unknown }).name) : ""))
    .join(" ");
}

/** Statuses that end probing for this candidate (anything else lets the next probe run). */
type Terminal = CandidateStatus | null;

export async function verifyCandidate(
  http: TextFetcher,
  input: CandidateInput,
  opts: { maxRequestsPerCandidate?: number; minHostDelayMs?: number } = {},
): Promise<CandidateResult> {
  const result: CandidateResult = {
    domain: input.domain,
    name: input.name,
    source: input.source,
    status: "UNREACHABLE",
    platform: null,
    adapterFit: null,
    country: null,
    currency: null,
    city: null,
    sampleProductTitle: null,
    samplePriceCents: null,
    catalogSizeReported: null,
    estimatedRequestsPerPass: null,
    tcgSignal: false,
    structuredDataOnHome: false,
    requestsUsed: 0,
    evidence: [],
  };
  const domain = normalizeCandidateDomain(input.domain);
  if (!domain) {
    result.status = "INVALID_DOMAIN";
    result.evidence.push(`invalid domain: ${input.domain}`);
    return result;
  }
  result.domain = domain;
  const budget = new RequestBudget(opts.maxRequestsPerCandidate ?? 3);
  const redirects: string[] = [];
  const fetchOpts: FetchPolicyOptions = {
    requestBudget: budget,
    maxRetries: 0,
    respectRobots: true,
    minHostDelayMs: opts.minHostDelayMs ?? 2_000,
    maxBytes: 1024 * 1024,
    allowCrossHostRedirects: false,
    onRequest: obs => {
      if (obs.status !== null && obs.status >= 300 && obs.status < 400) redirects.push(`${obs.status} ${obs.url}`);
    },
  };
  const origin = `https://${domain}`;
  const done = (status: CandidateStatus): CandidateResult => {
    if (status === "UNREACHABLE" && redirects.length > 0 && budget.used >= (budget.maxRequests ?? Infinity)) {
      result.evidence.push(`redirects observed: ${redirects.join(", ")}`);
      status = "REDIRECTS_TO_CANONICAL_HOST";
    }
    result.status = status;
    result.requestsUsed = budget.used;
    return result;
  };

  /** Maps a fetch error to a terminal status; null means "not found here", so the caller decides. */
  const classifyError = (err: unknown, what: string): Terminal => {
    if (!(err instanceof TcgHttpError)) {
      result.evidence.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
      return "UNREACHABLE";
    }
    result.evidence.push(`${what}: ${err.code}${err.status ? ` ${err.status}` : ""}`);
    switch (err.code) {
      case "RATE_LIMITED":
      case "ANTI_BOT_BLOCKED":
        throw new VerificationHalt(domain, err.code);
      case "ROBOTS_DISALLOWED":
        return "ROBOTS_DISALLOWED";
      case "UNAUTHORIZED":
      case "FORBIDDEN":
        return "ACCESS_RESTRICTED";
      case "NOT_FOUND":
      case "CONTENT_TYPE":
        return null;
      default:
        return "UNREACHABLE";
    }
  };

  const probeShopifyProducts = async (): Promise<CandidateResult> => {
    try {
      const doc = await http.fetchText(`${origin}/products.json?limit=1`, fetchOpts);
      const body = parseJson(doc) as { products?: Array<Record<string, unknown>> } | null;
      const products = body && Array.isArray(body.products) ? body.products : null;
      if (!products) {
        result.evidence.push("products.json: not a Shopify product list");
        return done("NO_PUBLIC_SHOPIFY_CATALOG");
      }
      const p = products[0];
      result.platform = "SHOPIFY";
      result.adapterFit = "SHOPIFY_PRODUCTS_JSON";
      result.sampleProductTitle = p ? str(p.title) : null;
      result.tcgSignal = TCG_PATTERN.test(p ? textOf([p.title, p.product_type, p.vendor, p.tags]) : "") || TCG_PATTERN.test(input.name);
      result.evidence.push(`products.json: ${products.length} product(s); tcgSignal=${result.tcgSignal}`);
      return done(
        result.country === "US" && result.currency === "USD" && result.tcgSignal && products.length > 0
          ? "QUALIFIED_US_SHOPIFY_PUBLIC"
          : "PUBLIC_CATALOG_NEEDS_REVIEW",
      );
    } catch (err) {
      return done(classifyError(err, "products.json") ?? "NO_PUBLIC_SHOPIFY_CATALOG");
    }
  };

  // Plan A: Shopify hint -> meta.json (country) + products.json.
  if ((input.platformHint ?? "").toUpperCase() === "SHOPIFY") {
    try {
      const doc = await http.fetchText(`${origin}/meta.json`, fetchOpts);
      const meta = parseJson(doc) as Record<string, unknown> | null;
      if (meta && typeof meta === "object") {
        result.country = str(meta.country)?.toUpperCase() ?? null;
        result.currency = str(meta.currency)?.toUpperCase() ?? null;
        result.city = str(meta.city);
        result.evidence.push(`meta.json: country=${result.country ?? "?"} currency=${result.currency ?? "?"} city=${result.city ?? "?"}`);
      } else {
        result.evidence.push("meta.json: not JSON");
      }
    } catch (err) {
      // Any failure other than "not found" ends the candidate: going on to products.json would re-request a
      // robots.txt that just failed (failed robots fetches are not cached), which amounts to a retry.
      const s = classifyError(err, "meta.json");
      if (s) return done(s);
    }
    return probeShopifyProducts();
  }

  // Plan B: home page -> platform markers -> one catalog probe for an adapter we already have.
  let home: FetchedDocument;
  try {
    home = await http.fetchText(`${origin}/`, fetchOpts);
  } catch (err) {
    return done(classifyError(err, "home") ?? "UNREACHABLE");
  }
  const detected = detectPlatformFromHints(home.finalUrl, home.body);
  result.platform = detected.detail;
  result.structuredDataOnHome =
    /application\/ld\+json/i.test(home.body) || /itemtype=["']https?:\/\/schema\.org\/(Product|Offer)/i.test(home.body);
  result.tcgSignal = TCG_PATTERN.test(input.name) || TCG_PATTERN.test(home.body.slice(0, 200_000));
  result.evidence.push(`home: platform=${detected.detail} structuredData=${result.structuredDataOnHome} tcgSignal=${result.tcgSignal}`);

  if (detected.platform === "SHOPIFY") return probeShopifyProducts();

  if (detected.platform === "WOOCOMMERCE") {
    try {
      const doc = await http.fetchText(`${origin}/wp-json/wc/store/v1/products?per_page=1`, fetchOpts);
      const list = parseJson(doc);
      if (!Array.isArray(list)) {
        result.evidence.push("wc store api: not a product list");
        result.adapterFit = "NONE";
        return done("NO_PUBLIC_SHOPIFY_CATALOG");
      }
      const p = (list[0] ?? null) as Record<string, unknown> | null;
      const prices = (p?.prices ?? null) as Record<string, unknown> | null;
      result.adapterFit = "WOOCOMMERCE_STORE_API";
      result.currency = str(prices?.currency_code)?.toUpperCase() ?? null;
      result.sampleProductTitle = p ? str(p.name) : null;
      const minor = Number(prices?.price);
      const unit = typeof prices?.currency_minor_unit === "number" ? prices.currency_minor_unit : 2;
      result.samplePriceCents = Number.isSafeInteger(minor) && minor >= 0 ? Math.round(minor * 10 ** (2 - unit)) : null;
      if (p) result.tcgSignal = result.tcgSignal || TCG_PATTERN.test(textOf([p.name, p.categories, p.tags]));
      const total = Number(doc.totalCountHeader ?? NaN);
      if (Number.isSafeInteger(total) && total >= 0) {
        result.catalogSizeReported = total;
        result.estimatedRequestsPerPass = Math.max(1, Math.ceil(total / 100)); // Store API per_page maximum is 100
      }
      result.evidence.push(
        `wc store api: ${list.length} product(s); currency=${result.currency ?? "?"}; reported catalog=${result.catalogSizeReported ?? "?"}`,
      );
      return done("ADAPTER_FIT_NEEDS_REVIEW");
    } catch (err) {
      result.adapterFit = "NONE";
      return done(classifyError(err, "wc store api") ?? "NO_PUBLIC_SHOPIFY_CATALOG");
    }
  }

  result.adapterFit = "NONE";
  return done(detected.platform === "UNKNOWN" ? "NO_PUBLIC_SHOPIFY_CATALOG" : "UNSUPPORTED_PLATFORM");
}

/** Verifies candidates one at a time; stops the whole run on the first rate-limit/anti-bot signal. */
export async function verifyCandidates(
  http: TextFetcher,
  inputs: CandidateInput[],
  opts: { maxRequestsPerCandidate?: number; minHostDelayMs?: number } = {},
): Promise<{ results: CandidateResult[]; halted: { domain: string; code: string } | null }> {
  const results: CandidateResult[] = [];
  for (const input of inputs) {
    try {
      results.push(await verifyCandidate(http, input, opts));
    } catch (err) {
      if (err instanceof VerificationHalt) return { results, halted: { domain: err.domain, code: err.code } };
      throw err;
    }
  }
  return { results, halted: null };
}
