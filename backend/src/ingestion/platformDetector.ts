import type { RetailerDirectoryEntry } from "./retailerDirectory.js";
import { PoliteHttpClient, TcgHttpError } from "./tcgHttpClient.js";

export type PlatformType =
  | "SHOPIFY"
  | "BIGCOMMERCE"
  | "WOOCOMMERCE"
  | "CRYSTALCOMMERCE"
  | "JSON_LD_SITEMAP"
  | "NEXTJS_CUSTOM"
  | "WIX"
  | "SQUARESPACE"
  | "CUSTOM"
  | "UNKNOWN";

export type DiscoveryStatus =
  | "SHOPIFY_INDEXABLE"
  | "ADAPTER_INDEXABLE"
  | "BLOCKED"
  | "NEEDS_NEW_ADAPTER"
  | "UNREACHABLE_OR_ERROR";

export function isIndexableDiscoveryStatus(status: string): boolean {
  return status === "SHOPIFY_INDEXABLE" || status === "ADAPTER_INDEXABLE";
}

export interface PlatformVerificationResult {
  retailer: RetailerDirectoryEntry;
  platform: PlatformType;
  status: DiscoveryStatus;
  discoveryEndpoint: string | null;
  currency: string | null;
  detectedFramework?: string;
  sitemaps?: string[];
  reason: string;
}

function normalizeHost(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
}

function toHttpsOrigin(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  return `https://${parsed.host}`;
}

export function buildRetailerAllowedHosts(entry: RetailerDirectoryEntry): Set<string> {
  const hosts = new Set<string>();
  for (const url of [entry.homepageUrl, entry.catalogUrl, entry.exactProductUrl, entry.feedUrl]) {
    if (!url) continue;
    try {
      hosts.add(normalizeHost(url));
    } catch {
      // Ignore malformed URLs during host set construction.
    }
  }
  return hosts;
}

function buildCollectionProductsJson(catalogUrl: string | null): string | null {
  if (!catalogUrl) return null;
  try {
    const parsed = new URL(catalogUrl);
    const match = parsed.pathname.match(/^(\/collections\/[^/]+)/i);
    if (!match?.[1]) return null;
    return `${toHttpsOrigin(catalogUrl)}${match[1]}/products.json?limit=5`;
  } catch {
    return null;
  }
}

export function detectPlatformFromHints(url: string, html: string): { platform: PlatformType; detail: string } {
  if (/\.crystalcommerce\.com/i.test(url) || /crystalcommerce/i.test(html)) {
    return { platform: "CRYSTALCOMMERCE", detail: "CRYSTALCOMMERCE" };
  }
  if (/cdn\.shopify\.com|Shopify\.shop|shopify-section/i.test(html)) {
    return { platform: "SHOPIFY", detail: "SHOPIFY" };
  }
  if (/woocommerce|wp-content\/plugins\/woocommerce/i.test(html)) {
    return { platform: "WOOCOMMERCE", detail: "WOOCOMMERCE" };
  }
  if (/bigcommerce|bc-sf-|stencil-utils|\/__socialshop\//i.test(html)) {
    return { platform: "BIGCOMMERCE", detail: "BIGCOMMERCE" };
  }
  if (/tcgplayerpro\.com/i.test(url) || /tcgplayerpro/i.test(html)) {
    return { platform: "CUSTOM", detail: "TCGPLAYER_PRO" };
  }
  if (/wixstatic\.com/i.test(html)) {
    return { platform: "WIX", detail: "WIX" };
  }
  if (/squarespace\.com|static1\.squarespace/i.test(html)) {
    return { platform: "SQUARESPACE", detail: "SQUARESPACE" };
  }
  // Detected so they are classified, not adapted: no adapter exists for these storefronts.
  if (/editmysite\.com|square\.site|squareup\.com\/online|data-square-online/i.test(html)) {
    return { platform: "CUSTOM", detail: "SQUARE_ONLINE" };
  }
  if (/webshopapp\.com|lightspeed(hq)?\.(com|app)|ecom\.lightspeed/i.test(html)) {
    return { platform: "CUSTOM", detail: "LIGHTSPEED" };
  }
  if (/\/_next\/static\//i.test(html)) {
    return { platform: "NEXTJS_CUSTOM", detail: "NEXTJS_CUSTOM" };
  }
  return { platform: "UNKNOWN", detail: "UNKNOWN" };
}

function detectCurrencyFromHtml(html: string): string | null {
  const match =
    html.match(/"currency"\s*:\s*"([A-Z]{3})"/i) ??
    html.match(/Shopify\.currency\s*=\s*\{[^}]*"active"\s*:\s*"([A-Z]{3})"/i) ??
    html.match(/property=["']og:price:currency["'][^>]*content=["']([A-Z]{3})["']/i);
  return match?.[1] ? match[1].toUpperCase() : null;
}

function isShopifyProductsPayload(data: unknown): data is { products: unknown[] } {
  return typeof data === "object" && data !== null && "products" in data && Array.isArray((data as { products: unknown }).products);
}

export async function verifyStorePlatform(
  entry: RetailerDirectoryEntry,
  http: PoliteHttpClient,
): Promise<PlatformVerificationResult> {
  const allowedHosts = buildRetailerAllowedHosts(entry);
  const homeOrigin = toHttpsOrigin(entry.homepageUrl);
  const catalogOrigin = entry.catalogUrl ? toHttpsOrigin(entry.catalogUrl) : null;

  const candidateJsonEndpoints: string[] = [];
  if (entry.feedUrl && entry.feedUrl.endsWith(".json")) {
    const feedHttps = entry.feedUrl.replace(/^http:\/\//i, "https://");
    candidateJsonEndpoints.push(`${feedHttps}${feedHttps.includes("?") ? "&" : "?"}limit=5`);
  }
  const collectionJson = buildCollectionProductsJson(entry.catalogUrl);
  if (collectionJson && !candidateJsonEndpoints.includes(collectionJson)) {
    candidateJsonEndpoints.push(collectionJson);
  }
  if (catalogOrigin && catalogOrigin !== homeOrigin) {
    const catalogRootJson = `${catalogOrigin}/products.json?limit=5`;
    if (!candidateJsonEndpoints.includes(catalogRootJson)) {
      candidateJsonEndpoints.push(catalogRootJson);
    }
  }
  const rootProductsJson = `${homeOrigin}/products.json?limit=5`;
  if (!candidateJsonEndpoints.includes(rootProductsJson)) {
    candidateJsonEndpoints.push(rootProductsJson);
  }

  let currency: string | null = null;
  for (const metaOrigin of catalogOrigin && catalogOrigin !== homeOrigin ? [catalogOrigin, homeOrigin] : [homeOrigin]) {
    try {
      const meta = await http.fetchJson<{ currency?: unknown }>(`${metaOrigin}/meta.json`, { allowedHosts });
      if (typeof meta.data?.currency === "string" && /^[A-Z]{3}$/.test(meta.data.currency)) {
        currency = meta.data.currency;
        break;
      }
    } catch (error) {
      if (error instanceof TcgHttpError && error.code === "ANTI_BOT_BLOCKED") {
        return {
          retailer: entry,
          platform: "UNKNOWN",
          status: "BLOCKED",
          discoveryEndpoint: null,
          currency: null,
          reason: error.message,
        };
      }
    }
  }

  let emptyShopifyEndpoint: string | null = null;
  for (const endpoint of candidateJsonEndpoints) {
    try {
      const { data } = await http.fetchJson(endpoint, { allowedHosts });
      if (isShopifyProductsPayload(data)) {
        const cleanEndpoint = endpoint.replace(/[?&]limit=5$/, "");
        if (data.products.length > 0) {
          return {
            retailer: entry,
            platform: "SHOPIFY",
            status: "SHOPIFY_INDEXABLE",
            discoveryEndpoint: cleanEndpoint,
            currency,
            reason: `Confirmed Shopify JSON feed at ${cleanEndpoint}`,
          };
        }
        emptyShopifyEndpoint ??= cleanEndpoint;
      }
    } catch (error) {
      if (error instanceof TcgHttpError) {
        if (error.code === "BUDGET_EXCEEDED") throw error;
        if (error.code === "ANTI_BOT_BLOCKED" || error.code === "ROBOTS_DISALLOWED" || error.code === "FORBIDDEN" || error.code === "RATE_LIMITED") {
          return {
            retailer: entry,
            platform: "UNKNOWN",
            status: "BLOCKED",
            discoveryEndpoint: null,
            currency,
            reason: `${error.code}: ${error.message}`,
          };
        }
        if (error.code === "TIMEOUT" || error.code === "NETWORK") {
          return {
            retailer: entry,
            platform: "UNKNOWN",
            status: "UNREACHABLE_OR_ERROR",
            discoveryEndpoint: null,
            currency,
            reason: error.message,
          };
        }
      }
    }
  }

  if (emptyShopifyEndpoint) {
    return {
      retailer: entry,
      platform: "SHOPIFY",
      status: "SHOPIFY_INDEXABLE",
      discoveryEndpoint: emptyShopifyEndpoint,
      currency,
      reason: `Confirmed Shopify JSON feed at ${emptyShopifyEndpoint} (0 items)`,
    };
  }

  const rawProbeUrl = entry.exactProductUrl ?? entry.catalogUrl ?? entry.homepageUrl;
  const htmlProbeUrl = rawProbeUrl.replace(/^http:\/\//i, "https://");
  try {
    const doc = await http.fetchText(htmlProbeUrl, { allowedHosts });
    const finalOrigin = new URL(doc.finalUrl).origin;
    const detected = detectPlatformFromHints(doc.finalUrl, doc.body);
    const sitemaps = http.getCachedSitemaps(finalOrigin);
    currency ??= detectCurrencyFromHtml(doc.body);

    // 1. If homepage redirected within the same registrable domain (e.g. tcg.goodgames.com.au -> www.goodgames.com.au),
    //    check whether that canonical origin serves Shopify's public products.json feed.
    if (finalOrigin !== homeOrigin && finalOrigin !== catalogOrigin) {
      try {
        const redirectProductsUrl = `${finalOrigin}/products.json?limit=5`;
        const { data: redirData } = await http.fetchJson(redirectProductsUrl, { allowedHosts });
        if (isShopifyProductsPayload(redirData)) {
          const cleanEndpoint = `${finalOrigin}/products.json`;
          return {
            retailer: entry,
            platform: "SHOPIFY",
            status: "SHOPIFY_INDEXABLE",
            discoveryEndpoint: cleanEndpoint,
            currency,
            detectedFramework: "SHOPIFY",
            sitemaps,
            reason: `Confirmed Shopify JSON feed after subdomain redirect at ${cleanEndpoint}`,
          };
        }
      } catch {
        // Continue to non-Shopify adapter checks cleanly.
      }
    }

    // 2. Probe WooCommerce Store API when WordPress/WooCommerce markers are present.
    if (detected.platform === "WOOCOMMERCE" || /wp-content|wp-json/i.test(doc.body)) {
      try {
        const wcUrl = `${finalOrigin}/wp-json/wc/store/v1/products?per_page=1`;
        const { data: wcData } = await http.fetchJson(wcUrl, { allowedHosts });
        if (Array.isArray(wcData)) {
          return {
            retailer: entry,
            platform: "WOOCOMMERCE",
            status: "ADAPTER_INDEXABLE",
            discoveryEndpoint: `${finalOrigin}/wp-json/wc/store/v1/products`,
            currency,
            detectedFramework: "WOOCOMMERCE_STORE_API",
            sitemaps,
            reason: `Confirmed WooCommerce Store API at ${finalOrigin}/wp-json/wc/store/v1/products`,
          };
        }
      } catch {
        // Fall through to sitemap/JSON-LD check.
      }
    }

    // 3. Probe permitted Sitemap + JSON-LD / Shopify-product-JSON adapter when sitemap exists.
    const candidateSitemaps = sitemaps.length > 0
      ? sitemaps
      : detected.platform === "BIGCOMMERCE"
        ? [`${finalOrigin}/xmlsitemap.php`]
        : detected.platform === "SHOPIFY" || detected.platform === "CRYSTALCOMMERCE" || detected.platform === "WIX" || detected.platform === "SQUARESPACE" || detected.platform === "NEXTJS_CUSTOM"
          ? [`${finalOrigin}/sitemap.xml`]
          : [];
    const hasJsonLd = /application\/ld\+json/i.test(doc.body);
    if (candidateSitemaps.length > 0 && (hasJsonLd || detected.platform === "BIGCOMMERCE" || detected.platform === "SHOPIFY" || detected.platform === "CRYSTALCOMMERCE" || detected.platform === "WIX" || detected.platform === "SQUARESPACE")) {
      for (const smUrl of candidateSitemaps.slice(0, 1)) {
        try {
          const smDoc = await http.fetchText(smUrl, { allowedHosts });
          if (/<(?:urlset|sitemapindex)\b/i.test(smDoc.body)) {
            return {
              retailer: entry,
              platform: detected.platform === "UNKNOWN" ? "JSON_LD_SITEMAP" : detected.platform,
              status: "ADAPTER_INDEXABLE",
              discoveryEndpoint: smDoc.finalUrl,
              currency,
              detectedFramework: `${detected.detail}_SITEMAP`,
              sitemaps: candidateSitemaps,
              reason: `Confirmed ${detected.detail} sitemap feed (${smDoc.finalUrl}) for JSON-LD / structured extraction`,
            };
          }
        } catch {
          // Sitemap blocked or unavailable; fall through cleanly to NEEDS_NEW_ADAPTER / BLOCKED.
        }
      }
    }

    return {
      retailer: entry,
      platform: detected.platform,
      status: "NEEDS_NEW_ADAPTER",
      discoveryEndpoint: null,
      currency,
      detectedFramework: detected.detail,
      sitemaps,
      reason: detected.platform === "SHOPIFY"
        ? "Shopify storefront detected, but public products.json feed unavailable"
        : `Detected ${detected.detail} storefront (${doc.finalUrl}) — requires dedicated adapter`,
    };
  } catch (error) {
    const fallbackSitemaps = http.getCachedSitemaps(homeOrigin);
    if (error instanceof TcgHttpError) {
      if (error.code === "BUDGET_EXCEEDED") throw error;
      const blocked = error.code === "ANTI_BOT_BLOCKED" || error.code === "ROBOTS_DISALLOWED" || error.code === "FORBIDDEN" || error.code === "RATE_LIMITED";
      return {
        retailer: entry,
        platform: "UNKNOWN",
        status: blocked ? "BLOCKED" : "UNREACHABLE_OR_ERROR",
        discoveryEndpoint: null,
        currency,
        sitemaps: fallbackSitemaps,
        reason: error.message,
      };
    }
    return {
      retailer: entry,
      platform: "UNKNOWN",
      status: "UNREACHABLE_OR_ERROR",
      discoveryEndpoint: null,
      currency,
      sitemaps: fallbackSitemaps,
      reason: error instanceof Error ? error.message : "Unknown verification error",
    };
  }
}
