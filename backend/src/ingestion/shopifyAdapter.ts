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

export type PaginationStatus = "EXHAUSTED" | "CAPPED" | "INTERRUPTED" | "EMPTY";

export interface PageEtagEntry {
  etag: string | null;
  lastModified: string | null;
  isLastPage?: boolean;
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

    for (let fetched = 0; fetched < maxPages; fetched++) {
      if (options.signal?.aborted) {
        paginationStatus = "INTERRUPTED";
        errorMessage = "Refresh aborted by shutdown signal";
        break;
      }
      const requestUrl = currentCursor ?? buildPagedUrl(options.endpointUrl, currentPage, pageSize);
      const pageKey = currentCursor ? `cursor:${currentCursor}` : `page:${currentPage}`;
      const previousCache = pageEtags[pageKey];

      try {
        const result = await this.http.fetchJsonConditional<{ products?: ShopifyProductInput[] }>(requestUrl, {
          allowedHosts,
          ifNoneMatch: previousCache?.etag ?? null,
          ifModifiedSince: previousCache?.lastModified ?? null,
          ...(options.signal ? { signal: options.signal } : {}),
        });

        pagesFetched++;
        const nextLink = parseNextLinkHeader(result.doc.linkHeader, requestUrl);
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
            offerKeys: cachedOfferKeys,
          };

          const hasMorePages = nextLink !== null || (!isLastPage && cachedOfferKeys.length > 0);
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
            });
          }
          break;
        }

        const pageProductIds = products.map(p => String(p.id));
        const newProductsOnPage = pageProductIds.filter(id => !seenProductIds.has(id));
        const repeatedPageDetected = currentPage > 1 && newProductsOnPage.length === 0;
        if (repeatedPageDetected) {
          repeatedPagesDetected++;
          paginationStatus = "EXHAUSTED";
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
              productIds: pageProductIds,
              repeatedPageDetected: true,
              hasMorePages: false,
              offers: [],
            });
          }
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
        if (
          !stepDownTried &&
          pageSize > 100 &&
          fetched === 0 &&
          error instanceof TcgHttpError &&
          (error.code === "HTTP" || error.code === "SERVER" || error.code === "BODY_TOO_LARGE")
        ) {
          stepDownTried = true;
          pageSize = 100;
          continue;
        }
        if (error instanceof TcgHttpError) {
          errorCode = error.code;
          retryAfterMs = parseRetryAfterMs(error.retryAfter, 3_600_000);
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
    };
  }
}
