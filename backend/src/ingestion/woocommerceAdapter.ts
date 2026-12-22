import { normalizeGenericCatalogProduct } from "../normalizers/tcgNormalizer.js";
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

interface WooStorePrice {
  price?: string;
  /** Present for variable products; min and max differ when variations are priced differently. */
  price_range?: { min_amount?: string; max_amount?: string } | null;
  currency_code?: string;
  currency_minor_unit?: number;
}

interface WooStoreCategory {
  name?: string;
}

interface WooStoreVariation {
  id: number | string;
  attributes?: Array<{ name?: string; value?: string }>;
}

interface WooStoreProduct {
  id: number | string;
  name: string;
  permalink: string;
  type?: string;
  sku?: string | null;
  short_description?: string | null;
  description?: string | null;
  prices?: WooStorePrice;
  images?: Array<{ src?: string | null }>;
  categories?: WooStoreCategory[];
  tags?: Array<{ name?: string }>;
  variations?: WooStoreVariation[];
  is_in_stock?: boolean;
  is_purchasable?: boolean;
  low_stock_remaining?: number | null;
}

function buildWcPageUrl(endpointUrl: string, page: number, perPage: number): string {
  const url = new URL(endpointUrl);
  url.searchParams.set("per_page", String(perPage));
  url.searchParams.set("page", String(page));
  return url.href;
}

/**
 * Reusable adapter for WooCommerce Store API endpoints (`/wp-json/wc/store/v1/products`).
 */
export class WooCommerceAdapter {
  constructor(private readonly http: PoliteHttpClient) {}

  async ingestFeed(
    retailer: RetailerDirectoryEntry,
    options: ShopifyIngestOptions,
  ): Promise<ShopifyPageResult> {
    const allowedHosts = buildRetailerAllowedHosts(retailer);
    const maxPages = Math.max(1, options.maxPages ?? 20);
    const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 100));
    const startPage = Math.max(1, options.startPage ?? 1);
    const extractedAt = options.extractedAt ?? new Date().toISOString();
    const collectOffers = options.collectOffers !== false;

    const offersByKey = new Map<string, TcgOffer>();
    const seenProductIds = new Set<string>(options.seedProductIds ?? []);
    const pageEtags: Record<string, PageEtagEntry> = { ...(options.existingPageEtags ?? {}) };

    let boundaryProductIds: string[] = [];
    let pagesFetched = 0;
    let notModifiedPages = 0;
    let rawProductsCount = 0;
    let repeatedPagesDetected = 0;
    let paginationStatus: PaginationStatus = "EMPTY";
    let errorMessage: string | null = null;
    let errorCode: TcgHttpErrorCode | null = null;
    let retryAfterMs: number | null = null;
    let blockedByAccessRestriction = false;
    let ambiguousPriceSkips = 0;
    let currentPage = startPage;

    for (let fetched = 0; fetched < maxPages; fetched++) {
      if (options.signal?.aborted) {
        paginationStatus = "INTERRUPTED";
        errorMessage = "Refresh aborted by shutdown signal";
        break;
      }
      const requestUrl = buildWcPageUrl(options.endpointUrl, currentPage, pageSize);
      // "wc2": page caches written before the variable-price fix still list skipped offer keys; a new key
      // namespace makes the first run refetch (200) instead of reviving them through 304 reuse.
      const pageKey = `wc2:page:${currentPage}`;
      const previousCache = pageEtags[pageKey];

      try {
        const result = await this.http.fetchJsonConditional<WooStoreProduct[]>(requestUrl, {
          allowedHosts,
          ifNoneMatch: previousCache?.etag ?? null,
          ifModifiedSince: previousCache?.lastModified ?? null,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        pagesFetched++;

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
          const hasMorePages = !isLastPage;
          if (options.onPage) {
            await options.onPage({
              pageNumber: currentPage,
              pageKey,
              requestUrl,
              nextCursor: null,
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
            break;
          }
          currentPage++;
          paginationStatus = fetched + 1 === maxPages ? "CAPPED" : "EXHAUSTED";
          continue;
        }

        const products = Array.isArray(result.data) ? result.data : [];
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
        const newIds = pageProductIds.filter(id => !seenProductIds.has(id));
        if (currentPage > 1 && newIds.length === 0) {
          repeatedPagesDetected++;
          paginationStatus = "INTERRUPTED";
          errorMessage = "Repeated catalog page without forward progress";
          break;
        }

        for (const id of pageProductIds) seenProductIds.add(id);
        boundaryProductIds = pageProductIds.slice(-10);
        rawProductsCount += products.length;

        const pageOffersByKey = new Map<string, TcgOffer>();
        for (const p of products) {
          const rawMinor = Number(p.prices?.price ?? "");
          if (!Number.isSafeInteger(rawMinor) || rawMinor < 0) continue;
          // A variable product's `price` is the cheapest variation (a "from" price, e.g. the most played
          // condition of a single). The Store API listing carries no per-variation prices, so a product
          // whose variations are priced differently has no single honest price: skip it rather than
          // store a price for a condition nobody chose. Uniformly priced variable products are kept.
          const range = p.prices?.price_range;
          if (range && range.min_amount !== undefined && range.max_amount !== undefined && range.min_amount !== range.max_amount) {
            ambiguousPriceSkips++;
            continue;
          }
          const minorUnit = p.prices?.currency_minor_unit ?? 2;
          const priceCents = minorUnit === 2 ? rawMinor : Math.round(rawMinor * 10 ** (2 - minorUnit));
          const currency = p.prices?.currency_code ?? options.currency;
          const categoryNames = (p.categories ?? []).map(c => c.name).filter(Boolean) as string[];
          const tagNames = (p.tags ?? []).map(t => t.name).filter(Boolean) as string[];

          const normalized = normalizeGenericCatalogProduct({
            retailerSlug: retailer.slug,
            retailerName: retailer.name,
            offerKeyPrefix: "woocommerce",
            externalProductId: String(p.id),
            title: p.name,
            productUrl: p.permalink,
            bodyHtml: p.description ?? p.short_description ?? null,
            productType: categoryNames[0] ?? null,
            tags: [...categoryNames, ...tagNames],
            collectionHint: categoryNames.join(" ") || options.collectionHint || null,
            fallbackCurrency: currency ?? null,
            extractedAt,
            variants: [
              {
                externalVariantId: String(p.id),
                title: null,
                sku: p.sku ?? null,
                priceCents,
                currency: currency ?? null,
                inStock: typeof p.is_in_stock === "boolean" ? p.is_in_stock : null,
                availableQuantity: typeof p.low_stock_remaining === "number" ? p.low_stock_remaining : null,
                variantUrl: p.permalink,
                imageUrl: p.images?.[0]?.src ?? null,
              },
            ],
          });
          for (const o of normalized) pageOffersByKey.set(o.offerKey, o);
        }

        const pageOffers = [...pageOffersByKey.values()];
        const reachedNaturalEnd = products.length < pageSize;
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
            nextCursor: null,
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

        if (collectOffers) {
          for (const o of pageOffers) offersByKey.set(o.offerKey, o);
        }

        currentPage++;
        if (reachedNaturalEnd) {
          paginationStatus = "EXHAUSTED";
          break;
        }
        paginationStatus = fetched + 1 === maxPages ? "CAPPED" : "EXHAUSTED";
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
        break;
      }
    }

    if (ambiguousPriceSkips > 0) {
      // One structured line per pass (same JSON-line format as the daemon's other events) so skipped
      // differently-priced variable products are visible in operations logs, not only in the return value.
      console.log(JSON.stringify({
        event: "woocommerce_ambiguous_price_skips",
        at: new Date().toISOString(),
        retailer: retailer.slug,
        endpointUrl: options.endpointUrl,
        skipped: ambiguousPriceSkips,
      }));
    }

    return {
      endpointUrl: options.endpointUrl,
      effectivePageSize: pageSize,
      pagesFetched,
      notModifiedPages,
      rawProductsCount,
      selectiveEnrichFetches: 0,
      repeatedPagesDetected,
      usedContinuationToken: false,
      nextPage: currentPage,
      nextCursor: null,
      pageEtags,
      boundaryProductIds,
      paginationStatus,
      errorMessage,
      errorCode,
      retryAfterMs,
      blockedByAccessRestriction,
      offers: [...offersByKey.values()],
      ambiguousPriceSkips,
    };
  }
}
