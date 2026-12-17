import type pg from "pg";
import { claimNextScrapeJob, createScrapeJob } from "../repositories/scrapeJobRepository.js";
import {
  delistMissingScopeOffersInTransaction,
  finalizeScrapeJob,
  initOrValidateCatalogCheckpoint,
  persistTcgOfferBatchInTransaction,
  updateCatalogCheckpointInTransaction,
  updateRetailerDiscoveryMetadata,
  type BatchPersistenceSummary,
  type CachedRetailerDiscovery,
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
  ShopifyAdapter,
  type PageEtagEntry,
  type PaginationStatus,
  type ShopifyPageBatch,
} from "./shopifyAdapter.js";
import type { PoliteHttpClient, TcgHttpErrorCode } from "./tcgHttpClient.js";
import { WooCommerceAdapter } from "./woocommerceAdapter.js";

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
}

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
          scanStatus: status,
          nextPage: batch.hasMorePages ? batch.pageNumber + 1 : batch.pageNumber,
          nextCursor: batch.nextCursor,
          pagesFetchedDelta: 1,
          rawProductsDelta: batch.rawProductsCount,
          uniqueOffersDelta: batch.offers.length,
          pageEtags: params.pageEtags,
          boundaryProductIds: params.boundaryProductIds,
          lastError: params.lastError ?? null,
          completed: status === "EXHAUSTED" || status === "EMPTY",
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
  let startPage = 1;
  let startCursor: string | null = null;
  let existingPageEtags: Record<string, PageEtagEntry> = {};
  let seedProductIds: string[] = [];
  let scanGeneration = 1;
  let resumedMidScan = false;
  let resumeStartPage: number | null = null;
  let checkpointInvalidated = false;

  if (options.pool && options.retailerId && !options.dryRun) {
    const checkpoint = await initOrValidateCatalogCheckpoint(
      {
        retailerId: options.retailerId,
        catalogUrl: endpointUrl,
        pageSize: options.pageSize,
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
  }

  const runningEtags: Record<string, PageEtagEntry> = { ...existingPageEtags };
  let latestBoundaryIds = [...seedProductIds];
  let offersProcessedCount = 0;
  const categoryCounts: Record<string, number> = {};
  const gameCounts: Record<string, number> = {};

  const isWcApi = endpointUrl.includes("/wp-json/wc/store/");
  const isSitemapAdapter = !isWcApi && !endpointUrl.includes("products.json");
  const activeAdapter = isWcApi
    ? new WooCommerceAdapter(http)
    : isSitemapAdapter
      ? new JsonLdSitemapAdapter(http)
      : shopify;

  const adapterMaxPages = isSitemapAdapter ? Math.min(options.maxPages, 15) : options.maxPages;
  const adapterPageSize = isWcApi ? Math.min(options.pageSize, 100) : options.pageSize;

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
      const nextIsLast = !batch.hasMorePages && !batch.notModified ? true : runningEtags[batch.pageKey]?.isLastPage;
      runningEtags[batch.pageKey] = {
        etag: batch.etag,
        lastModified: batch.lastModified,
        ...(nextIsLast !== undefined ? { isLastPage: nextIsLast } : {}),
        offerKeys: batch.notModified ? batch.cachedOfferKeys : batch.offers.map(o => o.offerKey),
      };
      if (batch.productIds.length > 0 && !batch.repeatedPageDetected) {
        latestBoundaryIds = batch.productIds.slice(-10);
      }
      if (options.pool && options.retailerId && !options.dryRun) {
        const pageSummary = await persistPageAtomically(options.pool, {
          retailerId: options.retailerId,
          workerId,
          endpointUrl,
          scanGeneration,
          checkedAt,
          batch,
          pageEtags: runningEtags,
          boundaryProductIds: latestBoundaryIds,
        });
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
      feed.effectivePageSize,
      options.pool,
    );
    persistence.dbStatements++;
  }

  // Reconcile earlier pages on mutable numbered-page feeds before delisting
  // whenever an interrupted/capped scan resumed mid-catalog without cursor tokens.
  let reconciliationRan = false;
  let reconciledPages = 0;
  let reconciliationSucceeded = true;

  if (
    !options.signal?.aborted &&
    !isSitemapAdapter &&
    feed.paginationStatus === "EXHAUSTED" &&
    startPage > 1 &&
    !feed.usedContinuationToken
  ) {
    reconciliationRan = true;
    const pagesToReconcile = startPage - 1;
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
            forceScanStatus: "EXHAUSTED",
          });
          mergePersistenceSummary(persistence, recSummary);
        }
      },
    });
    if (recFeed.paginationStatus === "INTERRUPTED") {
      reconciliationSucceeded = false;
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
            ? "INTERRUPTED"
            : feed.paginationStatus;

      if (finalStatus === "EXHAUSTED" && reconciliationSucceeded) {
        persistence.delistedCount += await delistMissingScopeOffersInTransaction(
          options.retailerId,
          endpointUrl,
          scanGeneration,
          client,
        );
        persistence.dbStatements++;
      }

      await updateCatalogCheckpointInTransaction(
        {
          retailerId: options.retailerId,
          scanStatus: finalStatus,
          nextPage: feed.nextPage,
          nextCursor: feed.nextCursor,
          pagesFetchedDelta: 0,
          rawProductsDelta: 0,
          uniqueOffersDelta: 0,
          pageEtags: feed.pageEtags,
          boundaryProductIds: latestBoundaryIds,
          lastError: feed.errorMessage,
          resumedMidScan: finalStatus === "EXHAUSTED" ? false : resumedMidScan,
          resumeStartPage: finalStatus === "EXHAUSTED" ? null : resumeStartPage,
          completed: finalStatus === "EXHAUSTED" || finalStatus === "EMPTY",
        },
        client,
      );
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

  return {
    verification,
    paginationStatus: feed.paginationStatus,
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
    nextPage: feed.nextPage,
    nextCursor: feed.nextCursor,
    pageEtags: feed.pageEtags,
    boundaryProductIds: feed.boundaryProductIds,
    errorMessage: feed.errorMessage,
    errorCode: feed.errorCode ?? null,
    retryAfterMs: feed.retryAfterMs ?? null,
    blockedByAccessRestriction: feed.blockedByAccessRestriction,
    offers: feed.offers,
    offersProcessedCount: options.collectOffers === false ? offersProcessedCount : feed.offers.length,
    categoryCounts,
    gameCounts,
    persistence,
  };
}
