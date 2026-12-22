import {
  normalizeShopifyProduct,
  type ShopifyProductInput,
} from "../normalizers/tcgNormalizer.js";
import type { TcgOffer } from "../types/tcgListing.js";
import { buildRetailerAllowedHosts } from "./platformDetector.js";
import type { RetailerDirectoryEntry } from "./retailerDirectory.js";
import {
  PoliteHttpClient,
  TcgHttpError,
  isAccessRestrictionError,
  parseRetryAfterMs,
  type TcgHttpErrorCode,
} from "./tcgHttpClient.js";

/** Page size the adapter falls back to after a server rejects a full page; the only learned page size. */
/**
 * Shopify's storefront products.json rejects page-number requests past its 25,000th product
 * (HTTP 400). Cursor (page_info) pagination is not subject to this depth limit.
 */
export const SHOPIFY_PAGINATION_DEPTH_LIMIT = 25_000;

/** Last page number whose products all lie inside the accessible depth at this page size. */
export function shopifyLastAccessiblePage(pageSize: number): number {
  return Math.max(1, Math.floor(SHOPIFY_PAGINATION_DEPTH_LIMIT / Math.max(1, Math.floor(pageSize))));
}

/** True when a page-number position lies beyond the accessible depth at its own page size. */
export function isBeyondShopifyDepthLimit(nextPage: number, pageSize: number): boolean {
  return nextPage > shopifyLastAccessiblePage(pageSize);
}

export const SHOPIFY_STEP_DOWN_PAGE_SIZE = 100;

/**
 * Page sizes tried, in order, after a response exceeds the HTTP client's byte limit. Each size
 * divides the one before it, so a numbered-page position maps exactly onto the smaller size: no
 * product is skipped and none is fetched twice. The last entry is the smallest size attempted.
 */
export const RESPONSE_SIZE_PAGE_LADDER: readonly number[] = [250, 125, 25, 5];
export const MIN_RESPONSE_PAGE_SIZE = RESPONSE_SIZE_PAGE_LADDER[RESPONSE_SIZE_PAGE_LADDER.length - 1]!;

/** Next smaller ladder size below `current`, or null when `current` is already at the minimum. */
export function nextSmallerResponsePageSize(current: number): number | null {
  return RESPONSE_SIZE_PAGE_LADDER.find(size => size < current) ?? null;
}

/**
 * First page at `newSize` that contains the product at the start of `page` at `oldSize`. Exact
 * when oldSize is a multiple of newSize (the ladder); otherwise it starts earlier, never later, so
 * a few products may be re-read (offers are idempotent by offer key) but none is skipped.
 */
export function rebasePageNumber(page: number, oldSize: number, newSize: number): number {
  return Math.floor(((Math.max(1, page) - 1) * oldSize) / newSize) + 1;
}

function withPageLimit(url: string, limit: number): string {
  const parsed = new URL(url);
  parsed.searchParams.set("limit", String(limit));
  return parsed.href;
}

export type PaginationStatus = "EXHAUSTED" | "CAPPED" | "INTERRUPTED" | "EMPTY";

export interface PageEtagEntry {
  etag: string | null;
  lastModified: string | null;
  isLastPage?: boolean;
  nextCursor?: string | null;
  offerKeys?: string[];
}

export interface ShopifyPageBatch {
  pageNumber: number;
  pageKey: string;
  requestUrl: string;
  nextCursor: string | null;
  notModified: boolean;
  etag: string | null;
  lastModified: string | null;
  cachedOfferKeys: string[];
  rawProductsCount: number;
  productIds: string[];
  repeatedPageDetected: boolean;
  hasMorePages: boolean;
  offers: TcgOffer[];
  /**
   * Page size this page was fetched at; pageNumber and the next page are in these units. Set by the
   * Shopify adapter; other adapters omit it and their runs keep the requested size.
   */
  pageSize?: number;
}

export interface ShopifyIngestOptions {
  endpointUrl: string;
  currency: string | null;
  maxPages?: number;
  pageSize?: number;
  startPage?: number;
  startCursor?: string | null;
  existingPageEtags?: Record<string, PageEtagEntry>;
  seedProductIds?: readonly string[];
  selectiveEnrichLimit?: number;
  collectionHint?: string | null;
  extractedAt?: string;
  collectOffers?: boolean;
  signal?: AbortSignal;
  onPage?: (batch: ShopifyPageBatch) => Promise<void>;
}

export interface ShopifyPageResult {
  endpointUrl: string;
  effectivePageSize: number;
  pagesFetched: number;
  notModifiedPages: number;
  rawProductsCount: number;
  selectiveEnrichFetches: number;
  repeatedPagesDetected: number;
  usedContinuationToken: boolean;
  nextPage: number;
  nextCursor: string | null;
  pageEtags: Record<string, PageEtagEntry>;
  boundaryProductIds: string[];
  paginationStatus: PaginationStatus;
  errorMessage: string | null;
  errorCode?: TcgHttpErrorCode | null;
  retryAfterMs?: number | null;
  blockedByAccessRestriction: boolean;
  offers: TcgOffer[];
  /** Times the page size was reduced in this run because a response exceeded the byte limit. */
  pageSizeReductions?: number;
  /** True when a response exceeded the byte limit even at MIN_RESPONSE_PAGE_SIZE. */
  responseTooLargeAtMinimum?: boolean;
  /** WooCommerce: variable products skipped because their variations have different prices. */
  ambiguousPriceSkips?: number;
}

function buildPagedUrl(baseEndpoint: string, page: number, limit: number): string {
  const url = new URL(baseEndpoint);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
}

export function parseNextLinkHeader(linkHeader: string | null, baseUrl: string): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;([^]*)/);
    if (!match?.[1] || !match[2]) continue;
    if (/\brel\s*=\s*["']?next["']?/i.test(match[2])) {
      try {
        return new URL(match[1], baseUrl).href;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function needsSelectiveEnrichment(product: ShopifyProductInput, offers: readonly TcgOffer[]): boolean {
  if (!product.variants || product.variants.length === 0) {
    return true;
  }
  return offers.some(
    offer =>
      offer.category === "SINGLE" &&
      (offer.inStock === null || (!product.body_html && (!offer.collectorNumber || (!offer.setCode && !offer.setName)))),
  );
}

export class ShopifyAdapter {
  constructor(private readonly http: PoliteHttpClient) {}

  async fetchSingleProduct(
    retailer: RetailerDirectoryEntry,
    productUrl: string,
    currency: string | null,
    extractedAt = new Date().toISOString(),
  ): Promise<TcgOffer[]> {
    const allowedHosts = buildRetailerAllowedHosts(retailer);
    const parsed = new URL(productUrl.replace(/^http:\/\//i, "https://"));
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const jsonUrl = cleanPath.endsWith(".json")
      ? `${parsed.origin}${cleanPath}`
      : `${parsed.origin}${cleanPath}.json`;

    const { data } = await this.http.fetchJson<{ product?: ShopifyProductInput }>(jsonUrl, {
      allowedHosts,
    });
    if (!data.product) return [];

    return normalizeShopifyProduct(data.product, {
      retailerSlug: retailer.slug,
      retailerName: retailer.name,
      baseUrl: parsed.origin,
      currency,
      extractedAt,
    });
  }

  async ingestFeed(
    retailer: RetailerDirectoryEntry,
    options: ShopifyIngestOptions,
  ): Promise<ShopifyPageResult> {
    const allowedHosts = buildRetailerAllowedHosts(retailer);
    const maxPages = Math.max(1, options.maxPages ?? 50);
    let pageSize = Math.min(250, Math.max(1, options.pageSize ?? 250));
    const startPage = Math.max(1, options.startPage ?? 1);
    const extractedAt = options.extractedAt ?? new Date().toISOString();
    const feedOrigin = new URL(options.endpointUrl).origin;
    const collectOffers = options.collectOffers !== false;
    const selectiveEnrichLimit = Math.max(0, options.selectiveEnrichLimit ?? 0);

    const offersByKey = new Map<string, TcgOffer>();
    const seenProductIds = new Set<string>(options.seedProductIds ?? []);
    const pageEtags: Record<string, PageEtagEntry> = { ...(options.existingPageEtags ?? {}) };
    const legacyCursorCache = Object.keys(pageEtags).some(key => key.startsWith("cursor:"));
    const productEnrichCache = new Map<string, TcgOffer[]>();

    let boundaryProductIds: string[] = [];
    let pagesFetched = 0;
    let notModifiedPages = 0;
    let rawProductsCount = 0;
    let selectiveEnrichFetches = 0;
    let repeatedPagesDetected = 0;
    let usedContinuationToken = Boolean(options.startCursor);
    let paginationStatus: PaginationStatus = "EMPTY";
    let errorMessage: string | null = null;
    let errorCode: TcgHttpErrorCode | null = null;
    let retryAfterMs: number | null = null;
    let blockedByAccessRestriction = false;
    let currentCursor: string | null = options.startCursor ?? null;
    let currentPage = startPage;
    let stepDownTried = false;
    let pageSizeReductions = 0;
    let responseTooLargeAtMinimum = false;

    for (let fetched = 0; fetched < maxPages; fetched++) {
      if (options.signal?.aborted) {
        paginationStatus = "INTERRUPTED";
        errorMessage = "Refresh aborted by shutdown signal";
        break;
      }
      const requestUrl = currentCursor ?? buildPagedUrl(options.endpointUrl, currentPage, pageSize);
      const pageKey = currentCursor ? `cursor:${currentCursor}` : `page:${currentPage}`;
      const cached = pageEtags[pageKey];
      const previousCache = legacyCursorCache && cached?.nextCursor === undefined ? undefined : cached;

      try {
        const result = await this.http.fetchJsonConditional<{ products?: ShopifyProductInput[] }>(requestUrl, {
          allowedHosts,
          ifNoneMatch: previousCache?.etag ?? null,
          ifModifiedSince: previousCache?.lastModified ?? null,
          ...(options.signal ? { signal: options.signal } : {}),
        });

        pagesFetched++;
        const nextLink = parseNextLinkHeader(result.doc.linkHeader, requestUrl) ?? (result.notModified ? previousCache?.nextCursor ?? null : null);
        if (nextLink) {
          usedContinuationToken = true;
        }

        if (result.notModified) {
          notModifiedPages++;
          const cachedOfferKeys = previousCache?.offerKeys ?? [];
          const isLastPage = previousCache?.isLastPage ?? false;
          pageEtags[pageKey] = {
            etag: result.doc.etag ?? previousCache?.etag ?? null,
            lastModified: result.doc.lastModified ?? previousCache?.lastModified ?? null,
            isLastPage,
            nextCursor: nextLink,
            offerKeys: cachedOfferKeys,
          };

          const hasMorePages = nextLink !== null || !isLastPage;
          if (options.onPage) {
            await options.onPage({
              pageNumber: currentPage,
              pageKey,
              requestUrl,
              nextCursor: nextLink,
              notModified: true,
              etag: pageEtags[pageKey]!.etag,
              lastModified: pageEtags[pageKey]!.lastModified,
              cachedOfferKeys,
              rawProductsCount: 0,
              productIds: [],
              repeatedPageDetected: false,
              hasMorePages,
              offers: [],
              pageSize,
            });
          }

          if (!hasMorePages) {
            paginationStatus = rawProductsCount === 0 && notModifiedPages === 0 ? "EMPTY" : "EXHAUSTED";
            currentPage++;
            currentCursor = nextLink;
            break;
          }

          currentCursor = nextLink;
          currentPage++;
          paginationStatus = fetched + 1 === maxPages ? "CAPPED" : "EXHAUSTED";
          continue;
        }

        const products = result.data?.products ?? [];
        if (products.length === 0) {
          paginationStatus = rawProductsCount === 0 && notModifiedPages === 0 ? "EMPTY" : "EXHAUSTED";
          delete pageEtags[pageKey];
          if (options.onPage) {
            await options.onPage({
              pageNumber: currentPage,
              pageKey,
              requestUrl,
              nextCursor: null,
              notModified: false,
              etag: result.doc.etag,
              lastModified: result.doc.lastModified,
              cachedOfferKeys: [],
              rawProductsCount: 0,
              productIds: [],
              repeatedPageDetected: false,
              hasMorePages: false,
              offers: [],
              pageSize,
            });
          }
          break;
        }

        const pageProductIds = products.map(p => String(p.id));
        const newProductsOnPage = pageProductIds.filter(id => !seenProductIds.has(id));
        const repeatedPageDetected = currentPage > 1 && newProductsOnPage.length === 0;
        if (repeatedPageDetected) {
          repeatedPagesDetected++;
          paginationStatus = "INTERRUPTED";
          errorMessage = "Repeated catalog page without forward progress";
          break;
        }

        for (const id of pageProductIds) {
          seenProductIds.add(id);
        }
        boundaryProductIds = pageProductIds.slice(-10);
        rawProductsCount += products.length;

        const pageOffersByKey = new Map<string, TcgOffer>();
        for (const product of products) {
          let productOffers = normalizeShopifyProduct(product, {
            retailerSlug: retailer.slug,
            retailerName: retailer.name,
            baseUrl: feedOrigin,
            currency: options.currency,
            collectionHint: options.collectionHint ?? options.endpointUrl,
            extractedAt,
          });

          if (
            selectiveEnrichLimit > selectiveEnrichFetches &&
            needsSelectiveEnrichment(product, productOffers)
          ) {
            const singleProductUrl = `${feedOrigin}/products/${product.handle}`;
            let enriched = productEnrichCache.get(singleProductUrl);
            if (!enriched) {
              try {
                selectiveEnrichFetches++;
                enriched = await this.fetchSingleProduct(
                  retailer,
                  singleProductUrl,
                  options.currency,
                  extractedAt,
                );
                productEnrichCache.set(singleProductUrl, enriched);
              } catch {
                enriched = [];
              }
            }
            if (enriched.length > 0) {
              productOffers = enriched;
            }
          }

          for (const offer of productOffers) {
            pageOffersByKey.set(offer.offerKey, offer);
          }
        }

        const pageOffers = [...pageOffersByKey.values()];
        const reachedNaturalEnd = nextLink !== null ? false : products.length < pageSize;
        const hasMorePages = !reachedNaturalEnd;

        pageEtags[pageKey] = {
          etag: result.doc.etag,
          lastModified: result.doc.lastModified,
          isLastPage: reachedNaturalEnd,
          nextCursor: nextLink,
          offerKeys: pageOffers.map(o => o.offerKey),
        };

        if (options.onPage) {
          await options.onPage({
            pageNumber: currentPage,
            pageKey,
            requestUrl,
            nextCursor: nextLink,
            notModified: false,
            etag: result.doc.etag,
            lastModified: result.doc.lastModified,
            cachedOfferKeys: pageOffers.map(o => o.offerKey),
            rawProductsCount: products.length,
            productIds: pageProductIds,
            repeatedPageDetected: false,
            hasMorePages,
            offers: pageOffers,
            pageSize,
          });
        }

        // Only record extracted offers after onPage commits so rollback never inflates totals.
        if (collectOffers) {
          for (const offer of pageOffers) {
            offersByKey.set(offer.offerKey, offer);
          }
        }

        currentCursor = nextLink;
        currentPage++;

        if (reachedNaturalEnd) {
          paginationStatus = "EXHAUSTED";
          break;
        }

        paginationStatus = fetched + 1 === maxPages ? "CAPPED" : "EXHAUSTED";
      } catch (error) {
        // Oversized response: retry the same position at the next smaller page size. Bounded by the
        // ladder length (and by the request budget, which counts every attempt). The response size
        // limit itself is never relaxed.
        if (error instanceof TcgHttpError && error.code === "BODY_TOO_LARGE" && !options.signal?.aborted) {
          const smaller = nextSmallerResponsePageSize(pageSize);
          if (smaller !== null) {
            if (currentCursor) {
              currentCursor = withPageLimit(currentCursor, smaller);
            } else {
              currentPage = rebasePageNumber(currentPage, pageSize, smaller);
            }
            pageSize = smaller;
            pageSizeReductions++;
            // Validators and cached offer keys were recorded at the old size and describe different
            // product ranges; never send or trust them at the new size.
            for (const key of Object.keys(pageEtags)) delete pageEtags[key];
            fetched--;
            continue;
          }
          responseTooLargeAtMinimum = true;
        }
        if (
          !stepDownTried &&
          startPage === 1 && !currentCursor && Object.keys(pageEtags).length === 0 &&
          pageSize > SHOPIFY_STEP_DOWN_PAGE_SIZE &&
          fetched === 0 &&
          error instanceof TcgHttpError &&
          !error.retryAfter && (error.code === "HTTP" || error.code === "SERVER" || error.code === "BODY_TOO_LARGE")
        ) {
          stepDownTried = true;
          pageSize = SHOPIFY_STEP_DOWN_PAGE_SIZE;
          fetched--;
          continue;
        }
        if (error instanceof TcgHttpError) {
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

    return {
      endpointUrl: options.endpointUrl,
      effectivePageSize: pageSize,
      pagesFetched,
      notModifiedPages,
      rawProductsCount,
      selectiveEnrichFetches,
      repeatedPagesDetected,
      usedContinuationToken,
      nextPage: currentPage,
      nextCursor: currentCursor,
      pageEtags,
      boundaryProductIds,
      paginationStatus,
      errorMessage,
      errorCode,
      retryAfterMs,
      blockedByAccessRestriction,
      offers: [...offersByKey.values()],
      pageSizeReductions,
      responseTooLargeAtMinimum,
    };
  }
}

export interface ShopifyCollectionFeed {
  handle: string;
  title: string;
  endpointUrl: string;
  productsCount: number | null;
  fitsUnder25kLimit: boolean;
}

interface ShopifyCollectionsJsonResponse {
  collections?: Array<{
    handle?: string;
    title?: string;
    products_count?: number;
  }>;
}

/**
 * Discover collection-level `/collections/<handle>/products.json` sub-feeds
 * for Shopify stores whose root `/products.json` exceeds the 25,000-product depth cap.
 */
export async function discoverShopifyCollectionFeeds(
  http: PoliteHttpClient,
  originUrl: string,
  options: { maxPages?: number; signal?: AbortSignal } = {},
): Promise<ShopifyCollectionFeed[]> {
  const origin = new URL(originUrl).origin;
  const maxPages = Math.max(1, Math.min(20, options.maxPages ?? 5));
  const seenHandles = new Set<string>();
  const feeds: ShopifyCollectionFeed[] = [];

  for (let page = 1; page <= maxPages; page++) {
    const url = `${origin}/collections.json?limit=250&page=${page}`;
    const res = await http.fetchJsonConditional<ShopifyCollectionsJsonResponse>(url, {
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const collections = res.data?.collections ?? [];
    if (collections.length === 0) break;

    for (const col of collections) {
      const handle = col.handle?.trim();
      if (!handle || handle === "all" || seenHandles.has(handle)) continue;
      seenHandles.add(handle);
      const count = typeof col.products_count === "number" && Number.isFinite(col.products_count)
        ? col.products_count
        : null;
      if (count === 0) continue;
      feeds.push({
        handle,
        title: col.title?.trim() || handle,
        endpointUrl: `${origin}/collections/${encodeURIComponent(handle)}/products.json`,
        productsCount: count,
        fitsUnder25kLimit: count === null || count <= 25_000,
      });
    }
    if (collections.length < 250) break;
  }

  return feeds;
}
