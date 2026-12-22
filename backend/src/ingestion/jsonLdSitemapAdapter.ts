import { extractJsonLd } from "../extractors/jsonLdExtractor.js";
import { extractStructuredOfferCandidates } from "../extractors/structuredOfferExtractor.js";
import {
  normalizeGenericCatalogProduct,
  normalizeShopifyProduct,
  parsePriceCents,
  type GenericCatalogVariantInput,
  type ShopifyProductInput,
} from "../normalizers/tcgNormalizer.js";
import type { TcgOffer } from "../types/tcgListing.js";
import { buildRetailerAllowedHosts } from "./platformDetector.js";
import type { RetailerDirectoryEntry } from "./retailerDirectory.js";
import type {
  PageEtagEntry,
  PaginationStatus,
  ShopifyIngestOptions,
  ShopifyPageResult,
} from "./shopifyAdapter.js";
import {
  PoliteHttpClient,
  TcgHttpError,
  isAccessRestrictionError,
  parseRetryAfterMs,
  type TcgHttpErrorCode,
} from "./tcgHttpClient.js";

function extractSitemapLocs(xml: string): string[] {
  const locs: string[] = [];
  for (const match of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const raw = match[1]?.replace(/&amp;/g, "&").trim();
    if (raw) locs.push(raw);
  }
  return locs;
}

function isLikelyProductUrl(urlString: string): boolean {
  try {
    const pathname = new URL(urlString).pathname.toLowerCase();
    if (
      pathname === "/" ||
      /\/(cart|checkout|account|login|register|blog|articles|pages|search|policies|wishlist|events?)\b/.test(pathname)
    ) {
      return false;
    }
    if (
      pathname.includes("/products/") ||
      pathname.includes("/product/") ||
      pathname.includes("/catalog/") ||
      /-sgl-/.test(pathname) ||
      pathname.split("/").filter(Boolean).length >= 2
    ) {
      return !/\.(jpg|jpeg|png|webp|gif|pdf|xml)$/i.test(pathname);
    }
    return pathname.split("/").filter(Boolean).length === 1 && pathname.length > 6;
  } catch {
    return false;
  }
}

function flattenJsonLdProducts(nodes: unknown[]): Array<Record<string, unknown>> {
  const found: Array<Record<string, unknown>> = [];
  const queue = [...nodes];
  while (queue.length > 0) {
    const node = queue.shift();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      queue.push(...node);
      continue;
    }
    const rec = node as Record<string, unknown>;
    if (Array.isArray(rec["@graph"])) {
      queue.push(...rec["@graph"]);
    }
    const rawType = rec["@type"];
    const types = Array.isArray(rawType) ? rawType : [rawType];
    if (types.some(t => typeof t === "string" && /^product$/i.test(t))) {
      found.push(rec);
    }
  }
  return found;
}

function parseAvailability(raw: unknown): boolean | null {
  if (typeof raw !== "string") return null;
  // Negative signals first, so "Not in stock" / "out of stock" never match the in-stock phrase.
  // "oos" only as a whole word.
  if (/OutOfStock|SoldOut|Discontinued|out of stock|not in stock|unavailable|\boos\b/i.test(raw)) return false;
  // PreOrder/BackOrder stay unknown (null): schema.org treats them as purchasable, and existing JSON-LD stores
  // must keep their current stock semantics.
  if (/InStock|LimitedAvailability|OnlineOnly|\bin stock\b|instock/i.test(raw)) return true;
  return null;
}

function mapJsonLdToOffers(
  productUrl: string,
  html: string,
  retailer: RetailerDirectoryEntry,
  fallbackCurrency: string | null,
  extractedAt: string,
): TcgOffer[] {
  const ldBlocks = extractJsonLd(html);
  const products = flattenJsonLdProducts(ldBlocks);
  const offers: TcgOffer[] = [];
  let sawAmbiguousAggregate = false;

  for (const prod of products) {
    const title = typeof prod.name === "string" ? prod.name.trim() : "";
    if (!title) continue;

    const declaredOffers = Array.isArray(prod.offers)
      ? prod.offers
      : prod.offers && typeof prod.offers === "object"
        ? [prod.offers]
        : [];
    // AggregateOffer summarises several offers. Its nested offers are used when present; a single-valued
    // aggregate (lowPrice == highPrice, or an explicit price) is one offer; a true price range is ambiguous and
    // is skipped, never priced at one end of the range.
    const rawOffers: unknown[] = [];
    for (const o of declaredOffers) {
      const rec = o as Record<string, unknown>;
      if (!rec || typeof rec !== "object" || !/AggregateOffer/i.test(String(rec["@type"] ?? ""))) {
        rawOffers.push(o);
        continue;
      }
      const nested = Array.isArray(rec.offers) ? rec.offers : rec.offers && typeof rec.offers === "object" ? [rec.offers] : [];
      if (nested.length > 0) {
        rawOffers.push(...nested.map(n => ({ priceCurrency: rec.priceCurrency, availability: rec.availability, ...(n as object) })));
        continue;
      }
      const low = parsePriceCents(rec.lowPrice);
      const high = parsePriceCents(rec.highPrice);
      const rangeIsSingle = low === undefined || high === undefined || low === high;
      if (rec.price !== undefined && parsePriceCents(rec.price) !== undefined && rangeIsSingle) {
        rawOffers.push(rec);
      } else if (rec.price === undefined && low !== undefined && low === high) {
        rawOffers.push({ ...rec, price: rec.lowPrice });
      } else {
        sawAmbiguousAggregate = true;
      }
    }
    const prodSku = typeof prod.sku === "string" ? prod.sku : null;
    const prodGtin =
      typeof prod.gtin13 === "string"
        ? prod.gtin13
        : typeof prod.gtin === "string"
          ? prod.gtin
          : null;
    const prodImage = Array.isArray(prod.image)
      ? typeof prod.image[0] === "string"
        ? prod.image[0]
        : null
      : typeof prod.image === "string"
        ? prod.image
        : null;

    const variants: GenericCatalogVariantInput[] = [];
    for (let idx = 0; idx < rawOffers.length; idx++) {
      const o = rawOffers[idx] as Record<string, unknown>;
      if (!o || typeof o !== "object") continue;
      const priceCents = parsePriceCents(o.price ?? (o.priceSpecification as Record<string, unknown> | undefined)?.price);
      if (priceCents === undefined) continue;
      const offerUrl = typeof o.url === "string" && /^https?:\/\//i.test(o.url) ? o.url : productUrl;
      const sku = typeof o.sku === "string" ? o.sku : prodSku;
      const variantId = sku ?? String(idx + 1);
      variants.push({
        externalVariantId: variantId,
        title: typeof o.name === "string" ? o.name : null,
        sku,
        barcode: prodGtin,
        priceCents,
        currency: typeof o.priceCurrency === "string" ? o.priceCurrency.toUpperCase() : fallbackCurrency,
        inStock: parseAvailability(o.availability),
        variantUrl: offerUrl,
        imageUrl: prodImage,
      });
    }

    if (variants.length === 0) continue;
    const productKey = new URL(productUrl).pathname.replace(/^\/+|\/+$/g, "") || title.toLowerCase();
    offers.push(
      ...normalizeGenericCatalogProduct({
        retailerSlug: retailer.slug,
        retailerName: retailer.name,
        offerKeyPrefix: "jsonld",
        externalProductId: prodSku ?? productKey,
        title,
        productUrl,
        bodyHtml: typeof prod.description === "string" ? prod.description : null,
        vendor:
          typeof prod.brand === "object" && prod.brand !== null && "name" in prod.brand
            ? String((prod.brand as { name: unknown }).name)
            : null,
        productType: typeof prod.category === "string" ? prod.category : null,
        fallbackCurrency,
        extractedAt,
        variants,
      }),
    );
  }

  if (offers.length > 0) return offers;
  // The page's JSON-LD declared a real price range: do not let Microdata/OpenGraph pick one price from it.
  if (sawAmbiguousAggregate) return [];

  // Fallback for storefronts (e.g., BigCommerce Stencil themes) that omit JSON-LD
  // but publish schema.org Microdata or OpenGraph product metadata.
  const structured = extractStructuredOfferCandidates(html);
  if (structured.length === 0) return [];

  const pathKey = new URL(productUrl).pathname.replace(/^\/+|\/+$/g, "") || "product";
  // A page can carry several Product scopes (the product plus "related products" cards). Only the page's own
  // product is kept: the scope whose URL is this page, else the first one; other scopes are kept only when they
  // share its SKU (variants of the same product). Related cards must never become variants of this product.
  const samePage = (u: string | null): boolean => {
    if (!u) return false;
    try {
      const a = new URL(u, productUrl), b = new URL(productUrl);
      return a.host === b.host && a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "");
    } catch {
      return false;
    }
  };
  const primary = structured.find(c => samePage(c.url)) ?? structured[0]!;
  const own = structured.filter(c => c === primary || samePage(c.url) || (c.sku !== null && c.sku === primary.sku));
  const variants: GenericCatalogVariantInput[] = [];
  for (let idx = 0; idx < own.length; idx++) {
    const c = own[idx]!;
    // Comma-decimal amounts ("12,50") are ambiguous with thousands separators; skip rather than misprice 100x.
    if (/^\s*\d{1,3},\d{1,2}\s*$/.test(c.priceRaw)) continue;
    const priceCents = parsePriceCents(c.priceRaw);
    if (priceCents === undefined || priceCents <= 0) continue;
    const offerUrl = c.url && /^https?:\/\//i.test(c.url) ? c.url : productUrl;
    variants.push({
      externalVariantId: c.sku ?? String(idx + 1),
      title: null,
      sku: c.sku,
      barcode: c.gtin,
      priceCents,
      currency: c.currency ?? fallbackCurrency,
      inStock: parseAvailability(c.availabilityRaw),
      variantUrl: offerUrl,
      imageUrl: c.imageUrl,
    });
  }
  if (variants.length === 0) return [];

  return normalizeGenericCatalogProduct({
    retailerSlug: retailer.slug,
    retailerName: retailer.name,
    // Same prefix and key scheme as the JSON-LD path (SKU, else URL path; variant SKU, else position), so a
    // page that switches between JSON-LD and Microdata/OpenGraph keeps its offer keys: no delist/re-insert churn.
    offerKeyPrefix: "jsonld",
    externalProductId: primary.sku ?? pathKey,
    title: primary.title,
    productUrl,
    fallbackCurrency,
    extractedAt,
    variants,
  });
}

/**
 * Reusable Sitemap + JSON-LD (or Shopify per-product JSON fallback) adapter.
 * Crawls bounded slices of product URLs from permitted sitemaps with resumable checkpoints.
 */
export class JsonLdSitemapAdapter {
  constructor(private readonly http: PoliteHttpClient) {}

  async ingestFeed(
    retailer: RetailerDirectoryEntry,
    options: ShopifyIngestOptions,
  ): Promise<ShopifyPageResult> {
    const allowedHosts = buildRetailerAllowedHosts(retailer);
    const maxUrls = Math.max(1, options.maxPages ?? 15);
    const startOffset = Math.max(0, (options.startPage ?? 1) - 1);
    const extractedAt = options.extractedAt ?? new Date().toISOString();
    const collectOffers = options.collectOffers !== false;

    const pageEtags: Record<string, PageEtagEntry> = { ...(options.existingPageEtags ?? {}) };
    const offersByKey = new Map<string, TcgOffer>();
    let pagesFetched = 0;
    let notModifiedPages = 0;
    let rawProductsCount = 0;
    let paginationStatus: PaginationStatus = "EMPTY";
    let errorMessage: string | null = null;
    let errorCode: TcgHttpErrorCode | null = null;
    let retryAfterMs: number | null = null;
    let blockedByAccessRestriction = false;
    let nextOffset = startOffset;

    try {
      // 1. Resolve product URLs from sitemap / sitemapindex (bounded to first 2 product sitemaps).
      const rootXml = await this.http.fetchText(options.endpointUrl, {
        allowedHosts,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      pagesFetched++;
      let candidateUrls: string[] = [];

      if (/<sitemapindex/i.test(rootXml.body)) {
        const subSitemaps = extractSitemapLocs(rootXml.body);
        const prioritized = [
          ...subSitemaps.filter(u => /product|catalog|item|card/i.test(u)),
          ...subSitemaps.filter(u => !/product|catalog|item|card/i.test(u)),
        ].slice(0, 2);

        for (const subUrl of prioritized) {
          if (options.signal?.aborted) break;
          try {
            const subXml = await this.http.fetchText(subUrl, {
              allowedHosts,
              ...(options.signal ? { signal: options.signal } : {}),
            });
            pagesFetched++;
            candidateUrls.push(...extractSitemapLocs(subXml.body));
          } catch {
            // Skip unreadable sub-sitemaps and continue with remaining URLs.
          }
        }
      } else {
        candidateUrls = extractSitemapLocs(rootXml.body);
      }

      const productUrls = [...new Set(candidateUrls.filter(isLikelyProductUrl))].sort();
      if (productUrls.length === 0) {
        return {
          endpointUrl: options.endpointUrl,
          effectivePageSize: maxUrls,
          pagesFetched,
          notModifiedPages: 0,
          rawProductsCount: 0,
          selectiveEnrichFetches: 0,
          repeatedPagesDetected: 0,
          usedContinuationToken: false,
          nextPage: 1,
          nextCursor: null,
          pageEtags,
          boundaryProductIds: [],
          paginationStatus: "EMPTY",
          errorMessage: "No product URLs found in sitemap",
          errorCode: null,
          retryAfterMs: null,
          blockedByAccessRestriction: false,
          offers: [],
        };
      }

      const slice = productUrls.slice(startOffset, startOffset + maxUrls);
      if (slice.length === 0) {
        paginationStatus = "EXHAUSTED";
      }

      for (let i = 0; i < slice.length; i++) {
        if (options.signal?.aborted) {
          paginationStatus = "INTERRUPTED";
          errorMessage = "Refresh aborted by shutdown signal";
          break;
        }
        const productUrl = slice[i]!;
        const indexNum = startOffset + i + 1;
        const hasMore = indexNum < productUrls.length;
        const sliceStatus = hasMore && i + 1 === slice.length ? "CAPPED" : "EXHAUSTED";
        const pageKey = `sitemap:${productUrl}`;
        const prevCache = pageEtags[pageKey];

        try {
          let productOffers: TcgOffer[] = [];
          const isShopifyProductPath = /\/products\/[^/?#]+$/i.test(new URL(productUrl).pathname);

          // Try fast Shopify single-product JSON if URL follows Shopify product structure.
          if (isShopifyProductPath) {
            try {
              const jsonUrl = `${productUrl.replace(/\/+$/, "")}.json`;
              const jsonRes = await this.http.fetchJsonConditional<{ product?: ShopifyProductInput }>(jsonUrl, {
                allowedHosts,
                ifNoneMatch: prevCache?.etag ?? null,
                ifModifiedSince: prevCache?.lastModified ?? null,
              });
              pagesFetched++;
              if (jsonRes.notModified) {
                notModifiedPages++;
                const cachedKeys = prevCache?.offerKeys ?? [];
                if (options.onPage) {
                  await options.onPage({
                    pageNumber: indexNum,
                    pageKey,
                    requestUrl: productUrl,
                    nextCursor: null,
                    notModified: true,
                    etag: jsonRes.doc.etag ?? prevCache?.etag ?? null,
                    lastModified: jsonRes.doc.lastModified ?? prevCache?.lastModified ?? null,
                    cachedOfferKeys: cachedKeys,
                    rawProductsCount: 0,
                    productIds: [],
                    repeatedPageDetected: false,
                    hasMorePages: startOffset + i + 1 < productUrls.length,
                    offers: [],
                  });
                }
                nextOffset = indexNum;
                paginationStatus = sliceStatus;
                continue;
              }
              if (jsonRes.data?.product) {
                productOffers = normalizeShopifyProduct(jsonRes.data.product, {
                  retailerSlug: retailer.slug,
                  retailerName: retailer.name,
                  baseUrl: new URL(productUrl).origin,
                  currency: options.currency,
                  extractedAt,
                });
              }
            } catch {
              // Fall back cleanly to HTML JSON-LD extraction below.
            }
          }

          let etag: string | null = null;
          let lastModified: string | null = null;
          if (productOffers.length === 0) {
            const doc = await this.http.fetchText(productUrl, {
              allowedHosts,
              ifNoneMatch: prevCache?.etag ?? null,
              ifModifiedSince: prevCache?.lastModified ?? null,
            });
            pagesFetched++;
            etag = doc.etag;
            lastModified = doc.lastModified;
            if (doc.notModified) {
              notModifiedPages++;
              const cachedKeys = prevCache?.offerKeys ?? [];
              if (options.onPage) {
                await options.onPage({
                  pageNumber: indexNum,
                  pageKey,
                  requestUrl: productUrl,
                  nextCursor: null,
                  notModified: true,
                  etag: etag ?? prevCache?.etag ?? null,
                  lastModified: lastModified ?? prevCache?.lastModified ?? null,
                  cachedOfferKeys: cachedKeys,
                  rawProductsCount: 0,
                  productIds: [],
                  repeatedPageDetected: false,
                  hasMorePages: startOffset + i + 1 < productUrls.length,
                  offers: [],
                });
              }
              nextOffset = indexNum;
              paginationStatus = sliceStatus;
              continue;
            }
            productOffers = mapJsonLdToOffers(productUrl, doc.body, retailer, options.currency, extractedAt);
          }

          rawProductsCount++;
          pageEtags[pageKey] = {
            etag,
            lastModified,
            isLastPage: !hasMore,
            offerKeys: productOffers.map(o => o.offerKey),
          };

          if (options.onPage && productOffers.length > 0) {
            await options.onPage({
              pageNumber: indexNum,
              pageKey,
              requestUrl: productUrl,
              nextCursor: null,
              notModified: false,
              etag,
              lastModified,
              cachedOfferKeys: productOffers.map(o => o.offerKey),
              rawProductsCount: 1,
              productIds: [productUrl],
              repeatedPageDetected: false,
              hasMorePages: hasMore,
              offers: productOffers,
            });
          }

          if (collectOffers) {
            for (const o of productOffers) offersByKey.set(o.offerKey, o);
          }
          nextOffset = indexNum;
          paginationStatus = sliceStatus;
        } catch (error) {
          if (error instanceof TcgHttpError) {
            if (error.code === "NOT_FOUND" || error.status === 410) {
              delete pageEtags[pageKey];
              nextOffset = indexNum;
              paginationStatus = sliceStatus;
              continue;
            }
            errorCode = error.code;
            retryAfterMs = parseRetryAfterMs(error.retryAfter, Number.MAX_SAFE_INTEGER);
            if (isAccessRestrictionError(error.code)) {
              blockedByAccessRestriction = true;
            }
          }
          paginationStatus = "INTERRUPTED";
          errorMessage = error instanceof Error ? error.message : String(error);
          break;
        }
      }
    } catch (error) {
      if (error instanceof TcgHttpError) {
        errorCode = error.code;
        retryAfterMs = parseRetryAfterMs(error.retryAfter, Number.MAX_SAFE_INTEGER);
        if (isAccessRestrictionError(error.code)) {
          blockedByAccessRestriction = true;
        }
      }
      paginationStatus = "INTERRUPTED";
      errorMessage = error instanceof Error ? error.message : String(error);
    }

    return {
      endpointUrl: options.endpointUrl,
      effectivePageSize: maxUrls,
      pagesFetched,
      notModifiedPages,
      rawProductsCount,
      selectiveEnrichFetches: 0,
      repeatedPagesDetected: 0,
      usedContinuationToken: false,
      nextPage: nextOffset + 1,
      nextCursor: null,
      pageEtags,
      boundaryProductIds: [],
      paginationStatus,
      errorMessage,
      errorCode,
      retryAfterMs,
      blockedByAccessRestriction,
      offers: [...offersByKey.values()],
    };
  }
}
