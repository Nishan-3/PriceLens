import type pg from "pg";
import { claimNextScrapeJob, createScrapeJob } from "../repositories/scrapeJobRepository.js";
import { subfeedLeadMs } from "../services/refreshPriority.js";
import {
  loadCoverageDeferrals,
  planRetailerCollectionCoverage,
  type CollectionCoverageOptions,
  type StoredCoveragePlanSummary,
} from "../services/collectionCoverageService.js";
import {
  delistMissingScopeOffersInTransaction,
  finalizeScrapeJob,
  initOrValidateCatalogCheckpoint,
  isEligibleTcgCollectionFeed,
  loadCatalogSubfeeds,
  loadCheckpointPageEtags,
  persistTcgOfferBatchInTransaction,
  updateCatalogCheckpointInTransaction,
  updateCatalogSubfeedCheckpointInTransaction,
  updateRetailerDiscoveryMetadata,
  upsertCatalogSubfeeds,
  type BatchPersistenceSummary,
  type CachedRetailerDiscovery,
  type CatalogSubfeedCheckpoint,
} from "../services/tcgPersistenceService.js";
import type { TcgOffer } from "../types/tcgListing.js";
import { JsonLdSitemapAdapter } from "./jsonLdSitemapAdapter.js";
import {
  isIndexableDiscoveryStatus,
  verifyStorePlatform,
  type PlatformVerificationResult,
} from "./platformDetector.js";
import type { RetailerDirectoryEntry } from "./retailerDirectory.js";
import {
  discoverShopifyCollectionFeeds,
  ShopifyAdapter,
  type PageEtagEntry,
  type PaginationStatus,
  type ShopifyPageBatch, SHOPIFY_STEP_DOWN_PAGE_SIZE,
  SHOPIFY_PAGINATION_DEPTH_LIMIT,
  isBeyondShopifyDepthLimit,
  shopifyLastAccessiblePage } from "./shopifyAdapter.js";
import type { PoliteHttpClient, TcgHttpErrorCode } from "./tcgHttpClient.js";
import { WooCommerceAdapter } from "./woocommerceAdapter.js";

/**
 * Checkpoint identity vs request budget (FRESH-FIX-1221).
 *
 * A checkpoint's page_size describes how next_page is numbered, so it is part of the catalog
 * identity: if it changes, stored positions and validators no longer line up and the scan must
 * restart. The per-run request budget (maxPages / sitemap URL budget) only bounds how far one
 * pass may go and must never reset progress.
 *
 * - JSON-LD sitemap: next_page is a 1-based product-URL index, so one checkpoint "page" is one
 *   product URL regardless of how many URLs a pass may fetch.
 * - WooCommerce Store API: pages are numbered at per_page, which the API caps at 100.
 * - Shopify: pages are numbered at the requested page size (adaptive step-down is persisted by the
 *   adapter and fed back through the scheduler's effective page size).
 */
export const JSON_LD_CHECKPOINT_UNIT = 1;
export const WOOCOMMERCE_MAX_PAGE_SIZE = 100;

export type CatalogEndpointKind = "WOOCOMMERCE" | "JSON_LD_SITEMAP" | "SHOPIFY";

export function catalogEndpointKind(endpointUrl: string): CatalogEndpointKind {
  if (endpointUrl.includes("/wp-json/wc/store/")) return "WOOCOMMERCE";
  if (!endpointUrl.includes("products.json")) return "JSON_LD_SITEMAP";
  return "SHOPIFY";
}

export function catalogCheckpointPageSize(endpointUrl: string, requestedPageSize: number): number {
  switch (catalogEndpointKind(endpointUrl)) {
    case "JSON_LD_SITEMAP":
      return JSON_LD_CHECKPOINT_UNIT;
    case "WOOCOMMERCE":
      return Math.min(requestedPageSize, WOOCOMMERCE_MAX_PAGE_SIZE);
    default:
      return requestedPageSize;
  }
}

export interface CatalogRunOptions {
  retailerId?: string;
  cachedDiscovery?: CachedRetailerDiscovery | null;
  preferredEndpointUrl?: string | null;
  preferredCurrency?: string | null;
  maxPages: number;
  pageSize: number;
  forceRestart?: boolean;
  skipDiscoveryIfCached?: boolean;
  selectiveEnrichLimit?: number;
  collectOffers?: boolean;
  extractedAt?: string;
  pool?: pg.Pool | null;
  workerId?: string;
  signal?: AbortSignal;
  dryRun?: boolean;
  /** Continue from the checkpoint without retiring offers absent from this scan. */
  preserveExistingInventory?: boolean;
}

export interface CatalogRunOutcome {
  verification: PlatformVerificationResult;
  paginationStatus: PaginationStatus | null;
  effectivePageSize: number;
  pagesFetched: number;
  notModifiedPages: number;
  rawProductsCount: number;
  selectiveEnrichFetches: number;
  repeatedPagesDetected: number;
  usedContinuationToken: boolean;
  reconciliationRan: boolean;
  reconciledPages: number;
  checkpointInvalidated: boolean;
  resumedFromPage: number | null;
  nextPage: number;
  nextCursor: string | null;
  pageEtags: Record<string, PageEtagEntry>;
  boundaryProductIds: string[];
  errorMessage: string | null;
  errorCode?: TcgHttpErrorCode | null;
  retryAfterMs?: number | null;
  blockedByAccessRestriction?: boolean;
  offers: TcgOffer[];
  offersProcessedCount: number;
  categoryCounts: Record<string, number>;
  gameCounts: Record<string, number>;
  persistence: BatchPersistenceSummary;
  /** Page-size reductions made because a response exceeded the byte limit. */
  pageSizeReductions?: number;
  /** A response exceeded the byte limit even at the minimum page size. */
  responseTooLargeAtMinimum?: boolean;
}

/** last_error prefix for a feed that exceeds the response size limit at the minimum page size. */
export const RESPONSE_TOO_LARGE_AT_MINIMUM = "RESPONSE_TOO_LARGE_AT_MINIMUM_PAGE_SIZE";

/** How long a feed that is too large even at the minimum page size waits before it is retried. */
export const RESPONSE_TOO_LARGE_RETRY_MS = 24 * 3_600_000;

/**
 * last_error prefix recorded on a collection whose pass ended at Shopify's pagination depth limit.
 * Informational: the pass is complete (EXHAUSTED) for everything the platform lets us read, and
 * listings beyond the accessible range are kept as they are, never deactivated.
 */
export const DEPTH_LIMIT_REACHED = "DEPTH_LIMIT_REACHED";

/**
 * A duplicate collection (same products, same order, both last passes complete) is refreshed through
 * its leader only, but still fetched itself at least this often to confirm it is still a duplicate.
 */
export const ALIAS_REVERIFY_MS = 7 * 24 * 3_600_000;

function emptyPersistenceSummary(): BatchPersistenceSummary {
  return {
    dbStatements: 0,
    saved: 0,
    pending: 0,
    excluded: 0,
    listingsUpserted: 0,
    freshnessRefreshedOnly: 0,
    priceHistoryWritten: 0,
    unchangedSnapshotsSkipped: 0,
    delistedCount: 0,
    listingsNewlyFresh: 0,
    pendingReasons: {},
    excludedReasons: {},
  };
}

function mergePersistenceSummary(target: BatchPersistenceSummary, add: BatchPersistenceSummary): void {
  target.dbStatements += add.dbStatements;
  target.saved += add.saved;
  target.pending += add.pending;
  target.excluded += add.excluded;
  target.listingsUpserted += add.listingsUpserted;
  target.freshnessRefreshedOnly += add.freshnessRefreshedOnly;
  target.priceHistoryWritten += add.priceHistoryWritten;
  target.unchangedSnapshotsSkipped += add.unchangedSnapshotsSkipped;
  target.delistedCount += add.delistedCount;
  target.listingsNewlyFresh += add.listingsNewlyFresh;
  for (const [k, v] of Object.entries(add.pendingReasons)) {
    target.pendingReasons[k] = (target.pendingReasons[k] ?? 0) + v;
  }
  for (const [k, v] of Object.entries(add.excludedReasons)) {
    target.excludedReasons[k] = (target.excludedReasons[k] ?? 0) + v;
  }
}

async function persistPageAtomically(
  pool: pg.Pool,
  params: {
    retailerId: string;
    workerId: string;
    endpointUrl: string;
    scanGeneration: number;
    checkedAt: string;
    batch: ShopifyPageBatch;
    pageEtags: Record<string, PageEtagEntry>;
    boundaryProductIds: string[];
    forceScanStatus?: "IN_PROGRESS" | "EXHAUSTED" | "CAPPED" | "INTERRUPTED" | "BLOCKED" | "EMPTY";
    lastError?: string | null;
    /** Page size the batch's page numbers are in; written with next_page so both always agree. */
    pageSize?: number;
    /** Drop stored page validators first: they were recorded at a different page size. */
    invalidateStoredValidators?: boolean;
  },
): Promise<BatchPersistenceSummary> {
  const { batch } = params;
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      // Serialize a retailer's page writes and reject a superseded scan before reading prior prices.
      const lock = await client.query(
        "SELECT 1 FROM catalog_scan_checkpoints WHERE retailer_id = $1 AND scan_generation = $2 FOR UPDATE",
        [params.retailerId, params.scanGeneration],
      );
      if (!lock.rowCount) throw new Error("Catalog scan superseded");
      if (params.invalidateStoredValidators) {
        await client.query(
          `DELETE FROM catalog_checkpoint_pages WHERE retailer_id = $1::bigint AND catalog_url = $2`,
          [params.retailerId, params.endpointUrl],
        );
      }
      // Keep job creation inside the page transaction so rollback leaves zero dangling jobs.
      const scheduledAt = new Date(Date.now() - 10 - batch.pageNumber);
      const job = await createScrapeJob(
        {
          retailerId: params.retailerId,
          targetUrl: batch.requestUrl,
          scheduledAt,
        },
        client,
      );
      const claim = await claimNextScrapeJob(
        { workerId: params.workerId, retailerId: params.retailerId, jobId: job.id },
        client,
      );
      if (!claim) {
        throw new Error(`Failed to claim scrape job for ${batch.requestUrl}`);
      }

      const batchSummary = await persistTcgOfferBatchInTransaction(
        {
          retailerId: params.retailerId,
          scrapeJobId: claim.id,
          catalogScope: params.endpointUrl,
          scanGeneration: params.scanGeneration,
          checkedAt: params.checkedAt,
          offers: batch.offers,
          ...(batch.notModified ? { notModifiedOfferKeys: batch.cachedOfferKeys } : {}),
        },
        client,
      );

      const status =
        params.forceScanStatus ??
        (batch.hasMorePages ? "IN_PROGRESS" : batch.rawProductsCount === 0 && !batch.notModified ? "EMPTY" : "EXHAUSTED");

      await updateCatalogCheckpointInTransaction(
        {
          retailerId: params.retailerId,
          catalogUrl: params.endpointUrl,
          scanStatus: status,
          nextPage: batch.hasMorePages ? batch.pageNumber + 1 : batch.pageNumber,
          nextCursor: batch.nextCursor,
          pagesFetchedDelta: 1,
          rawProductsDelta: batch.rawProductsCount,
          uniqueOffersDelta: batch.offers.length,
          pageEtags: params.pageEtags,
          updatedPage: {
            pageKey: batch.pageKey,
            etag: batch.etag,
            lastModified: batch.lastModified,
            isLastPage: !batch.hasMorePages,
            nextCursor: batch.nextCursor,
            offerKeys: batch.notModified ? batch.cachedOfferKeys : batch.offers.map(o => o.offerKey),
            notModified: batch.notModified,
          },
          boundaryProductIds: params.boundaryProductIds,
          lastError: params.lastError ?? null,
          completed: status === "EXHAUSTED" || status === "EMPTY",
          ...(params.pageSize !== undefined ? { pageSize: params.pageSize } : {}),
        },
        client,
      );

      await finalizeScrapeJob(claim, client);
      await client.query("COMMIT");
      batchSummary.dbStatements += 3; // checkpoint lock, update and job completion
      return batchSummary;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => { discard = true; });
      const pgCode = typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : "";
      if (pgCode === "40P01" && attempt < 4) {
        await new Promise(resolve => setTimeout(resolve, 25 * attempt));
        continue;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }
}

/**
 * Coordinates platform discovery caching, resumable checkpointed pagination,
 * mutable-page reconciliation, batched DB writes, and complete-scan delisting.
 */
export async function runRetailerCatalogIngestion(
  entry: RetailerDirectoryEntry,
  http: PoliteHttpClient,
  shopify: ShopifyAdapter,
  options: CatalogRunOptions,
): Promise<CatalogRunOutcome> {
  const checkedAt = options.extractedAt ?? new Date().toISOString();
  const workerId = options.workerId ?? "tcg-catalog-worker";
  const persistence = emptyPersistenceSummary();

  let verification: PlatformVerificationResult;
  const cached = options.cachedDiscovery;
  if (
    options.skipDiscoveryIfCached &&
    cached &&
    isIndexableDiscoveryStatus(cached.discoveryStatus) &&
    cached.discoveryEndpoint
  ) {
    verification = {
      retailer: entry,
      platform: cached.discoveryEndpoint.includes("/wp-json/wc/store/")
        ? "WOOCOMMERCE"
        : cached.discoveryEndpoint.includes("sitemap")
          ? "JSON_LD_SITEMAP"
          : "SHOPIFY",
      status: cached.discoveryStatus as PlatformVerificationResult["status"],
      discoveryEndpoint: cached.discoveryEndpoint,
      currency: cached.discoveryCurrency,
      reason: `Reused verified discovery endpoint (${cached.discoveryEndpoint})`,
    };
  } else if (options.skipDiscoveryIfCached && options.preferredEndpointUrl) {
    verification = {
      retailer: entry,
      platform: options.preferredEndpointUrl.includes("/wp-json/wc/store/")
        ? "WOOCOMMERCE"
        : options.preferredEndpointUrl.includes("sitemap")
          ? "JSON_LD_SITEMAP"
          : "SHOPIFY",
      status: options.preferredEndpointUrl.includes("products.json") ? "SHOPIFY_INDEXABLE" : "ADAPTER_INDEXABLE",
      discoveryEndpoint: options.preferredEndpointUrl,
      currency: options.preferredCurrency ?? null,
      reason: `Reused verified discovery endpoint (${options.preferredEndpointUrl})`,
    };
  } else {
    verification = await verifyStorePlatform(entry, http);
  }

  if (options.pool && options.retailerId && !options.dryRun && !isIndexableDiscoveryStatus(verification.status)) {
    await updateRetailerDiscoveryMetadata(options.retailerId, verification, null, options.pool);
  }

  if (!isIndexableDiscoveryStatus(verification.status) || !verification.discoveryEndpoint) {
    return {
      verification,
      paginationStatus: null,
      effectivePageSize: options.pageSize,
      pagesFetched: 0,
      notModifiedPages: 0,
      rawProductsCount: 0,
      selectiveEnrichFetches: 0,
      repeatedPagesDetected: 0,
      usedContinuationToken: false,
      reconciliationRan: false,
      reconciledPages: 0,
      checkpointInvalidated: false,
      resumedFromPage: null,
      nextPage: 1,
      nextCursor: null,
      pageEtags: {},
      boundaryProductIds: [],
      errorMessage: verification.reason,
      errorCode: verification.status === "BLOCKED" ? "ANTI_BOT_BLOCKED" : null,
      retryAfterMs: null,
      blockedByAccessRestriction: verification.status === "BLOCKED",
      offers: [],
      offersProcessedCount: 0,
      categoryCounts: {},
      gameCounts: {},
      persistence,
    };
  }

  const endpointUrl = verification.discoveryEndpoint;
  const endpointKind = catalogEndpointKind(endpointUrl);
  const isWcApi = endpointKind === "WOOCOMMERCE";
  const isSitemapAdapter = endpointKind === "JSON_LD_SITEMAP";
  // Identity used to validate and persist the checkpoint; never the per-run request budget.
  const checkpointPageSize = catalogCheckpointPageSize(endpointUrl, options.pageSize);
  let startPage = 1;
  let startCursor: string | null = null;
  let existingPageEtags: Record<string, PageEtagEntry> = {};
  let seedProductIds: string[] = [];
  let scanGeneration = 1;
  let resumedMidScan = false;
  let resumeStartPage: number | null = null;
  let checkpointInvalidated = false;
  let traversalGeneration: number | null = null;

  if (options.pool && options.retailerId && !options.dryRun) {
    const checkpoint = await initOrValidateCatalogCheckpoint(
      {
        retailerId: options.retailerId,
        catalogUrl: endpointUrl,
        pageSize: checkpointPageSize,
        forceRestart: Boolean(options.forceRestart),
      },
      options.pool,
    );
    persistence.dbStatements += 3;
    scanGeneration = checkpoint.scanGeneration;
    startPage = checkpoint.nextPage;
    startCursor = checkpoint.nextCursor;
    existingPageEtags = checkpoint.pageEtags ?? {};
    seedProductIds = Array.isArray(checkpoint.boundaryProductIds) ? checkpoint.boundaryProductIds : [];
    resumedMidScan = checkpoint.resumedMidScan;
    resumeStartPage = checkpoint.resumeStartPage;
    checkpointInvalidated = Boolean(checkpoint.invalidated);
    traversalGeneration = checkpoint.traversalGeneration ?? null;
  }

  const runningEtags: Record<string, PageEtagEntry> = { ...existingPageEtags };
  let latestBoundaryIds = [...seedProductIds];
  let offersProcessedCount = 0;
  const categoryCounts: Record<string, number> = {};
  const gameCounts: Record<string, number> = {};

  const activeAdapter = isWcApi
    ? new WooCommerceAdapter(http)
    : isSitemapAdapter
      ? new JsonLdSitemapAdapter(http)
      : shopify;

  const adapterMaxPages = isSitemapAdapter ? Math.min(options.maxPages, 15) : options.maxPages;
  const adapterPageSize = isWcApi ? checkpointPageSize : options.pageSize;
  // Stored validators describe pages at adapterPageSize; once the adapter shrinks pages they are
  // invalidated exactly once, in the same transaction as the first page at the new size.
  let storedValidatorsInvalidated = false;

  const feed = await activeAdapter.ingestFeed(entry, {
    endpointUrl,
    currency: verification.currency,
    maxPages: adapterMaxPages,
    pageSize: adapterPageSize,
    startPage,
    startCursor,
    existingPageEtags: runningEtags,
    seedProductIds,
    selectiveEnrichLimit: options.selectiveEnrichLimit ?? 0,
    collectOffers: options.collectOffers ?? true,
    extractedAt: checkedAt,
    ...(options.signal ? { signal: options.signal } : {}),
    onPage: async batch => {
      offersProcessedCount += batch.offers.length;
      for (const o of batch.offers) {
        categoryCounts[o.category] = (categoryCounts[o.category] ?? 0) + 1;
        gameCounts[o.game] = (gameCounts[o.game] ?? 0) + 1;
      }
      const nextIsLast = !batch.hasMorePages;
      runningEtags[batch.pageKey] = {
        etag: batch.etag,
        lastModified: batch.lastModified,
        isLastPage: nextIsLast,
        nextCursor: batch.nextCursor,
        offerKeys: batch.notModified ? batch.cachedOfferKeys : batch.offers.map(o => o.offerKey),
      };
      if (batch.productIds.length > 0 && !batch.repeatedPageDetected) {
        latestBoundaryIds = batch.productIds.slice(-10);
      }
      if (options.pool && options.retailerId && !options.dryRun) {
        const batchPageSize = batch.pageSize ?? adapterPageSize;
        const invalidate = batchPageSize !== adapterPageSize && !storedValidatorsInvalidated;
        const pageSummary = await persistPageAtomically(options.pool, {
          retailerId: options.retailerId,
          workerId,
          endpointUrl,
          scanGeneration,
          checkedAt,
          batch,
          pageEtags: runningEtags,
          boundaryProductIds: latestBoundaryIds,
          pageSize: isSitemapAdapter ? JSON_LD_CHECKPOINT_UNIT : batchPageSize,
          invalidateStoredValidators: invalidate,
        });
        if (invalidate) storedValidatorsInvalidated = true;
        mergePersistenceSummary(persistence, pageSummary);
      }
    },
  });

  if (options.pool && options.retailerId && !options.dryRun) {
    await updateRetailerDiscoveryMetadata(
      options.retailerId,
      feed.blockedByAccessRestriction
        ? { ...verification, status: "BLOCKED", reason: feed.errorMessage ?? "Blocked during feed pagination" }
        : verification,
      // Persist a page size only when the adapter stepped down after a server rejection. Operator
      // flags (e.g. --page-size 20) and sitemap URL budgets are per-run choices, not retailer limits.
      feed.effectivePageSize < options.pageSize && feed.effectivePageSize === SHOPIFY_STEP_DOWN_PAGE_SIZE
        ? feed.effectivePageSize
        : null,
      options.pool,
    );
    persistence.dbStatements++;
  }

  // Recheck earlier pages after a numbered-page resume so earlier pages never remain stale,
  // while still skipping missing-offer delisting when preserveExistingInventory is set.
  let reconciliationRan = false;
  let reconciledPages = 0;
  let reconciliationSucceeded = true;
  let reconcileResumePage: number | null = null;
  let reconcilePageSize: number | null = null;
  let reconcileErrorCode: TcgHttpErrorCode | null = null;
  let reconcileErrorMessage: string | null = null;

  if (
    !options.signal?.aborted &&
    !isSitemapAdapter &&
    feed.paginationStatus === "EXHAUSTED" &&
    startPage > 1 &&
    !feed.usedContinuationToken
  ) {
    reconciliationRan = true;
    // Earlier pages were counted at the starting page size; cover the same products at the
    // (possibly smaller) effective size.
    const pagesToReconcile = Math.ceil(((startPage - 1) * adapterPageSize) / feed.effectivePageSize);
    const recFeed = await activeAdapter.ingestFeed(entry, {
      endpointUrl,
      currency: verification.currency,
      maxPages: pagesToReconcile,
      pageSize: feed.effectivePageSize,
      startPage: 1,
      existingPageEtags: feed.pageEtags,
      collectOffers: options.collectOffers ?? true,
      extractedAt: checkedAt,
      ...(options.signal ? { signal: options.signal } : {}),
      onPage: async batch => {
        reconciledPages++;
        if (options.pool && options.retailerId && !options.dryRun) {
          const recSummary = await persistPageAtomically(options.pool, {
            retailerId: options.retailerId,
            workerId,
            endpointUrl,
            scanGeneration,
            checkedAt,
            batch,
            pageEtags: feed.pageEtags,
            boundaryProductIds: latestBoundaryIds,
            forceScanStatus: "IN_PROGRESS",
            pageSize: batch.pageSize ?? feed.effectivePageSize,
          });
          mergePersistenceSummary(persistence, recSummary);
        }
      },
    });
    if (
      recFeed.paginationStatus === "INTERRUPTED" ||
      (recFeed.paginationStatus === "CAPPED" && reconciledPages < pagesToReconcile)
    ) {
      reconciliationSucceeded = false;
      reconcileResumePage = recFeed.nextPage;
      reconcilePageSize = recFeed.effectivePageSize;
      reconcileErrorCode = recFeed.errorCode ?? null;
      reconcileErrorMessage = recFeed.errorMessage;
    }
    if (options.collectOffers !== false && recFeed.offers.length > 0) {
      const merged = new Map(feed.offers.map(o => [o.offerKey, o]));
      for (const offer of recFeed.offers) merged.set(offer.offerKey, offer);
      feed.offers = [...merged.values()];
    }
  }

  if (options.pool && options.retailerId && !options.dryRun) {
    const client = await options.pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      const lock = await client.query(
        "SELECT 1 FROM catalog_scan_checkpoints WHERE retailer_id = $1 AND scan_generation = $2 FOR UPDATE",
        [options.retailerId, scanGeneration],
      );
      if (!lock.rowCount) throw new Error("Catalog scan superseded");
      const finalStatus =
        feed.blockedByAccessRestriction
          ? "BLOCKED"
          : feed.paginationStatus === "EXHAUSTED" && !reconciliationSucceeded
            ? (reconcileErrorCode === "BUDGET_EXCEEDED" || reconcileErrorCode === null ? "CAPPED" : "INTERRUPTED")
            : feed.paginationStatus;
      const finalNextPage =
        finalStatus !== "EXHAUSTED" && reconcileResumePage !== null
          ? reconcileResumePage
          : feed.nextPage;
      const finalErrorMessage =
        !reconciliationSucceeded && reconcileErrorMessage
          ? reconcileErrorMessage
          : feed.errorMessage;

      // Delisting removes listings not observed during the completed traversal. Numbered-page
      // feeds re-observe earlier pages through reconciliation above, so the final generation is
      // correct for them. Sitemap traversals span several budgeted passes without reconciliation:
      // they must compare against the generation at which the traversal began, and when that is
      // unknown (pre-020 schema or traversal begun before it) a multi-pass completion skips
      // delisting rather than deactivating every product seen in earlier passes.
      const delistGeneration = !isSitemapAdapter
        ? scanGeneration
        : startPage === 1 && !resumedMidScan
          ? scanGeneration
          : traversalGeneration;
      if (
        finalStatus === "EXHAUSTED" &&
        reconciliationSucceeded &&
        !options.preserveExistingInventory &&
        delistGeneration !== null
      ) {
        persistence.delistedCount += await delistMissingScopeOffersInTransaction(
          options.retailerId,
          endpointUrl,
          delistGeneration,
          client,
        );
        persistence.dbStatements++;
      }

      await updateCatalogCheckpointInTransaction(
        {
          retailerId: options.retailerId,
          catalogUrl: endpointUrl,
          scanStatus: finalStatus,
          nextPage: finalNextPage,
          nextCursor: feed.nextCursor,
          pagesFetchedDelta: 0,
          rawProductsDelta: 0,
          uniqueOffersDelta: 0,
          pageEtags: feed.pageEtags,
          boundaryProductIds: latestBoundaryIds,
          lastError: finalErrorMessage,
          resumedMidScan: finalStatus === "EXHAUSTED" ? false : resumedMidScan,
          resumeStartPage: finalStatus === "EXHAUSTED" ? null : resumeStartPage,
          completed: finalStatus === "EXHAUSTED" || finalStatus === "EMPTY",
          // Sitemap adapters report their URL budget as effectivePageSize; that is a request limit,
          // not the checkpoint's numbering unit, so it must not be persisted as page_size.
          pageSize: isSitemapAdapter
            ? JSON_LD_CHECKPOINT_UNIT
            : finalStatus !== "EXHAUSTED" && reconcileResumePage !== null && reconcilePageSize !== null
              ? reconcilePageSize
              : feed.effectivePageSize,
          ...(feed.responseTooLargeAtMinimum
            ? { lastError: `${RESPONSE_TOO_LARGE_AT_MINIMUM}: ${finalErrorMessage ?? "response exceeds size limit"}` }
            : {}),
        },
        client,
      );
      // Sitemap validators are keyed by product URL and stay valid whatever the URL budget.
      if (!isSitemapAdapter && feed.effectivePageSize !== adapterPageSize && !storedValidatorsInvalidated) {
        await client.query(
          `DELETE FROM catalog_checkpoint_pages WHERE retailer_id = $1::bigint AND catalog_url = $2`,
          [options.retailerId, endpointUrl],
        );
        storedValidatorsInvalidated = true;
      }
      if ((feed.pageSizeReductions ?? 0) > 0 || feed.responseTooLargeAtMinimum) {
        // Learned limit: the largest size known to fit. Unsupported marker: set when even the
        // minimum size is too large (the scheduler clears it after a successful refresh).
        await client.query(
          `UPDATE retailers
           SET max_response_page_size = CASE WHEN $2::int IS NULL THEN max_response_page_size
                                             ELSE LEAST(COALESCE(max_response_page_size, 250), $2::int) END,
               response_size_unsupported_at = CASE WHEN $3 THEN clock_timestamp() ELSE response_size_unsupported_at END,
               updated_at = clock_timestamp()
           WHERE id = $1::bigint`,
          [
            options.retailerId,
            feed.responseTooLargeAtMinimum ? null : feed.effectivePageSize,
            Boolean(feed.responseTooLargeAtMinimum),
          ],
        );
        persistence.dbStatements++;
      }
      await client.query(
        `UPDATE retailers
         SET retailer_lifecycle_status = $2,
             updated_at = clock_timestamp()
         WHERE id = $1::bigint`,
        [
          options.retailerId,
          finalStatus === "EXHAUSTED" || finalStatus === "EMPTY"
            ? "COMPLETED"
            : finalStatus === "BLOCKED"
              ? "REQUIRES_AUTHORIZED_ACCESS"
              : feed.pagesFetched > 0
                ? "PARTIAL"
                : "FAILED",
        ],
      );
      persistence.dbStatements += 2;
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => { discard = true; });
      throw error;
    } finally {
      client.release(discard);
    }
  }

  const returnPaginationStatus =
    feed.blockedByAccessRestriction
      ? "BLOCKED"
      : feed.paginationStatus === "EXHAUSTED" && !reconciliationSucceeded
        ? (reconcileErrorCode === "BUDGET_EXCEEDED" || reconcileErrorCode === null ? "CAPPED" : "INTERRUPTED")
        : feed.paginationStatus;
  const returnNextPage =
    returnPaginationStatus !== "EXHAUSTED" && reconcileResumePage !== null
      ? reconcileResumePage
      : feed.nextPage;
  const returnErrorMessage =
    !reconciliationSucceeded && reconcileErrorMessage
      ? reconcileErrorMessage
      : feed.errorMessage;
  const returnErrorCode =
    !reconciliationSucceeded && reconcileErrorCode
      ? reconcileErrorCode
      : feed.errorCode ?? null;

  return {
    verification,
    paginationStatus: returnPaginationStatus as PaginationStatus,
    effectivePageSize: feed.effectivePageSize,
    pagesFetched: feed.pagesFetched,
    notModifiedPages: feed.notModifiedPages,
    rawProductsCount: feed.rawProductsCount,
    selectiveEnrichFetches: feed.selectiveEnrichFetches,
    repeatedPagesDetected: feed.repeatedPagesDetected,
    usedContinuationToken: feed.usedContinuationToken,
    reconciliationRan,
    reconciledPages,
    checkpointInvalidated,
    resumedFromPage: resumedMidScan ? resumeStartPage : null,
    nextPage: returnNextPage,
    nextCursor: feed.nextCursor,
    pageEtags: feed.pageEtags,
    boundaryProductIds: feed.boundaryProductIds,
    errorMessage: returnErrorMessage,
    errorCode: returnErrorCode,
    retryAfterMs: feed.retryAfterMs ?? null,
    blockedByAccessRestriction: feed.blockedByAccessRestriction,
    pageSizeReductions: feed.pageSizeReductions ?? 0,
    responseTooLargeAtMinimum: Boolean(feed.responseTooLargeAtMinimum),
    offers: feed.offers,
    offersProcessedCount: options.collectOffers === false ? offersProcessedCount : feed.offers.length,
    categoryCounts,
    gameCounts,
    persistence,
  };
}

export interface SubfeedBatchRunResult {
  discoveredSubfeeds: number;
  eligibleSubfeeds: number;
  processedSubfeeds: number;
  exhaustedSubfeeds: number;
  remainingPendingSubfeeds: number;
  allSubfeedsExhausted: boolean;
  pagesFetched: number;
  notModifiedPages: number;
  offersProcessedCount: number;
  errorCode: TcgHttpErrorCode | null;
  errorMessage: string | null;
  blockedByAccessRestriction: boolean;
  retryAfterMs: number | null;
  persistence: BatchPersistenceSummary;
  /**
   * Earliest refresh deadline among the retailer's schedulable sub-feeds after this run: now (or
   * earlier) when work remains, otherwise the first moment a completed sub-feed is due again. Null
   * when no sub-feed can be scheduled (all blocked or beyond Shopify's pagination limit).
   */
  nextDueAt: Date | null;
  /** True when at least one schedulable sub-feed is still due after this run. */
  hasDueWork: boolean;
  responseTooLargeAtMinimum: boolean;
  /** Collection passes completed at Shopify's pagination depth limit in this run. */
  depthLimitedPasses: number;
  /** Due duplicate collections skipped because their leader refreshes the same products. */
  aliasedSubfeedsSkipped: number;
  /** Due collections not fetched because the coverage plan defers them (redundant or reconciling). */
  coverageDeferredSkipped?: number;
  /** Offers on fetched pages whose key an earlier collection of this run already returned. */
  crossCollectionRepeats?: number;
  /** Of those, identical repeats whose redundant listing upsert was skipped (already observed). */
  repeatWritesSkipped?: number;
  /** Coverage plan recomputed in this run (null when the stored plan was current or coverage is off). */
  coveragePlan?: StoredCoveragePlanSummary | null;
}

type SubfeedLike = Pick<
  CatalogSubfeedCheckpoint,
  "scanStatus" | "lastError" | "fitsUnder25kLimit" | "lastSyncedAt" | "scanStartedAt" | "updatedAt" |
  "nextPage" | "pageSize" | "nextCursor"
> & Partial<Pick<CatalogSubfeedCheckpoint, "createdAt" | "collectionHandle" | "reportedProductsCount">>;

/** Why an INTERRUPTED sub-feed stopped, which decides when it is due again. */
export type SubfeedInterruption = "DEPTH_LIMIT" | "CLIENT_ERROR" | "RESPONSE_TOO_LARGE" | "RETRYABLE";

/**
 * Classifies an INTERRUPTED sub-feed. Shopify answers HTTP 400 when a page-number request starts past
 * its 25,000th product; such a stop at a position beyond the accessible depth for the checkpoint's own
 * page size is a *complete* pass over every product the platform serves (DEPTH_LIMIT). Any other
 * HTTP 400 is an unrelated client error (CLIENT_ERROR). Rate limits, timeouts, server errors and
 * shutdowns are RETRYABLE.
 */
export function classifySubfeedInterruption(
  sf: Pick<SubfeedLike, "lastError" | "nextPage" | "pageSize" | "nextCursor">,
): SubfeedInterruption {
  const error = sf.lastError ?? "";
  if (error.startsWith(RESPONSE_TOO_LARGE_AT_MINIMUM)) return "RESPONSE_TOO_LARGE";
  if (/^HTTP 400\b/.test(error)) {
    return sf.nextCursor === null && isBeyondShopifyDepthLimit(sf.nextPage, sf.pageSize) ? "DEPTH_LIMIT" : "CLIENT_ERROR";
  }
  return "RETRYABLE";
}

/** True for a stored checkpoint whose last pass ended at the platform's depth limit (pre-fix rows). */
export function isDepthLimitInterruption(sf: Pick<SubfeedLike, "scanStatus" | "lastError" | "nextPage" | "pageSize" | "nextCursor">): boolean {
  return sf.scanStatus === "INTERRUPTED" && classifySubfeedInterruption(sf) === "DEPTH_LIMIT";
}

function completedPassDeadline(sf: SubfeedLike, intervalMs: number): number {
  const anchor = sf.scanStartedAt ?? sf.lastSyncedAt;
  return anchor ? anchor.getTime() + intervalMs : Number.NEGATIVE_INFINITY;
}

/**
 * Independent refresh deadline for one sub-feed (epoch ms), or null when it must not be scheduled.
 *
 * - A completed pass is due one interval after that pass *started*: its first pages were refreshed
 *   then, so anchoring on completion would let them exceed the freshness window by the pass length.
 *   A pass that ended at Shopify's pagination depth limit is a completed pass.
 * - An unfinished pass (pending, in progress, capped, retryable interruption) is due now.
 * - An unrelated HTTP 400 is retried once per interval: neither every cycle nor never.
 * - A feed too large even at the minimum page size is retried after RESPONSE_TOO_LARGE_RETRY_MS.
 * - Blocked feeds are never scheduled.
 *
 * The planner SQL in loadRetailerRefreshCandidates mirrors this; keep them in step.
 */
export function subfeedDeadlineMs(sf: SubfeedLike, intervalMs: number, nowMs: number): number | null {
  if (sf.scanStatus === "BLOCKED") return null;
  if (sf.scanStatus === "INTERRUPTED") {
    switch (classifySubfeedInterruption(sf)) {
      case "DEPTH_LIMIT":
        return completedPassDeadline(sf, intervalMs);
      case "CLIENT_ERROR":
        return (sf.updatedAt?.getTime() ?? 0) + intervalMs;
      case "RESPONSE_TOO_LARGE":
        return (sf.updatedAt?.getTime() ?? 0) + RESPONSE_TOO_LARGE_RETRY_MS;
      case "RETRYABLE":
        return nowMs;
    }
  }
  if (sf.scanStatus === "EXHAUSTED" || sf.scanStatus === "EMPTY") return completedPassDeadline(sf, intervalMs);
  return nowMs;
}

/** True when the sub-feed's deadline is one interval after a completed pass (where a lead applies). */
export function isCompletedPassDeadline(sf: SubfeedLike): boolean {
  if (sf.scanStatus === "EXHAUSTED" || sf.scanStatus === "EMPTY") return true;
  return sf.scanStatus === "INTERRUPTED" && classifySubfeedInterruption(sf) === "DEPTH_LIMIT";
}

/** A pass that is part-way through and resumes where it stopped. */
function isMidPass(sf: SubfeedLike): boolean {
  if (sf.scanStatus === "IN_PROGRESS" || sf.scanStatus === "CAPPED") return true;
  return sf.scanStatus === "INTERRUPTED" && classifySubfeedInterruption(sf) === "RETRYABLE" && (sf.nextPage > 1 || sf.nextCursor !== null);
}
const MID_PASS_RANK: Record<string, number> = { IN_PROGRESS: 0, CAPPED: 1, INTERRUPTED: 2 };

/** Longest wait counted towards priority; older backlogs do not grow their weight further. */
const MAX_COUNTED_WAIT_MS = 7 * 24 * 3_600_000;

/**
 * Products a pass over this sub-feed refreshes: the reported collection size, bounded by the depth
 * the platform serves. The root head is read up to the depth limit; an unknown size counts as one page.
 */
function accessibleProducts(sf: SubfeedLike): number {
  const reported = sf.reportedProductsCount ?? (sf.collectionHandle === "__root_head__" ? SHOPIFY_PAGINATION_DEPTH_LIMIT : 250);
  return Math.max(1, Math.min(SHOPIFY_PAGINATION_DEPTH_LIMIT, reported));
}

/**
 * Refresh priority of a due sub-feed that is not mid-pass: inventory waiting × time it has waited.
 * A never-scanned sub-feed has waited since discovery; a completed one since its deadline. Every
 * due sub-feed's priority grows while it waits, so none is starved, and a small new collection can no
 * longer hold back a large overdue catalog.
 */
export function subfeedPriority(sf: SubfeedLike, deadlineMs: number, nowMs: number): number {
  const waitingSince = sf.scanStatus === "PENDING"
    ? (sf.createdAt?.getTime() ?? nowMs - MAX_COUNTED_WAIT_MS)
    : Number.isFinite(deadlineMs) ? deadlineMs : (sf.createdAt?.getTime() ?? nowMs - MAX_COUNTED_WAIT_MS);
  // One minute of credit so sub-feeds that became due this instant still rank by size.
  const waitedMs = Math.min(MAX_COUNTED_WAIT_MS, Math.max(0, nowMs - waitingSince)) + 60_000;
  return waitedMs * accessibleProducts(sf);
}

/**
 * Due sub-feeds in processing order: passes already under way first (finishing a pass bounds how long
 * its later pages age), then every other due sub-feed by subfeedPriority, highest first. Sub-feeds not
 * yet due are excluded, so a completed sub-feed never delays a due one.
 */
export function orderDueSubfeeds<T extends SubfeedLike>(
  subfeeds: readonly T[],
  intervalMs: number,
  nowMs: number,
  deadlineOf: (sf: T) => number | null = sf => subfeedDeadlineMs(sf, intervalMs, nowMs),
  /** P1 deadline mode: after passes under way, earliest deadline first (ties: larger first). */
  ordering: "P0" | "DEADLINE" = "P0",
): T[] {
  return subfeeds
    .map(sf => ({ sf, deadline: deadlineOf(sf) }))
    .filter((x): x is { sf: T; deadline: number } => x.deadline !== null && x.deadline <= nowMs)
    .map(x => ({ ...x, midPass: isMidPass(x.sf), priority: subfeedPriority(x.sf, x.deadline, nowMs) }))
    .sort((a, b) => {
      if (a.midPass !== b.midPass) return a.midPass ? -1 : 1;
      if (a.midPass) {
        const ra = MID_PASS_RANK[a.sf.scanStatus] ?? 9;
        const rb = MID_PASS_RANK[b.sf.scanStatus] ?? 9;
        if (ra !== rb) return ra - rb;
      }
      if (ordering === "DEADLINE") {
        if (a.deadline !== b.deadline) return a.deadline - b.deadline;
        return accessibleProducts(b.sf) - accessibleProducts(a.sf);
      }
      if (a.priority !== b.priority) return b.priority - a.priority;
      return a.deadline - b.deadline;
    })
    .map(x => x.sf);
}

/**
 * Finds duplicate collections: two or more complete sub-feeds of one retailer whose last passes
 * returned exactly the same offers on every page, in the same order, at the same page size. Only the
 * leader (lowest id) is refreshed on schedule; each follower's own deadline moves to
 * ALIAS_REVERIFY_MS after its last pass, when it is fetched once to confirm it is still a duplicate.
 * Returns follower id -> leader id.
 */
export async function findDuplicateSubfeeds(
  retailerId: string,
  subfeeds: readonly CatalogSubfeedCheckpoint[],
  db: pg.Pool | pg.PoolClient,
): Promise<Map<string, string>> {
  const complete = subfeeds.filter(sf =>
    sf.collectionHandle !== "__root_head__" && sf.scanStatus === "EXHAUSTED" && sf.nextCursor === null);
  const byShape = new Map<string, CatalogSubfeedCheckpoint[]>();
  for (const sf of complete) {
    const key = `${sf.reportedProductsCount ?? "?"}|${sf.pageSize}`;
    byShape.set(key, [...(byShape.get(key) ?? []), sf]);
  }
  const candidates = [...byShape.values()].filter(group => group.length > 1).flat();
  const aliases = new Map<string, string>();
  if (candidates.length === 0) return aliases;

  // Fingerprint each candidate's stored pages. A page set counts only when it is contiguous from
  // page 1 and ends either on the recorded last page or exactly at the depth limit.
  const { rows } = await db.query<{ catalog_url: string; fingerprint: string | null; pages: number; max_page: number; last_pages: number; empty_pages: number }>(
    `SELECT catalog_url,
            md5(string_agg(array_to_string(offer_keys, chr(31)), chr(30) ORDER BY substr(page_key, 6)::int)) AS fingerprint,
            count(*)::int AS pages,
            max(substr(page_key, 6)::int) AS max_page,
            count(*) FILTER (WHERE is_last_page)::int AS last_pages,
            count(*) FILTER (WHERE coalesce(cardinality(offer_keys), 0) = 0)::int AS empty_pages
     FROM catalog_checkpoint_pages
     WHERE retailer_id = $1::bigint AND catalog_url = ANY($2::text[]) AND page_key ~ '^page:[0-9]+$'
     GROUP BY catalog_url`,
    [retailerId, candidates.map(sf => sf.endpointUrl)],
  );
  const pagesByUrl = new Map(rows.map(r => [r.catalog_url, r]));
  const groups = new Map<string, CatalogSubfeedCheckpoint[]>();
  for (const sf of candidates) {
    const p = pagesByUrl.get(sf.endpointUrl);
    if (!p?.fingerprint || p.pages !== p.max_page || p.empty_pages > 0) continue;
    const endsAtDepthLimit = p.last_pages === 0 && p.max_page === shopifyLastAccessiblePage(sf.pageSize);
    if (p.last_pages > 1 || (p.last_pages === 0 && !endsAtDepthLimit)) continue;
    const key = `${sf.pageSize}|${p.pages}|${p.fingerprint}`;
    groups.set(key, [...(groups.get(key) ?? []), sf]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [leader, ...followers] = [...group].sort((a, b) => Number(a.id) - Number(b.id));
    for (const follower of followers) aliases.set(follower.id, leader!.id);
  }
  return aliases;
}

/**
 * Discovers Shopify collection sub-feeds and ingests them incrementally using
 * independent per-subfeed checkpoints without delisting unseen inventory.
 */
export async function runShopifyCollectionSubfeedsIngestion(
  entry: RetailerDirectoryEntry,
  http: PoliteHttpClient,
  shopify: ShopifyAdapter,
  options: {
    retailerId: string;
    originUrl: string;
    primaryEndpointUrl?: string;
    currency: string | null;
    pool: pg.Pool;
    workerId: string;
    pageSize: number;
    maxPagesPerSubfeed: number;
    refreshIntervalHours: number;
    extractedAt?: string;
    rediscover?: boolean;
    signal?: AbortSignal;
    /** P1 collection coverage planning; undefined keeps the P0 behaviour (every due collection). */
    collectionCoverage?: CollectionCoverageOptions;
    /**
     * P1 deadline mode: completed collections become due a deterministic per-collection lead before
     * their deadline, and due collections are taken earliest deadline first. Undefined keeps P0.
     */
    deadlineOrdering?: { leadMinMinutes: number; leadMaxMinutes: number };
  },
): Promise<SubfeedBatchRunResult> {
  const checkedAt = options.extractedAt ?? new Date().toISOString();
  const persistence = emptyPersistenceSummary();
  let subfeeds = await loadCatalogSubfeeds(options.retailerId, options.pool);
  let discoveredSubfeeds = 0;

  if (subfeeds.length === 0 || options.rediscover) {
    const rawFeeds = await discoverShopifyCollectionFeeds(http, options.originUrl, {
      maxPages: 5,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    discoveredSubfeeds = rawFeeds.length;
    const filtered = rawFeeds.filter(f => isEligibleTcgCollectionFeed(f.handle, f.title));
    const chosen = filtered.length > 0 ? filtered : rawFeeds;
    subfeeds = await upsertCatalogSubfeeds(options.retailerId, chosen, options.pool);
  }

  if (options.primaryEndpointUrl && !subfeeds.some(sf => sf.collectionHandle === "__root_head__")) {
    await upsertCatalogSubfeeds(
      options.retailerId,
      [
        {
          endpointUrl: options.primaryEndpointUrl,
          handle: "__root_head__",
          title: "Primary catalog head pages",
          productsCount: null,
          fitsUnder25kLimit: true,
        },
      ],
      options.pool,
    );
    subfeeds = await loadCatalogSubfeeds(options.retailerId, options.pool);
  }

  const intervalMs = options.refreshIntervalHours * 3_600_000;
  // Collections stored before the merchandise exclusions grew (toys, puzzles, scents...) are skipped
  // at schedule time too, unless the retailer has no eligible collection to fall back on.
  const isEligibleSubfeed = (sf: (typeof subfeeds)[number]) =>
    sf.collectionHandle === "__root_head__" || isEligibleTcgCollectionFeed(sf.collectionHandle ?? "", sf.collectionTitle ?? "");
  const hasEligibleSubfeed = subfeeds.some(sf => sf.collectionHandle !== "__root_head__" && isEligibleSubfeed(sf));
  const schedulable = (sf: (typeof subfeeds)[number]) => !hasEligibleSubfeed || isEligibleSubfeed(sf);
  // Duplicate collections are refreshed through their leader only (see findDuplicateSubfeeds).
  const aliases = await findDuplicateSubfeeds(options.retailerId, subfeeds.filter(schedulable), options.pool);
  const scheduledIds = new Set(subfeeds.filter(schedulable).map(sf => sf.id));
  // P1: a stored coverage deferral pushes a collection's deadline to its revalidation (or
  // reconciliation) time. The plan is recomputed from current evidence when it is older than its TTL.
  let coveragePlan: StoredCoveragePlanSummary | null = null;
  let coverageDeferrals = new Map<string, Date>();
  if (options.collectionCoverage) {
    coveragePlan = await planRetailerCollectionCoverage(options.pool, options.retailerId, subfeeds, {
      ...options.collectionCoverage,
      schedulable,
    });
    coverageDeferrals = await loadCoverageDeferrals(options.pool, options.retailerId);
  }
  const ownDeadline = (sf: (typeof subfeeds)[number], atMs: number): number | null => {
    let own = subfeedDeadlineMs(sf, intervalMs, atMs);
    if (own !== null && options.deadlineOrdering && isCompletedPassDeadline(sf)) {
      own -= subfeedLeadMs(sf.id, options.deadlineOrdering.leadMinMinutes, options.deadlineOrdering.leadMaxMinutes);
    }
    const deferredUntil = coverageDeferrals.get(sf.id);
    return own !== null && deferredUntil ? Math.max(own, deferredUntil.getTime()) : own;
  };
  const deadlineFor = (atMs: number) => (sf: (typeof subfeeds)[number]): number | null => {
    const own = ownDeadline(sf, atMs);
    const leaderId = aliases.get(sf.id);
    if (own === null || leaderId === undefined || !scheduledIds.has(leaderId)) return own;
    const anchor = sf.scanStartedAt ?? sf.lastSyncedAt;
    return anchor ? Math.max(own, anchor.getTime() + ALIAS_REVERIFY_MS) : own;
  };
  const startMs = Date.now();
  const dueSubfeeds = orderDueSubfeeds(
    subfeeds.filter(schedulable), intervalMs, startMs, deadlineFor(startMs), options.deadlineOrdering ? "DEADLINE" : "P0");
  const coverageDeferredSkipped = subfeeds.filter(sf => {
    if (!scheduledIds.has(sf.id) || !coverageDeferrals.has(sf.id)) return false;
    const own = subfeedDeadlineMs(sf, intervalMs, startMs);
    return own !== null && own <= startMs && !dueSubfeeds.includes(sf);
  }).length;
  const aliasedSubfeedsSkipped = subfeeds.filter(sf => {
    if (!scheduledIds.has(sf.id) || !aliases.has(sf.id)) return false;
    const own = subfeedDeadlineMs(sf, intervalMs, startMs);
    return own !== null && own <= startMs && !dueSubfeeds.includes(sf);
  }).length;
  let responseTooLargeAtMinimum = false;
  let learnedPageSize: number | null = null;

  let processedSubfeeds = 0;
  let pagesFetched = 0;
  let notModifiedPages = 0;
  let offersProcessedCount = 0;
  // Overlap measurement and repeat-write suppression across this run's collections (FRESH-FIX-1221).
  // An offer returned by two collections in the same run with an identical snapshot was already
  // persisted at this run's checkedAt: re-upserting it changes neither freshness nor price history.
  // Sub-feeds never delist, and every page still records its full key list as coverage evidence.
  // Only committed pages count as observed.
  const observedThisRun = new Map<string, string>();
  let crossCollectionRepeats = 0;
  let repeatWritesSkipped = 0;
  let lastErrorCode: TcgHttpErrorCode | null = null;
  let lastErrorMessage: string | null = null;
  let blockedByAccessRestriction = false;
  let retryAfterMs: number | null = null;
  let depthLimitedPasses = 0;

  for (const sf of dueSubfeeds) {
    if (options.signal?.aborted) break;

    // Fence both page commits and the final cursor update when a worker takes over.
    const isRootHead = sf.collectionHandle === "__root_head__";
    const effectiveSubPageSize = Math.min(250, Math.max(1, options.pageSize));
    const pageSizeChanged =
      (sf.scanStatus === "IN_PROGRESS" || sf.scanStatus === "CAPPED" || sf.scanStatus === "INTERRUPTED") &&
      sf.pageSize !== effectiveSubPageSize;
    // A pass that ended at the depth limit (stored as INTERRUPTED before this fix) is complete: the
    // next pass starts again at page 1. So does a retry, one interval later, after an unrelated
    // HTTP 400: resuming at the rejected page would leave every earlier page unrefreshed forever.
    const restartCompleted =
      pageSizeChanged || sf.scanStatus === "EXHAUSTED" || sf.scanStatus === "EMPTY" ||
      (sf.scanStatus === "INTERRUPTED" && classifySubfeedInterruption(sf) !== "RETRYABLE" &&
        classifySubfeedInterruption(sf) !== "RESPONSE_TOO_LARGE");
    const startPage = restartCompleted ? 1 : sf.nextPage;
    const startCursor = restartCompleted ? null : sf.nextCursor;
    // Claiming fences concurrent workers (generation) and, for a pass starting at page 1, records
    // the pass start that anchors this sub-feed's next deadline.
    const claimed = await options.pool.query<{ generation: number }>(
      `UPDATE catalog_subfeed_checkpoints
       SET scan_generation = scan_generation + 1,
           scan_started_at = CASE WHEN $6 THEN clock_timestamp() ELSE scan_started_at END
       WHERE id = $1 AND scan_generation = $2 AND next_page = $3
         AND next_cursor IS NOT DISTINCT FROM $4 AND scan_status = $5
       RETURNING scan_generation::int AS generation`,
      [sf.id, sf.scanGeneration, sf.nextPage, sf.nextCursor, sf.scanStatus, startPage === 1 && startCursor === null],
    );
    const generation = claimed.rows[0]?.generation;
    if (generation === undefined) continue;
    let validatorsInvalidated = false;
    // A new collection pass at a different page size than its stored pages describe: never send
    // those validators (they describe other product ranges); each fetched page overwrites its record.
    const collectionResized = !isRootHead && restartCompleted && sf.pageSize !== effectiveSubPageSize;
    const existingPageEtags = pageSizeChanged || collectionResized
      ? {}
      : await loadCheckpointPageEtags(options.retailerId, sf.endpointUrl, options.pool);
    const seedProductIds = restartCompleted ? [] : sf.boundaryProductIds;
    let latestBoundaryIds = [...seedProductIds];

    // Page-number pagination stops at the last page inside Shopify's depth limit for the page size
    // in use, so a request that can only be rejected with HTTP 400 is never sent. Cursor pagination
    // has no such limit.
    const pageNumberPaging = isRootHead || startCursor === null;
    const subfeedMaxPages = pageNumberPaging
      ? Math.min(Math.max(1, shopifyLastAccessiblePage(effectiveSubPageSize) - startPage + 1), options.maxPagesPerSubfeed)
      : options.maxPagesPerSubfeed;

    const feedRes = await shopify.ingestFeed(entry, {
      endpointUrl: sf.endpointUrl,
      currency: options.currency,
      maxPages: subfeedMaxPages,
      pageSize: Math.min(250, Math.max(1, options.pageSize)),
      startPage,
      startCursor,
      existingPageEtags,
      seedProductIds,
      collectionHint: sf.collectionTitle ?? sf.collectionHandle,
      collectOffers: false,
      extractedAt: checkedAt,
      ...(options.signal ? { signal: options.signal } : {}),
      onPage: async batch => {
        offersProcessedCount += batch.offers.length;
        if (batch.productIds.length > 0 && !batch.repeatedPageDetected) {
          latestBoundaryIds = batch.productIds.slice(-10);
        }
        const client = await options.pool.connect();
        let discard = false;
        try {
          await client.query("BEGIN");
          const batchPageSize = batch.pageSize ?? effectiveSubPageSize;
          const invalidate = batchPageSize !== effectiveSubPageSize && !validatorsInvalidated;
          if (invalidate) {
            await client.query(
              `DELETE FROM catalog_checkpoint_pages WHERE retailer_id = $1::bigint AND catalog_url = $2`,
              [options.retailerId, sf.endpointUrl],
            );
          }
          const scheduledAt = new Date(Date.now() - 10 - batch.pageNumber);
          const job = await createScrapeJob(
            { retailerId: options.retailerId, targetUrl: batch.requestUrl, scheduledAt },
            client,
          );
          const claim = await claimNextScrapeJob(
            { workerId: options.workerId, retailerId: options.retailerId, jobId: job.id },
            client,
          );
          if (!claim) throw new Error(`Failed to claim subfeed scrape job for ${batch.requestUrl}`);

          const pageOffers: TcgOffer[] = [];
          let pageRepeats = 0;
          let pageSkipped = 0;
          for (const offer of batch.offers) {
            const fingerprint = JSON.stringify(offer);
            const previous = observedThisRun.get(offer.offerKey);
            if (previous !== undefined) {
              pageRepeats++;
              if (previous === fingerprint) { pageSkipped++; continue; }
            }
            pageOffers.push(offer);
          }
          const batchSummary = await persistTcgOfferBatchInTransaction(
            {
              retailerId: options.retailerId,
              scrapeJobId: claim.id,
              catalogScope: sf.endpointUrl,
              scanGeneration: generation,
              checkedAt,
              offers: pageOffers,
              ...(batch.notModified ? { notModifiedOfferKeys: batch.cachedOfferKeys } : {}),
            },
            client,
          );
          const pageStatus = batch.hasMorePages
            ? "IN_PROGRESS"
            : batch.rawProductsCount === 0 && !batch.notModified
              ? "EMPTY"
              : "EXHAUSTED";
          await updateCatalogSubfeedCheckpointInTransaction(
            {
              subfeedId: sf.id,
              scanGeneration: generation,
              retailerId: options.retailerId,
              endpointUrl: sf.endpointUrl,
              scanStatus: pageStatus,
              nextPage: batch.hasMorePages ? batch.pageNumber + 1 : batch.pageNumber,
              pageSize: batchPageSize,
              nextCursor: batch.nextCursor,
              pagesFetchedDelta: 1,
              rawProductsDelta: batch.rawProductsCount,
              uniqueOffersDelta: batch.offers.length,
              boundaryProductIds: latestBoundaryIds,
              lastError: null,
              completed: pageStatus === "EXHAUSTED" || pageStatus === "EMPTY",
              updatedPage: {
                pageKey: batch.pageKey,
                etag: batch.etag,
                lastModified: batch.lastModified,
                isLastPage: !batch.hasMorePages,
                nextCursor: batch.nextCursor,
                offerKeys: batch.notModified ? batch.cachedOfferKeys : batch.offers.map(o => o.offerKey),
                notModified: batch.notModified,
              },
            },
            client,
          );
          await finalizeScrapeJob(claim, client);
          await client.query("COMMIT");
          if (invalidate) validatorsInvalidated = true;
          for (const offer of pageOffers) observedThisRun.set(offer.offerKey, JSON.stringify(offer));
          crossCollectionRepeats += pageRepeats;
          repeatWritesSkipped += pageSkipped;
          mergePersistenceSummary(persistence, batchSummary);
        } catch (error) {
          await client.query("ROLLBACK").catch(() => { discard = true; });
          throw error;
        } finally {
          client.release(discard);
        }
      },
    });

    processedSubfeeds++;
    pagesFetched += feedRes.pagesFetched;
    notModifiedPages += feedRes.notModifiedPages;

    // A pass that reached the last accessible page is complete. Also accept the platform's own
    // HTTP 400 at a position beyond the depth limit (e.g. a store with a slightly lower limit).
    const beyondDepth = (feedRes.nextCursor === null || isRootHead) &&
      isBeyondShopifyDepthLimit(feedRes.nextPage, feedRes.effectivePageSize);
    const depthLimitCompleted =
      !feedRes.blockedByAccessRestriction &&
      feedRes.errorCode !== "BUDGET_EXCEEDED" &&
      beyondDepth &&
      (feedRes.paginationStatus === "CAPPED" ||
        (feedRes.paginationStatus === "INTERRUPTED" && feedRes.errorCode === "HTTP" && /^HTTP 400\b/.test(feedRes.errorMessage ?? "")));
    const rootCompleted =
      isRootHead &&
      !feedRes.blockedByAccessRestriction &&
      feedRes.errorCode !== "BUDGET_EXCEEDED" &&
      (feedRes.paginationStatus === "EXHAUSTED" || depthLimitCompleted);
    const passCompleted = rootCompleted || depthLimitCompleted;
    if (feedRes.responseTooLargeAtMinimum) responseTooLargeAtMinimum = true;
    if ((feedRes.pageSizeReductions ?? 0) > 0 && !feedRes.responseTooLargeAtMinimum) {
      learnedPageSize = Math.min(learnedPageSize ?? 250, feedRes.effectivePageSize);
    }
    if (feedRes.effectivePageSize !== effectiveSubPageSize && !validatorsInvalidated) {
      await options.pool.query(
        `DELETE FROM catalog_checkpoint_pages WHERE retailer_id = $1::bigint AND catalog_url = $2`,
        [options.retailerId, sf.endpointUrl],
      );
    }
    const finalSubStatus = feedRes.blockedByAccessRestriction
      ? "BLOCKED"
      : passCompleted
        ? "EXHAUSTED"
        : feedRes.errorCode === "BUDGET_EXCEEDED"
          ? "CAPPED"
          : feedRes.paginationStatus;
    await updateCatalogSubfeedCheckpointInTransaction(
      {
        subfeedId: sf.id,
        scanGeneration: generation,
        retailerId: options.retailerId,
        endpointUrl: sf.endpointUrl,
        scanStatus: finalSubStatus,
        nextPage: passCompleted ? 1 : feedRes.nextPage,
        pageSize: feedRes.effectivePageSize,
        nextCursor: passCompleted ? null : feedRes.nextCursor,
        pagesFetchedDelta: 0,
        rawProductsDelta: 0,
        uniqueOffersDelta: 0,
        boundaryProductIds: latestBoundaryIds,
        lastError: feedRes.responseTooLargeAtMinimum
          ? `${RESPONSE_TOO_LARGE_AT_MINIMUM}: ${feedRes.errorMessage ?? "response exceeds size limit"}`
          : depthLimitCompleted && !isRootHead
            ? `${DEPTH_LIMIT_REACHED}: pass covered pages 1-${feedRes.nextPage - 1} at ${feedRes.effectivePageSize} per page ` +
              `(${(feedRes.nextPage - 1) * feedRes.effectivePageSize} products); later products are kept unchanged`
            : passCompleted
              ? null
              : feedRes.errorMessage,
        completed: finalSubStatus === "EXHAUSTED" || finalSubStatus === "EMPTY",
      },
      options.pool,
    );

    if (depthLimitCompleted && !isRootHead) depthLimitedPasses++;
    if (feedRes.blockedByAccessRestriction) {
      blockedByAccessRestriction = true;
      lastErrorCode = feedRes.errorCode ?? "ANTI_BOT_BLOCKED";
      lastErrorMessage = feedRes.errorMessage;
      break;
    }
    if (feedRes.errorCode === "RATE_LIMITED" || (feedRes.retryAfterMs ?? 0) > 0) {
      lastErrorCode = feedRes.errorCode ?? "RATE_LIMITED";
      lastErrorMessage = feedRes.errorMessage;
      retryAfterMs = feedRes.retryAfterMs ?? null;
      break;
    }
    if (feedRes.errorCode === "BUDGET_EXCEEDED") {
      lastErrorCode = "BUDGET_EXCEEDED";
      lastErrorMessage = feedRes.errorMessage;
      break;
    }
  }

  if (learnedPageSize !== null || responseTooLargeAtMinimum) {
    await options.pool.query(
      `UPDATE retailers
       SET max_response_page_size = CASE WHEN $2::int IS NULL THEN max_response_page_size
                                         ELSE LEAST(COALESCE(max_response_page_size, 250), $2::int) END,
           response_size_unsupported_at = CASE WHEN $3 THEN clock_timestamp() ELSE response_size_unsupported_at END,
           updated_at = clock_timestamp()
       WHERE id = $1::bigint`,
      [options.retailerId, learnedPageSize, responseTooLargeAtMinimum],
    );
  }

  const latestSubfeeds = await loadCatalogSubfeeds(options.retailerId, options.pool);
  const afterMs = Date.now();
  const deadlines = latestSubfeeds
    .filter(schedulable)
    .map(deadlineFor(afterMs))
    .filter((d): d is number => d !== null);
  const nextDueMs = deadlines.length > 0 ? Math.min(...deadlines) : null;
  const remainingPendingSubfeeds = latestSubfeeds.filter(
    sf => sf.scanStatus === "PENDING" || sf.scanStatus === "IN_PROGRESS" || sf.scanStatus === "CAPPED",
  ).length;
  const exhaustedSubfeeds = latestSubfeeds.filter(
    sf => sf.scanStatus === "EXHAUSTED" || sf.scanStatus === "EMPTY",
  ).length;

  return {
    discoveredSubfeeds,
    eligibleSubfeeds: latestSubfeeds.length,
    processedSubfeeds,
    exhaustedSubfeeds,
    remainingPendingSubfeeds,
    allSubfeedsExhausted: latestSubfeeds.length > 0 && exhaustedSubfeeds === latestSubfeeds.length,
    pagesFetched,
    notModifiedPages,
    offersProcessedCount,
    errorCode: lastErrorCode,
    errorMessage: lastErrorMessage,
    blockedByAccessRestriction,
    retryAfterMs,
    persistence,
    nextDueAt: nextDueMs === null ? null : new Date(Math.max(0, Number.isFinite(nextDueMs) ? nextDueMs : 0)),
    hasDueWork: nextDueMs !== null && nextDueMs <= afterMs,
    responseTooLargeAtMinimum,
    depthLimitedPasses,
    aliasedSubfeedsSkipped,
    coverageDeferredSkipped,
    coveragePlan,
    crossCollectionRepeats,
    repeatWritesSkipped,
  };
}
