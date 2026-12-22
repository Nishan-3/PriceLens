import type { PlatformVerificationResult } from "../ingestion/platformDetector.js";
import type { PageEtagEntry } from "../ingestion/shopifyAdapter.js";
import type { QueryExecutor } from "../repositories/productRepository.js";
import { recordPriceObservation } from "../repositories/priceHistoryRepository.js";
import { completeScrapeJob, type ScrapeJob } from "../repositories/scrapeJobRepository.js";
import type { TcgOffer } from "../types/tcgListing.js";
import {
  areSetNamesCompatible,
  DISTINCT_REPRINT_COLLECTIONS,
  GENERIC_ERA_SET_CODES,
} from "./tcgComparison.js";

export type TcgPersistenceOutcome =
  | {
      status: "SAVED";
      productId: string;
      variantId: string;
      listingId: string;
      priceObservationId: string;
    }
  | {
      status: "PENDING";
      listingId: string;
      priceObservationId: string;
      reasons: string[];
    }
  | {
      status: "EXCLUDED";
      listingId: string;
      priceObservationId: string;
      reason: string;
    };

export type CatalogScanStatus =
  | "IN_PROGRESS"
  | "EXHAUSTED"
  | "CAPPED"
  | "INTERRUPTED"
  | "BLOCKED"
  | "EMPTY";

export interface CatalogScanCheckpoint {
  id: string;
  retailerId: string;
  catalogUrl: string;
  pageSize: number;
  scanGeneration: number;
  scanStatus: CatalogScanStatus;
  nextPage: number;
  nextCursor: string | null;
  resumedMidScan: boolean;
  resumeStartPage: number | null;
  pagesFetched: number;
  rawProductsSeen: number;
  uniqueOffersSeen: number;
  pageEtags: Record<string, PageEtagEntry>;
  boundaryProductIds: string[];
  lastError: string | null;
  invalidated?: boolean;
  /**
   * Generation at which the current full catalog traversal started (migration 020). Resumed passes
   * keep it; a new traversal (first scan, invalidation, refresh after completion) sets it. Null when
   * the column is absent or the traversal began before migration 020.
   */
  traversalGeneration?: number | null;
}

export interface BatchPersistenceSummary {
  dbStatements: number;
  saved: number;
  pending: number;
  excluded: number;
  listingsUpserted: number;
  freshnessRefreshedOnly: number;
  priceHistoryWritten: number;
  unchangedSnapshotsSkipped: number;
  delistedCount: number;
  /**
   * Listings that were stale (never checked, or last checked more than 24 hours before this check)
   * and are fresh after this write: the unit of freshness progress, unlike offers downloaded.
   */
  listingsNewlyFresh: number;
  pendingReasons: Record<string, number>;
  excludedReasons: Record<string, number>;
}

export interface PersistBatchInput {
  retailerId: string;
  scrapeJobId: string;
  catalogScope: string;
  scanGeneration: number;
  checkedAt: string;
  offers: readonly TcgOffer[];
  notModifiedOfferKeys?: readonly string[];
}

export interface UpdateCheckpointInput {
  retailerId: string;
  catalogUrl?: string;
  scanStatus: CatalogScanStatus;
  nextPage: number;
  nextCursor: string | null;
  pagesFetchedDelta: number;
  rawProductsDelta: number;
  uniqueOffersDelta: number;
  pageEtags?: Record<string, PageEtagEntry>;
  updatedPage?: {
    pageKey: string;
    etag: string | null;
    lastModified: string | null;
    isLastPage: boolean;
    nextCursor: string | null;
    offerKeys: string[];
    notModified?: boolean;
  };
  boundaryProductIds: readonly string[];
  lastError: string | null;
  resumedMidScan?: boolean;
  resumeStartPage?: number | null;
  completed?: boolean;
  /**
   * Page size that `nextPage` is expressed in. Set when the adapter changed page size mid-scan so the
   * checkpoint's page_size and next_page always describe the same product offset.
   */
  pageSize?: number;
}

export type SubfeedScanStatus =
  | "PENDING"
  | "IN_PROGRESS"
  | "EXHAUSTED"
  | "CAPPED"
  | "INTERRUPTED"
  | "BLOCKED"
  | "EMPTY";

export interface CatalogSubfeedCheckpoint {
  id: string;
  retailerId: string;
  endpointUrl: string;
  collectionHandle: string | null;
  collectionTitle: string | null;
  reportedProductsCount: number | null;
  fitsUnder25kLimit: boolean;
  scanGeneration: number;
  scanStatus: SubfeedScanStatus;
  nextPage: number;
  pageSize: number;
  nextCursor: string | null;
  pagesFetched: number;
  rawProductsSeen: number;
  uniqueOffersSeen: number;
  boundaryProductIds: string[];
  lastError: string | null;
  lastSyncedAt: Date | null;
  /** When the current (or last completed) pass started at page 1; null before migration 016 data. */
  scanStartedAt: Date | null;
  updatedAt: Date | null;
  /** When the sub-feed was discovered: a never-scanned sub-feed has been waiting since then. */
  createdAt: Date | null;
}

export interface CachedRetailerDiscovery {
  retailerId: string;
  slug: string;
  discoveryStatus: PlatformVerificationResult["status"] | "UNVERIFIED";
  discoveryEndpoint: string | null;
  discoveryCurrency: string | null;
  discoveryReason: string | null;
  preferredPageSize: number | null;
}

function normKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ");
}

/**
 * JS mirror of SQL tcg_canonical_set_identity() (migration 014): the set code is the identity,
 * except reprint collections (The List, Mystery Booster...) and generic era codes (XY, EX...),
 * which are scoped by code and name together.
 */
export function canonicalSetKey(normSetCode: string | null, normSetName: string | null): string {
  const useScoped =
    (normSetName !== null && DISTINCT_REPRINT_COLLECTIONS.has(normSetName)) ||
    (normSetCode !== null && GENERIC_ERA_SET_CODES.has(normSetCode));
  return useScoped ? `${normSetCode ?? ""}|${normSetName ?? ""}` : (normSetCode ?? normSetName ?? "");
}

/**
 * Picks the canonical single for an offer among same-name, same-number candidates.
 * Several compatible candidates are only resolved when exactly one carries the offer's own
 * canonical set key (the row the unique index assigns); otherwise the offer stays ambiguous.
 */
export function selectCompatibleTcgItem<T extends { productId: string; setCode: string | null; setName: string | null }>(
  offerSetCode: string | null,
  offerSetName: string | null,
  candidates: T[],
): { productId?: string; ambiguous: boolean } {
  const compatible = candidates.filter(c => isCandidateTcgItemCompatible(offerSetCode, offerSetName, c.setCode, c.setName));
  if (compatible.length <= 1) return { ...(compatible[0] ? { productId: compatible[0].productId } : {}), ambiguous: false };
  const offerKey = canonicalSetKey(offerSetCode ? normKey(offerSetCode) : null, offerSetName ? normKey(offerSetName) : null);
  const exact = compatible.filter(c =>
    canonicalSetKey(c.setCode ? normKey(c.setCode) : null, c.setName ? normKey(c.setName) : null) === offerKey);
  return exact.length === 1 ? { productId: exact[0]!.productId, ambiguous: false } : { ambiguous: true };
}

function getCanonicalItemKey(offer: TcgOffer): string {
  const isSingle = offer.category === "SINGLE";
  const itemName = (isSingle ? offer.cardName : offer.title) ?? offer.title;
  const normName = normKey(itemName);
  if (!isSingle) {
    return `SEALED|${offer.game}|${normName}`;
  }
  const normSetCode = offer.setCode ? normKey(offer.setCode) : null;
  const normSetName = offer.setName ? normKey(offer.setName) : null;
  const setKey = canonicalSetKey(normSetCode, normSetName);
  const normNum = normKey(offer.collectorNumber ?? "").replace(/^#/, "");
  return `SINGLE|${offer.game}|${setKey}|${normNum}|${normName}`;
}

export function isCandidateTcgItemCompatible(
  offerSetCode: string | null,
  offerSetName: string | null,
  dbSetCode: string | null,
  dbSetName: string | null,
): boolean {
  const leftName = offerSetName ? normKey(offerSetName) : "";
  const rightName = dbSetName ? normKey(dbSetName) : "";
  const normDbCode = dbSetCode ? normKey(dbSetCode) : "";
  if (rightName && DISTINCT_REPRINT_COLLECTIONS.has(rightName) && !leftName && normDbCode !== "plst") {
    return false;
  }
  if (!leftName || !rightName) return true;
  // Same specific set code on both sides identifies the set; only the name spelling differs
  // ("Strixhaven: Mystical Archive" vs "Strixhaven: School of Mages Mystical Archive"). Reprint
  // collections and generic era codes still require compatible names, matching migration 014.
  const normOfferCode = offerSetCode ? normKey(offerSetCode) : "";
  if (
    normOfferCode &&
    normOfferCode === normDbCode &&
    !GENERIC_ERA_SET_CODES.has(normOfferCode) &&
    !DISTINCT_REPRINT_COLLECTIONS.has(leftName) &&
    !DISTINCT_REPRINT_COLLECTIONS.has(rightName)
  ) {
    return true;
  }
  const code = normKey(offerSetCode ?? dbSetCode ?? "");
  return areSetNamesCompatible(code, leftName, rightName);
}

function getCanonicalVariantKey(productId: string, offer: TcgOffer): string {
  const normLanguage = offer.language ? normKey(offer.language) : "";
  const normFinish = offer.finish ? normKey(offer.finish) : "";
  return `${productId}|${normLanguage}|${normFinish}`;
}

export function getUnresolvedReasons(offer: TcgOffer): string[] {
  const reasons: string[] = [];
  if (offer.game === "UNKNOWN") reasons.push("unknown_game");
  if (offer.currency === "UNKNOWN") reasons.push("unknown_currency");

  if (offer.category === "SINGLE") {
    if (!offer.cardName) reasons.push("missing_card_name");
    if (!offer.setCode && !offer.setName) reasons.push("missing_set");
    if (!offer.collectorNumber) reasons.push("missing_collector_number");
    if (!offer.language) reasons.push("missing_language");
    if (!offer.finish) reasons.push("missing_finish");
    if (offer.isGraded) {
      if (!offer.gradingCompany) reasons.push("missing_grading_company");
      if (!offer.grade) reasons.push("missing_grade");
    } else if (!offer.condition || offer.condition === "UNKNOWN" || offer.condition === "SEALED") {
      reasons.push("unknown_condition");
    }
  } else if (offer.category === "SEALED") {
    if (!offer.language) reasons.push("missing_language");
    if (offer.condition !== "SEALED") reasons.push("unknown_sealed_condition");
  }

  return reasons;
}

function resolveCardConditionForDb(offer: TcgOffer): TcgOffer["condition"] {
  if (offer.category === "SINGLE") {
    return offer.isGraded ? null : (offer.condition ?? "UNKNOWN");
  }
  if (offer.category === "SEALED") {
    return offer.condition === "SEALED" ? "SEALED" : "UNKNOWN";
  }
  return null;
}

async function getOrCreateTcgItemAndVariant(
  offer: TcgOffer,
  db: QueryExecutor,
): Promise<{ productId: string; variantId: string } | null> {
  const isSingle = offer.category === "SINGLE";
  const itemName = (isSingle ? offer.cardName : offer.title) ?? offer.title;
  const normName = normKey(itemName);
  const setCode = offer.setCode ?? null;
  const normSetCode = setCode ? normKey(setCode) : null;
  const setName = offer.setName ?? null;
  const normSetName = setName ? normKey(setName) : null;
  const collectorNumber = isSingle ? (offer.collectorNumber ?? null) : null;
  const normNumber = collectorNumber ? normKey(collectorNumber).replace(/^#/, "") : null;

  const findCompatibleSingle = async (): Promise<{ productId?: string | undefined; ambiguous: boolean }> => {
    const existing = await db.query<{ productId: string; setCode: string | null; setName: string | null }>(
      `SELECT product_id::text AS "productId", set_code AS "setCode", set_name AS "setName"
       FROM tcg_items
       WHERE product_category = 'SINGLE'
         AND game = $1
         AND (
           COALESCE(normalized_set_code, normalized_set_name) = $2
           OR ($5::text IS NOT NULL AND normalized_set_name = $5
               AND ($6::text IS NULL OR normalized_set_code IS NULL OR normalized_set_code = $6))
         )
         AND normalized_collector_number = $3
         AND normalized_name = $4`,
      [offer.game, normSetCode ?? normSetName, normNumber, normName, normSetName, normSetCode],
    );
    return selectCompatibleTcgItem(setCode, setName, existing.rows);
  };

  let productId: string | undefined;
  if (isSingle) {
    const found = await findCompatibleSingle();
    if (found.ambiguous) return null;
    productId = found.productId;
  } else {
    const existing = await db.query<{ productId: string }>(
      `SELECT product_id::text AS "productId"
       FROM tcg_items
       WHERE product_category = 'SEALED'
         AND game = $1
         AND normalized_name = $2`,
      [offer.game, normName],
    );
    productId = existing.rows[0]?.productId;
  }

  if (!productId) {
    const productInsert = await db.query<{ id: string }>(
      `INSERT INTO products (product_type, name)
       VALUES ('TCG', $1)
       RETURNING id::text AS id`,
      [itemName],
    );
    const createdProductId = productInsert.rows[0]?.id;
    if (!createdProductId) throw new Error("Failed to insert TCG product");

    const itemInsert = await db.query<{ productId: string }>(
      `INSERT INTO tcg_items (
         product_id, game, product_category, name, normalized_name,
         set_code, normalized_set_code, set_name, normalized_set_name,
         collector_number, normalized_collector_number
       ) VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT DO NOTHING
       RETURNING product_id::text AS "productId"`,
      [
        createdProductId,
        offer.game,
        offer.category,
        itemName,
        normName,
        setCode,
        normSetCode,
        setName,
        normSetName,
        collectorNumber,
        normNumber,
      ],
    );

    if (itemInsert.rows[0]?.productId) {
      productId = itemInsert.rows[0].productId;
    } else {
      await db.query("DELETE FROM products WHERE id = $1::bigint", [createdProductId]);
      if (isSingle) {
        const found = await findCompatibleSingle();
        if (found.ambiguous || !found.productId) return null;
        productId = found.productId;
      } else {
        const reread = await db.query<{ productId: string }>(
          `SELECT product_id::text AS "productId"
           FROM tcg_items
           WHERE product_category = 'SEALED'
             AND game = $1
             AND normalized_name = $2`,
          [offer.game, normName],
        );
        productId = reread.rows[0]?.productId;
        if (!productId) throw new Error("Failed to resolve tcg_items row");
      }
    }
  }

  const language = offer.language ?? null;
  const normLanguage = language ? normKey(language) : "";
  const finish = offer.finish ?? null;
  const normFinish = finish ? normKey(finish) : "";

  const existingVariant = await db.query<{ variantId: string }>(
    `SELECT variant_id::text AS "variantId"
     FROM tcg_item_variants
     WHERE product_id = $1::bigint AND normalized_language = $2 AND normalized_finish = $3`,
    [productId, normLanguage, normFinish],
  );
  let variantId = existingVariant.rows[0]?.variantId;

  if (!variantId) {
    const pvInsert = await db.query<{ id: string }>(
      `INSERT INTO product_variants (product_id, product_type, image_url)
       VALUES ($1::bigint, 'TCG', $2)
       RETURNING id::text AS id`,
      [productId, offer.imageUrl],
    );
    const createdVariantId = pvInsert.rows[0]?.id;
    if (!createdVariantId) throw new Error("Failed to insert TCG product_variant");

    const cardVarInsert = await db.query<{ variantId: string }>(
      `INSERT INTO tcg_item_variants (
         variant_id, product_id, language, normalized_language, finish, normalized_finish
       ) VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6)
       ON CONFLICT ON CONSTRAINT uq_tcg_item_variants_identity DO NOTHING
       RETURNING variant_id::text AS "variantId"`,
      [createdVariantId, productId, language, normLanguage, finish, normFinish],
    );

    if (cardVarInsert.rows[0]?.variantId) {
      variantId = cardVarInsert.rows[0].variantId;
    } else {
      await db.query("DELETE FROM product_variants WHERE id = $1::bigint", [createdVariantId]);
      const reread = await db.query<{ variantId: string }>(
        `SELECT variant_id::text AS "variantId"
         FROM tcg_item_variants
         WHERE product_id = $1::bigint AND normalized_language = $2 AND normalized_finish = $3`,
        [productId, normLanguage, normFinish],
      );
      variantId = reread.rows[0]?.variantId;
      if (!variantId) throw new Error("Failed to resolve tcg_item_variants row");
    }
  }

  return { productId, variantId };
}

/**
 * Legacy single-offer persistence (used by 003 tests and offline baseline comparison).
 */
/** Key for a retailer placeholder price: currency and exact minor-unit amount. */
export function placeholderPriceKey(currency: string | null | undefined, priceCents: number): string {
  return `${(currency ?? "").toUpperCase()}:${priceCents}`;
}

/**
 * Confirmed source-specific placeholder prices for one retailer (migration 016). An offer at one of
 * these exact values is persisted for evidence but kept inactive, exactly like a zero price, so it
 * never reaches search, offers, rollups or comparisons. Schemas without the registry have none.
 */
export async function loadRetailerPricePlaceholders(retailerId: string, db: QueryExecutor): Promise<Set<string>> {
  if (!(await hasOptionalTable("retailer_price_placeholders", db))) return new Set();
  const { rows } = await db.query<{ currency: string; price_cents: string }>(
    `SELECT currency, price_cents::text AS price_cents FROM retailer_price_placeholders WHERE retailer_id = $1::bigint`,
    [retailerId],
  );
  return new Set(rows.map(r => placeholderPriceKey(r.currency, Number(r.price_cents))));
}

/** A price may become an active, public price only if it is positive and not a known placeholder. */
export function isPublishablePrice(priceCents: number, currency: string | null | undefined, placeholders: ReadonlySet<string>): boolean {
  return Number.isSafeInteger(priceCents) && priceCents > 0 && !placeholders.has(placeholderPriceKey(currency, priceCents));
}

export async function persistTcgOfferInTransaction(
  claim: ScrapeJob,
  offer: TcgOffer,
  db: QueryExecutor,
): Promise<TcgPersistenceOutcome> {
  const isAccessoryOrUnknown = offer.category === "ACCESSORY" || offer.category === "UNKNOWN";
  const unresolvedReasons = isAccessoryOrUnknown ? [] : getUnresolvedReasons(offer);
  const canMatch = !isAccessoryOrUnknown && unresolvedReasons.length === 0;

  let resolved: { productId: string; variantId: string } | null = null;
  let identityCollision = false;
  if (canMatch) {
    resolved = await getOrCreateTcgItemAndVariant(offer, db);
    if (!resolved) identityCollision = true;
  }

  const directUrl = offer.variantUrl ?? offer.productUrl;
  const cardCondition = resolveCardConditionForDb(offer);
  const placeholders = await loadRetailerPricePlaceholders(claim.retailerId, db);
  const isActive = !isAccessoryOrUnknown && isPublishablePrice(offer.priceCents, offer.currency, placeholders);
  const matchStatus = canMatch && resolved ? "MATCH" : "PENDING";

  const { rows: listingRows } = await db.query<{ id: string }>(
    `INSERT INTO listings (
       retailer_id, variant_id, listing_domain, game, product_category,
       offer_key, external_offer_id, title,
       card_name, set_code, set_name, collector_number, language, finish,
       is_graded, card_condition, grading_company, grade,
       condition, url, image_url, match_status, is_active, first_seen_at, last_seen_at
     ) VALUES (
       $1::bigint, $2::bigint, 'TCG', $3, $4,
       $5, $6, $7,
       $8, $9, $10, $11, $12, $13,
       $14, $15, $16, $17,
       'UNKNOWN', $18, $19, $20, $21, $22::timestamptz, $22::timestamptz
     )
     ON CONFLICT ON CONSTRAINT uq_listings_retailer_offer DO UPDATE SET
       variant_id = EXCLUDED.variant_id,
       game = EXCLUDED.game,
       product_category = EXCLUDED.product_category,
       external_offer_id = EXCLUDED.external_offer_id,
       title = EXCLUDED.title,
       card_name = EXCLUDED.card_name,
       set_code = EXCLUDED.set_code,
       set_name = EXCLUDED.set_name,
       collector_number = EXCLUDED.collector_number,
       language = EXCLUDED.language,
       finish = EXCLUDED.finish,
       is_graded = EXCLUDED.is_graded,
       card_condition = EXCLUDED.card_condition,
       grading_company = EXCLUDED.grading_company,
       grade = EXCLUDED.grade,
       url = EXCLUDED.url,
       image_url = COALESCE(EXCLUDED.image_url, listings.image_url),
       match_status = EXCLUDED.match_status,
       is_active = EXCLUDED.is_active,
       last_seen_at = GREATEST(listings.last_seen_at, EXCLUDED.last_seen_at),
       updated_at = clock_timestamp()
     WHERE listings.listing_domain = 'TCG' AND listings.last_seen_at < EXCLUDED.last_seen_at
     RETURNING id::text AS id`,
    [
      claim.retailerId,
      resolved?.variantId ?? null,
      offer.game,
      offer.category,
      offer.offerKey,
      offer.externalVariantId,
      offer.title,
      offer.cardName,
      offer.setCode,
      offer.setName,
      offer.collectorNumber,
      offer.language,
      offer.finish,
      offer.isGraded,
      cardCondition,
      offer.gradingCompany,
      offer.grade,
      directUrl,
      offer.imageUrl,
      matchStatus,
      isActive,
      offer.extractedAt,
    ],
  );

  const listingId = listingRows[0]?.id;
  if (!listingId) throw new Error("Stale or conflicting TCG observation");

  const observation = await recordPriceObservation(
    {
      retailerId: claim.retailerId,
      listingId,
      scrapeJobId: claim.id,
      priceCents: offer.priceCents,
      shippingCents: offer.shippingCents,
      currency: offer.currency,
      inStock: offer.inStock,
      observedAt: offer.extractedAt,
    },
    db,
  );

  if (isAccessoryOrUnknown) {
    return {
      status: "EXCLUDED",
      listingId,
      priceObservationId: observation.id,
      reason: `excluded_category:${offer.category}`,
    };
  }

  if (canMatch && resolved) {
    return {
      status: "SAVED",
      productId: resolved.productId,
      variantId: resolved.variantId,
      listingId,
      priceObservationId: observation.id,
    };
  }

  return {
    status: "PENDING",
    listingId,
    priceObservationId: observation.id,
    reasons: identityCollision ? [...unresolvedReasons, "ambiguous_set_identity_collision"] : unresolvedReasons,
  };
}

function toLifecycleStatus(status: PlatformVerificationResult["status"]): string {
  if (status === "BLOCKED") return "REQUIRES_AUTHORIZED_ACCESS";
  if (status === "NEEDS_NEW_ADAPTER") return "REQUIRES_ADAPTER";
  if (status === "UNREACHABLE_OR_ERROR") return "TEMPORARILY_UNAVAILABLE";
  return "DISCOVERED";
}

export async function updateRetailerDiscoveryMetadata(
  retailerId: string,
  verification: Pick<PlatformVerificationResult, "platform" | "status" | "discoveryEndpoint" | "currency" | "detectedFramework" | "reason">,
  preferredPageSize: number | null,
  db: QueryExecutor,
): Promise<void> {
  await db.query(
    `UPDATE retailers
     SET platform = $2,
         discovery_status = $3,
         discovery_endpoint = $4,
         discovery_currency = $5,
         discovery_reason = $6,
         discovery_checked_at = clock_timestamp(),
         preferred_page_size = COALESCE($7::int, preferred_page_size),
         retailer_lifecycle_status = $8,
         adapter_family = COALESCE($9, adapter_family),
         updated_at = clock_timestamp()
     WHERE id = $1::bigint`,
    [
      retailerId,
      verification.platform,
      verification.status,
      verification.discoveryEndpoint,
      verification.currency,
      verification.reason,
      preferredPageSize,
      toLifecycleStatus(verification.status),
      verification.detectedFramework ?? verification.platform,
    ],
  );
}

export async function loadRetailerDiscoveryCache(
  db: QueryExecutor,
): Promise<Map<string, CachedRetailerDiscovery>> {
  const { rows } = await db.query<CachedRetailerDiscovery>(
    `SELECT id::text AS "retailerId",
            slug,
            discovery_status AS "discoveryStatus",
            discovery_endpoint AS "discoveryEndpoint",
            discovery_currency AS "discoveryCurrency",
            discovery_reason AS "discoveryReason",
            preferred_page_size AS "preferredPageSize"
     FROM retailers`,
  );
  return new Map(rows.map(row => [row.slug, row]));
}

async function hasOptionalTable(tableName: string, db: QueryExecutor): Promise<boolean> {
  const { rows } = await db.query<{ exists: boolean }>(
    `SELECT to_regclass($1) IS NOT NULL AS exists`,
    [tableName],
  );
  return Boolean(rows[0]?.exists);
}

export async function loadCheckpointPageEtags(
  retailerId: string,
  catalogUrl: string,
  db: QueryExecutor,
  legacyJsonb?: Record<string, PageEtagEntry>,
): Promise<Record<string, PageEtagEntry>> {
  const hasPagesTable = await hasOptionalTable("catalog_checkpoint_pages", db);
  if (!hasPagesTable) {
    return legacyJsonb ?? {};
  }
  const { rows } = await db.query<{
    pageKey: string;
    etag: string | null;
    lastModified: string | null;
    isLastPage: boolean;
    nextCursor: string | null;
    offerKeys: string[];
  }>(
    `SELECT page_key AS "pageKey",
            etag,
            last_modified AS "lastModified",
            is_last_page AS "isLastPage",
            next_cursor AS "nextCursor",
            offer_keys AS "offerKeys"
     FROM catalog_checkpoint_pages
     WHERE retailer_id = $1::bigint
       AND catalog_url = $2`,
    [retailerId, catalogUrl],
  );
  if (rows.length === 0 && legacyJsonb && Object.keys(legacyJsonb).length > 0) {
    return legacyJsonb;
  }
  const out: Record<string, PageEtagEntry> = {};
  for (const row of rows) {
    out[row.pageKey] = {
      etag: row.etag,
      lastModified: row.lastModified,
      isLastPage: row.isLastPage,
      nextCursor: row.nextCursor,
      offerKeys: row.offerKeys ?? [],
    };
  }
  return out;
}

export async function upsertCheckpointPageInTransaction(
  input: {
    retailerId: string;
    catalogUrl: string;
    pageKey: string;
    etag: string | null;
    lastModified: string | null;
    isLastPage: boolean;
    nextCursor: string | null;
    offerKeys: readonly string[];
    notModified?: boolean;
  },
  db: QueryExecutor,
): Promise<void> {
  if (!(await hasOptionalTable("catalog_checkpoint_pages", db))) return;
  if (input.notModified) {
    await db.query(
      `UPDATE catalog_checkpoint_pages
       SET is_last_page = $4,
           next_cursor = COALESCE($5, next_cursor),
           updated_at = clock_timestamp()
       WHERE retailer_id = $1::bigint
         AND catalog_url = $2
         AND page_key = $3
         AND (is_last_page IS DISTINCT FROM $4 OR next_cursor IS DISTINCT FROM COALESCE($5, next_cursor))`,
      [input.retailerId, input.catalogUrl, input.pageKey, input.isLastPage, input.nextCursor],
    );
    return;
  }
  await db.query(
    `INSERT INTO catalog_checkpoint_pages (
       retailer_id, catalog_url, page_key, etag, last_modified, is_last_page, next_cursor, offer_keys, updated_at
     ) VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8::text[], clock_timestamp())
     ON CONFLICT (retailer_id, catalog_url, page_key) DO UPDATE SET
       etag = EXCLUDED.etag,
       last_modified = EXCLUDED.last_modified,
       is_last_page = EXCLUDED.is_last_page,
       next_cursor = EXCLUDED.next_cursor,
       offer_keys = EXCLUDED.offer_keys,
       updated_at = clock_timestamp()`,
    [
      input.retailerId,
      input.catalogUrl,
      input.pageKey,
      input.etag,
      input.lastModified,
      input.isLastPage,
      input.nextCursor,
      [...input.offerKeys],
    ],
  );
}

export async function loadAllCatalogCheckpoints(
  db: QueryExecutor,
): Promise<Map<string, CatalogScanCheckpoint>> {
  const { rows } = await db.query<CatalogScanCheckpoint>(
    `SELECT id::text AS id,
            retailer_id::text AS "retailerId",
            catalog_url AS "catalogUrl",
            page_size AS "pageSize",
            scan_generation::int AS "scanGeneration",
            scan_status AS "scanStatus",
            next_page::int AS "nextPage",
            next_cursor AS "nextCursor",
            resumed_mid_scan AS "resumedMidScan",
            resume_start_page::int AS "resumeStartPage",
            pages_fetched::int AS "pagesFetched",
            raw_products_seen::int AS "rawProductsSeen",
            unique_offers_seen::int AS "uniqueOffersSeen",
            page_etags AS "pageEtags",
            boundary_product_ids AS "boundaryProductIds",
            last_error AS "lastError"
     FROM catalog_scan_checkpoints`,
  );
  for (const row of rows) {
    row.pageEtags = await loadCheckpointPageEtags(row.retailerId, row.catalogUrl, db, row.pageEtags);
  }
  return new Map(rows.map(row => [row.retailerId, row]));
}

export async function initOrValidateCatalogCheckpoint(
  input: {
    retailerId: string;
    catalogUrl: string;
    pageSize: number;
    forceRestart?: boolean;
  },
  db: QueryExecutor,
): Promise<CatalogScanCheckpoint> {
  const { rows: existingRows } = await db.query<CatalogScanCheckpoint>(
    `SELECT id::text AS id,
            retailer_id::text AS "retailerId",
            catalog_url AS "catalogUrl",
            page_size AS "pageSize",
            scan_generation::int AS "scanGeneration",
            scan_status AS "scanStatus",
            next_page::int AS "nextPage",
            next_cursor AS "nextCursor",
            resumed_mid_scan AS "resumedMidScan",
            resume_start_page::int AS "resumeStartPage",
            pages_fetched::int AS "pagesFetched",
            raw_products_seen::int AS "rawProductsSeen",
            unique_offers_seen::int AS "uniqueOffersSeen",
            page_etags AS "pageEtags",
            boundary_product_ids AS "boundaryProductIds",
            last_error AS "lastError"
     FROM catalog_scan_checkpoints
     WHERE retailer_id = $1::bigint`,
    [input.retailerId],
  );
  const existing = existingRows[0];

  if (!existing) {
    const { rows: created } = await db.query<CatalogScanCheckpoint>(
      `INSERT INTO catalog_scan_checkpoints (
         retailer_id, catalog_url, page_size, scan_generation, scan_status, next_page
       ) VALUES ($1::bigint, $2, $3::int, 1, 'IN_PROGRESS', 1)
       RETURNING id::text AS id,
                 retailer_id::text AS "retailerId",
                 catalog_url AS "catalogUrl",
                 page_size AS "pageSize",
                 scan_generation::int AS "scanGeneration",
                 scan_status AS "scanStatus",
                 next_page::int AS "nextPage",
                 next_cursor AS "nextCursor",
                 resumed_mid_scan AS "resumedMidScan",
                 resume_start_page::int AS "resumeStartPage",
                 pages_fetched::int AS "pagesFetched",
                 raw_products_seen::int AS "rawProductsSeen",
                 unique_offers_seen::int AS "uniqueOffersSeen",
                 page_etags AS "pageEtags",
                 boundary_product_ids AS "boundaryProductIds",
                 last_error AS "lastError"`,
      [input.retailerId, input.catalogUrl, input.pageSize],
    );
    return withTraversalStart({ ...created[0]!, invalidated: false }, input.retailerId, db);
  }

  const invalidated =
    Boolean(input.forceRestart) ||
    existing.catalogUrl !== input.catalogUrl ||
    existing.pageSize !== input.pageSize;

  if (invalidated) {
    if (await hasOptionalTable("catalog_checkpoint_pages", db)) {
      await db.query(
        `DELETE FROM catalog_checkpoint_pages WHERE retailer_id = $1::bigint AND catalog_url = $2`,
        [input.retailerId, existing.catalogUrl],
      );
    }
    const { rows: reset } = await db.query<CatalogScanCheckpoint>(
      `UPDATE catalog_scan_checkpoints
       SET catalog_url = $2,
           page_size = $3::int,
           scan_generation = scan_generation + 1,
           scan_status = 'IN_PROGRESS',
           next_page = 1,
           next_cursor = NULL,
           resumed_mid_scan = FALSE,
           resume_start_page = NULL,
           pages_fetched = 0,
           raw_products_seen = 0,
           unique_offers_seen = 0,
           page_etags = '{}'::jsonb,
           boundary_product_ids = '[]'::jsonb,
           last_error = NULL,
           started_at = clock_timestamp(),
           completed_at = NULL,
           updated_at = clock_timestamp()
       WHERE retailer_id = $1::bigint
       RETURNING id::text AS id,
                 retailer_id::text AS "retailerId",
                 catalog_url AS "catalogUrl",
                 page_size AS "pageSize",
                 scan_generation::int AS "scanGeneration",
                 scan_status AS "scanStatus",
                 next_page::int AS "nextPage",
                 next_cursor AS "nextCursor",
                 resumed_mid_scan AS "resumedMidScan",
                 resume_start_page::int AS "resumeStartPage",
                 pages_fetched::int AS "pagesFetched",
                 raw_products_seen::int AS "rawProductsSeen",
                 unique_offers_seen::int AS "uniqueOffersSeen",
                 page_etags AS "pageEtags",
                 boundary_product_ids AS "boundaryProductIds",
                 last_error AS "lastError"`,
      [input.retailerId, input.catalogUrl, input.pageSize],
    );
    return withTraversalStart({ ...reset[0]!, invalidated: true }, input.retailerId, db);
  }

  if (
    existing.scanStatus === "CAPPED" ||
    existing.scanStatus === "INTERRUPTED" ||
    existing.scanStatus === "IN_PROGRESS"
  ) {
    const resumeMid = (existing.nextPage > 1 && existing.nextCursor === null) || existing.resumedMidScan;
    const resumeStartPage = existing.resumeStartPage ?? (existing.nextPage > 1 ? existing.nextPage : null);
    const { rows: resumed } = await db.query<CatalogScanCheckpoint>(
      `UPDATE catalog_scan_checkpoints
       SET scan_generation = scan_generation + 1,
           scan_status = 'IN_PROGRESS',
           resumed_mid_scan = $2,
           resume_start_page = $3,
           last_error = NULL,
           updated_at = clock_timestamp()
       WHERE retailer_id = $1::bigint
       RETURNING id::text AS id,
                 retailer_id::text AS "retailerId",
                 catalog_url AS "catalogUrl",
                 page_size AS "pageSize",
                 scan_generation::int AS "scanGeneration",
                 scan_status AS "scanStatus",
                 next_page::int AS "nextPage",
                 next_cursor AS "nextCursor",
                 resumed_mid_scan AS "resumedMidScan",
                 resume_start_page::int AS "resumeStartPage",
                 pages_fetched::int AS "pagesFetched",
                 raw_products_seen::int AS "rawProductsSeen",
                 unique_offers_seen::int AS "uniqueOffersSeen",
                 page_etags AS "pageEtags",
                 boundary_product_ids AS "boundaryProductIds",
                 last_error AS "lastError"`,
      [input.retailerId, resumeMid, resumeStartPage],
    );
    const cp = resumed[0]!;
    cp.pageEtags = await loadCheckpointPageEtags(input.retailerId, cp.catalogUrl, db, cp.pageEtags);
    return withTraversalResume({ ...cp, invalidated: false }, input.retailerId, db);
  }

  // Starting a routine refresh pass after EXHAUSTED / EMPTY:
  // Ensure conditional requests (pageEtags) cannot skip offers absent from DB.
  // Existence only: EXISTS stops at the first row. count(*) scanned every listing of the scope (a
  // full sequential scan of listings, 5.6-10 s on the production copy, at each pass start).
  const { rows: persistedScopeRows } = await db.query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM listings
       WHERE retailer_id = $1::bigint
         AND listing_domain = 'TCG'
         AND catalog_scope = $2
     ) AS present`,
    [input.retailerId, input.catalogUrl],
  );
  const hasPersistedListings = persistedScopeRows[0]?.present === true;
  if (!hasPersistedListings && (await hasOptionalTable("catalog_checkpoint_pages", db))) {
    await db.query(
      `DELETE FROM catalog_checkpoint_pages WHERE retailer_id = $1::bigint AND catalog_url = $2`,
      [input.retailerId, input.catalogUrl],
    );
  }
  const { rows: refreshed } = await db.query<CatalogScanCheckpoint>(
    `UPDATE catalog_scan_checkpoints
     SET scan_generation = scan_generation + 1,
         scan_status = 'IN_PROGRESS',
         next_page = 1,
         next_cursor = NULL,
         resumed_mid_scan = FALSE,
         resume_start_page = NULL,
         pages_fetched = 0,
         raw_products_seen = 0,
         unique_offers_seen = 0,
         page_etags = CASE WHEN $2 THEN page_etags ELSE '{}'::jsonb END,
         boundary_product_ids = '[]'::jsonb,
         last_error = NULL,
         started_at = clock_timestamp(),
         completed_at = NULL,
         updated_at = clock_timestamp()
     WHERE retailer_id = $1::bigint
     RETURNING id::text AS id,
               retailer_id::text AS "retailerId",
               catalog_url AS "catalogUrl",
               page_size AS "pageSize",
               scan_generation::int AS "scanGeneration",
               scan_status AS "scanStatus",
               next_page::int AS "nextPage",
               next_cursor AS "nextCursor",
               resumed_mid_scan AS "resumedMidScan",
               resume_start_page::int AS "resumeStartPage",
               pages_fetched::int AS "pagesFetched",
               raw_products_seen::int AS "rawProductsSeen",
               unique_offers_seen::int AS "uniqueOffersSeen",
               page_etags AS "pageEtags",
               boundary_product_ids AS "boundaryProductIds",
               last_error AS "lastError"`,
    [input.retailerId, hasPersistedListings],
  );
  const refreshedCp = refreshed[0]!;
  refreshedCp.pageEtags = hasPersistedListings
    ? await loadCheckpointPageEtags(input.retailerId, refreshedCp.catalogUrl, db, refreshedCp.pageEtags)
    : {};
  return withTraversalStart({ ...refreshedCp, invalidated: false }, input.retailerId, db);
}

// --- Catalog traversal generation (migration 020) -----------------------------------------------
// Optional column: code deployed before the migration keeps working; callers then treat the
// traversal start as unknown and never delist across resumed passes.
const traversalColumnCache = new WeakMap<object, Promise<boolean>>();

export async function hasCatalogTraversalColumn(db: QueryExecutor): Promise<boolean> {
  const key = db as unknown as object;
  let cached = traversalColumnCache.get(key);
  if (!cached) {
    cached = db
      .query<{ present: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_attribute
           WHERE attrelid = to_regclass('catalog_scan_checkpoints')
             AND attname = 'traversal_generation' AND NOT attisdropped
         ) AS present`,
      )
      .then(r => r.rows[0]?.present === true);
    traversalColumnCache.set(key, cached);
    cached.catch(() => traversalColumnCache.delete(key));
  }
  return cached;
}

async function withTraversalStart(
  cp: CatalogScanCheckpoint,
  retailerId: string,
  db: QueryExecutor,
): Promise<CatalogScanCheckpoint> {
  if (!(await hasCatalogTraversalColumn(db))) return { ...cp, traversalGeneration: null };
  await db.query(
    `UPDATE catalog_scan_checkpoints SET traversal_generation = $2::bigint WHERE retailer_id = $1::bigint`,
    [retailerId, cp.scanGeneration],
  );
  return { ...cp, traversalGeneration: cp.scanGeneration };
}

async function withTraversalResume(
  cp: CatalogScanCheckpoint,
  retailerId: string,
  db: QueryExecutor,
): Promise<CatalogScanCheckpoint> {
  if (!(await hasCatalogTraversalColumn(db))) return { ...cp, traversalGeneration: null };
  const { rows } = await db.query<{ g: string | null }>(
    `SELECT traversal_generation::text AS g FROM catalog_scan_checkpoints WHERE retailer_id = $1::bigint`,
    [retailerId],
  );
  const g = rows[0]?.g;
  return { ...cp, traversalGeneration: g === null || g === undefined ? null : Number(g) };
}

export async function updateCatalogCheckpointInTransaction(
  input: UpdateCheckpointInput,
  db: QueryExecutor,
): Promise<void> {
  const hasPagesTable = await hasOptionalTable("catalog_checkpoint_pages", db);
  if (hasPagesTable && input.updatedPage && input.catalogUrl) {
    await upsertCheckpointPageInTransaction(
      {
        retailerId: input.retailerId,
        catalogUrl: input.catalogUrl,
        ...input.updatedPage,
      },
      db,
    );
  }

  const pageEtagsJson =
    hasPagesTable
      ? null
      : input.pageEtags !== undefined
        ? JSON.stringify(input.pageEtags)
        : null;

  await db.query(
    `UPDATE catalog_scan_checkpoints
     SET scan_status = $2,
         next_page = $3::int,
         next_cursor = $4,
         pages_fetched = pages_fetched + $5::int,
         raw_products_seen = raw_products_seen + $6::int,
         unique_offers_seen = unique_offers_seen + $7::int,
         page_etags = COALESCE($8::jsonb, page_etags),
         boundary_product_ids = $9::jsonb,
         last_error = $10,
         resumed_mid_scan = COALESCE($11, resumed_mid_scan),
         resume_start_page = CASE WHEN $12::int IS NULL THEN resume_start_page ELSE $12::int END,
         completed_at = CASE WHEN $13 THEN clock_timestamp() ELSE completed_at END,
         page_size = COALESCE($14::int, page_size),
         updated_at = clock_timestamp()
     WHERE retailer_id = $1::bigint`,
    [
      input.retailerId,
      input.scanStatus,
      input.nextPage,
      input.nextCursor,
      input.pagesFetchedDelta,
      input.rawProductsDelta,
      input.uniqueOffersDelta,
      pageEtagsJson,
      JSON.stringify(input.boundaryProductIds),
      input.lastError,
      input.resumedMidScan ?? null,
      input.resumeStartPage ?? null,
      Boolean(input.completed),
      input.pageSize ?? null,
    ],
  );
}

const EXCLUDED_COLLECTION_HANDLE_PATTERN =
  /^(all|frontpage|new-arrivals|sale|featured-products|on-special|events|gift-cards?|jewelry)$|\b(shirt|shirts|hoodie|hoodies|apparel|clothing|paint|paints|glue|basing|miniatures|warhammer|board-?games?|role-?playing|rpg|dice|sleeves?|deck-?box|playmats?|binders?|folios?|supplies|accessories|toploader|toys?|plush(?:ies)?|puzzles?|lego|fidget|scents?|candles?|springbok|ravensburger|word-?games?)\b/i;

export function isEligibleTcgCollectionFeed(handle: string, title: string): boolean {
  const combined = `${handle} ${title}`;
  return !EXCLUDED_COLLECTION_HANDLE_PATTERN.test(handle) && !EXCLUDED_COLLECTION_HANDLE_PATTERN.test(combined);
}

export async function upsertCatalogSubfeeds(
  retailerId: string,
  feeds: readonly {
    handle: string;
    title: string;
    endpointUrl: string;
    productsCount: number | null;
    fitsUnder25kLimit: boolean;
  }[],
  db: QueryExecutor,
): Promise<CatalogSubfeedCheckpoint[]> {
  if (!(await hasOptionalTable("catalog_subfeed_checkpoints", db)) || feeds.length === 0) {
    return [];
  }
  const payload = JSON.stringify(
    feeds.map(f => ({
      endpointUrl: f.endpointUrl,
      collectionHandle: f.handle,
      collectionTitle: f.title,
      reportedProductsCount: f.productsCount,
      fitsUnder25kLimit: f.fitsUnder25kLimit,
    })),
  );
  const { rows } = await db.query<CatalogSubfeedCheckpoint>(
    `INSERT INTO catalog_subfeed_checkpoints (
       retailer_id, endpoint_url, collection_handle, collection_title,
       reported_products_count, fits_under_25k_limit
     )
     SELECT $1::bigint, x."endpointUrl", x."collectionHandle", x."collectionTitle",
            x."reportedProductsCount", x."fitsUnder25kLimit"
     FROM jsonb_to_recordset($2::jsonb) AS x(
       "endpointUrl" text, "collectionHandle" text, "collectionTitle" text,
       "reportedProductsCount" int, "fitsUnder25kLimit" boolean
     )
     ON CONFLICT ON CONSTRAINT uq_catalog_subfeed_retailer_endpoint DO UPDATE SET
       collection_handle = COALESCE(EXCLUDED.collection_handle, catalog_subfeed_checkpoints.collection_handle),
       collection_title = COALESCE(EXCLUDED.collection_title, catalog_subfeed_checkpoints.collection_title),
       reported_products_count = COALESCE(EXCLUDED.reported_products_count, catalog_subfeed_checkpoints.reported_products_count),
       fits_under_25k_limit = EXCLUDED.fits_under_25k_limit,
       updated_at = clock_timestamp()
     RETURNING id::text AS id,
               retailer_id::text AS "retailerId",
               endpoint_url AS "endpointUrl",
               collection_handle AS "collectionHandle",
               collection_title AS "collectionTitle",
               reported_products_count AS "reportedProductsCount",
               fits_under_25k_limit AS "fitsUnder25kLimit",
               scan_generation::int AS "scanGeneration",
               scan_status AS "scanStatus",
               next_page::int AS "nextPage",
               page_size AS "pageSize",
               next_cursor AS "nextCursor",
               pages_fetched::int AS "pagesFetched",
               raw_products_seen::int AS "rawProductsSeen",
               unique_offers_seen::int AS "uniqueOffersSeen",
               boundary_product_ids AS "boundaryProductIds",
               last_error AS "lastError",
               last_synced_at AS "lastSyncedAt",
               scan_started_at AS "scanStartedAt",
               updated_at AS "updatedAt",
               created_at AS "createdAt"`,
    [retailerId, payload],
  );
  return rows;
}

export async function loadCatalogSubfeeds(
  retailerId: string,
  db: QueryExecutor,
): Promise<CatalogSubfeedCheckpoint[]> {
  if (!(await hasOptionalTable("catalog_subfeed_checkpoints", db))) {
    return [];
  }
  const { rows } = await db.query<CatalogSubfeedCheckpoint>(
    `SELECT id::text AS id,
            retailer_id::text AS "retailerId",
            endpoint_url AS "endpointUrl",
            collection_handle AS "collectionHandle",
            collection_title AS "collectionTitle",
            reported_products_count AS "reportedProductsCount",
            fits_under_25k_limit AS "fitsUnder25kLimit",
            scan_generation::int AS "scanGeneration",
            scan_status AS "scanStatus",
            next_page::int AS "nextPage",
            page_size AS "pageSize",
            next_cursor AS "nextCursor",
            pages_fetched::int AS "pagesFetched",
            raw_products_seen::int AS "rawProductsSeen",
            unique_offers_seen::int AS "uniqueOffersSeen",
            boundary_product_ids AS "boundaryProductIds",
            last_error AS "lastError",
            last_synced_at AS "lastSyncedAt",
            scan_started_at AS "scanStartedAt",
            updated_at AS "updatedAt",
            created_at AS "createdAt"
     FROM catalog_subfeed_checkpoints
     WHERE retailer_id = $1::bigint
     ORDER BY CASE
                WHEN collection_handle = '__root_head__' AND scan_status <> 'EXHAUSTED' THEN 0
                WHEN collection_handle = '__root_head__' THEN 1
                ELSE 2
              END ASC,
              fits_under_25k_limit DESC,
              CASE scan_status
                WHEN 'IN_PROGRESS' THEN 0
                WHEN 'CAPPED' THEN 1
                WHEN 'PENDING' THEN 2
                WHEN 'INTERRUPTED' THEN 3
                ELSE 4
              END ASC,
              last_synced_at ASC NULLS FIRST,
              -- Largest collections first: one full 250-product page covers far more unique
              -- inventory than page 1 of a small, overlapping collection.
              reported_products_count DESC NULLS LAST,
              id ASC`,
    [retailerId],
  );
  return rows;
}

export async function updateCatalogSubfeedCheckpointInTransaction(
  input: {
    subfeedId: string;
    scanGeneration: number;
    retailerId: string;
    endpointUrl: string;
    scanStatus: SubfeedScanStatus;
    nextPage: number;
    pageSize: number;
    nextCursor: string | null;
    pagesFetchedDelta: number;
    rawProductsDelta: number;
    uniqueOffersDelta: number;
    boundaryProductIds: readonly string[];
    lastError: string | null;
    completed?: boolean;
    updatedPage?: {
      pageKey: string;
      etag: string | null;
      lastModified: string | null;
      isLastPage: boolean;
      nextCursor: string | null;
      offerKeys: string[];
      notModified?: boolean;
    };
  },
  db: QueryExecutor,
): Promise<void> {
  const updated = await db.query(
    `UPDATE catalog_subfeed_checkpoints
     SET scan_status = $2,
         next_page = $3::int,
         page_size = $4::int,
         next_cursor = $5,
         pages_fetched = pages_fetched + $6::int,
         raw_products_seen = raw_products_seen + $7::int,
         unique_offers_seen = unique_offers_seen + $8::int,
         boundary_product_ids = $9::jsonb,
         last_error = $10,
         last_synced_at = CASE WHEN $11 THEN clock_timestamp() ELSE last_synced_at END,
         updated_at = clock_timestamp()
     WHERE id = $1::bigint AND scan_generation = $12::bigint
     RETURNING id`,
    [
      input.subfeedId,
      input.scanStatus,
      input.nextPage,
      input.pageSize,
      input.nextCursor,
      input.pagesFetchedDelta,
      input.rawProductsDelta,
      input.uniqueOffersDelta,
      JSON.stringify(input.boundaryProductIds),
      input.lastError,
      Boolean(input.completed),
      input.scanGeneration,
    ],
  );
  if (!updated.rows.length) throw new Error("Subfeed scan superseded");
  if (input.updatedPage) {
    await upsertCheckpointPageInTransaction(
      {
        retailerId: input.retailerId,
        catalogUrl: input.endpointUrl,
        ...input.updatedPage,
      },
      db,
    );
  }
}

/**
 * Marks active offers in a catalog scope inactive ONLY after a full EXHAUSTED scan.
 */
export async function delistMissingScopeOffersInTransaction(
  retailerId: string,
  catalogScope: string,
  scanGeneration: number,
  db: QueryExecutor,
): Promise<number> {
  const { rows } = await db.query<{ count: string }>(
    `WITH delisted AS (
       UPDATE listings
       SET is_active = FALSE,
           updated_at = clock_timestamp()
       WHERE retailer_id = $1::bigint
         AND listing_domain = 'TCG'
         AND catalog_scope = $2
         AND is_active = TRUE
         AND (last_scan_id IS NULL OR last_scan_id < $3::bigint)
       RETURNING id
     )
     SELECT count(*)::text AS count FROM delisted`,
    [retailerId, catalogScope, scanGeneration],
  );
  return Number(rows[0]?.count ?? "0");
}

async function batchResolveTcgItemsAndVariants(
  matchableOffers: readonly TcgOffer[],
  db: QueryExecutor,
): Promise<{
  itemIds: Map<string, string>;
  variantIds: Map<string, string>;
  statements: number;
}> {
  const itemIds = new Map<string, string>();
  const variantIds = new Map<string, string>();
  let statements = 0;
  if (matchableOffers.length === 0) {
    return { itemIds, variantIds, statements };
  }

  // 1. Deduplicate canonical items in memory.
  const uniqueItems = new Map<
    string,
    {
      itemKey: string;
      collectibleDomain: string;
      game: string;
      category: string;
      name: string;
      normName: string;
      setCode: string | null;
      normSetCode: string | null;
      setName: string | null;
      normSetName: string | null;
      setKey: string;
      collectorNumber: string | null;
      normNumber: string | null;
      rarity: string | null;
      series: string | null;
      edition: string | null;
      artworkVariant: string | null;
      isPromo: boolean;
      sport: string | null;
      league: string | null;
      playerName: string | null;
      team: string | null;
      releaseYear: number | null;
      parallelName: string | null;
      serialNumbered: string | null;
      isRookie: boolean;
      isAutograph: boolean;
      isMemorabilia: boolean;
      packCount: number | null;
      cardsPerPack: number | null;
    }
  >();

  for (const offer of matchableOffers) {
    const itemKey = getCanonicalItemKey(offer);
    if (uniqueItems.has(itemKey)) continue;
    const isSingle = offer.category === "SINGLE";
    const name = (isSingle ? offer.cardName : offer.title) ?? offer.title;
    const setCode = offer.setCode ?? null;
    const normSetCode = setCode ? normKey(setCode) : null;
    const setName = offer.setName ?? null;
    const normSetName = setName ? normKey(setName) : null;
    const collectorNumber = isSingle ? (offer.collectorNumber ?? null) : null;
    const normNumber = collectorNumber ? normKey(collectorNumber).replace(/^#/, "") : null;
    uniqueItems.set(itemKey, {
      itemKey,
      collectibleDomain: offer.collectibleDomain ?? "TCG",
      game: offer.game,
      category: offer.category,
      name,
      normName: normKey(name),
      setCode,
      normSetCode,
      setName,
      normSetName,
      setKey: normSetCode ?? normSetName ?? "",
      collectorNumber,
      normNumber,
      rarity: offer.rarity ?? null,
      series: offer.series ?? null,
      edition: offer.edition ?? null,
      artworkVariant: offer.artworkVariant ?? null,
      isPromo: offer.isPromo ?? false,
      sport: offer.sport ?? null,
      league: offer.league ?? null,
      playerName: offer.playerName ?? null,
      team: offer.team ?? null,
      releaseYear: offer.releaseYear ?? null,
      parallelName: offer.parallelName ?? null,
      serialNumbered: offer.serialNumbered ?? null,
      isRookie: offer.isRookie ?? false,
      isAutograph: offer.isAutograph ?? false,
      isMemorabilia: offer.isMemorabilia ?? false,
      packCount: offer.packCount ?? null,
      cardsPerPack: offer.cardsPerPack ?? null,
    });
  }

  const itemPayload = JSON.stringify([...uniqueItems.values()]);
  const ambiguousItemKeys = new Set<string>();

  // Lookup existing items in 1 set-based query, returning set metadata to reject collisions.
  const lookupSql = `
    WITH input AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
        "itemKey" text, game text, category text, "normName" text,
        "setKey" text, "normSetCode" text, "normSetName" text, "normNumber" text
      )
    )
    SELECT i."itemKey", t.product_id::text AS "productId", t.set_code AS "setCode", t.set_name AS "setName"
    FROM input i
    JOIN tcg_items t
      ON t.game = i.game
     AND t.product_category = i.category
     AND (
       (i.category = 'SINGLE'
         AND (
           COALESCE(t.normalized_set_code, t.normalized_set_name) = COALESCE(i."normSetCode", i."normSetName")
           OR (i."normSetName" IS NOT NULL AND t.normalized_set_name = i."normSetName"
               AND (i."normSetCode" IS NULL OR t.normalized_set_code IS NULL OR t.normalized_set_code = i."normSetCode"))
         )
         AND t.normalized_collector_number = i."normNumber"
         AND t.normalized_name = i."normName")
       OR
       (i.category = 'SEALED' AND t.normalized_name = i."normName")
     )`;

  const applyItemLookupRows = (
    rows: Array<{ itemKey: string; productId: string; setCode: string | null; setName: string | null }>,
  ) => {
    const byKey = new Map<string, Array<{ productId: string; setCode: string | null; setName: string | null }>>();
    for (const row of rows) {
      const list = byKey.get(row.itemKey) ?? [];
      list.push(row);
      byKey.set(row.itemKey, list);
    }
    for (const [itemKey, candidates] of byKey.entries()) {
      const item = uniqueItems.get(itemKey);
      if (!item) continue;
      if (item.category === "SEALED") {
        if (candidates[0]) itemIds.set(itemKey, candidates[0].productId);
        continue;
      }
      const selected = selectCompatibleTcgItem(item.setCode, item.setName, candidates);
      if (selected.productId) {
        itemIds.set(itemKey, selected.productId);
      } else if (selected.ambiguous) {
        ambiguousItemKeys.add(itemKey);
      }
    }
  };

  const existingItems = await db.query<{
    itemKey: string;
    productId: string;
    setCode: string | null;
    setName: string | null;
  }>(lookupSql, [itemPayload]);
  statements++;
  applyItemLookupRows(existingItems.rows);

  const missingItems = [...uniqueItems.values()]
    .filter(i => !itemIds.has(i.itemKey) && !ambiguousItemKeys.has(i.itemKey))
    .sort((a, b) => a.itemKey.localeCompare(b.itemKey));
  if (missingItems.length > 0) {
    const insertRes = await db.query<{ itemKey: string; productId: string; inserted: boolean }>(
      `WITH prepared AS (
         SELECT nextval(pg_get_serial_sequence('products', 'id')) AS id,
                x."itemKey", x."collectibleDomain", x.game, x.category, x.name, x."normName",
                x."setCode", x."normSetCode", x."setName", x."normSetName",
                x."collectorNumber", x."normNumber", x.rarity, x.series, x.edition,
                x."artworkVariant", x."isPromo", x.sport, x.league, x."playerName", x.team,
                x."releaseYear", x."parallelName", x."serialNumbered", x."isRookie",
                x."isAutograph", x."isMemorabilia", x."packCount", x."cardsPerPack"
         FROM jsonb_to_recordset($1::jsonb) AS x(
           "itemKey" text, "collectibleDomain" text, game text, category text, name text, "normName" text,
           "setCode" text, "normSetCode" text, "setName" text, "normSetName" text,
           "collectorNumber" text, "normNumber" text, rarity text, series text, edition text,
           "artworkVariant" text, "isPromo" boolean, sport text, league text, "playerName" text, team text,
           "releaseYear" int, "parallelName" text, "serialNumbered" text, "isRookie" boolean,
           "isAutograph" boolean, "isMemorabilia" boolean, "packCount" int, "cardsPerPack" int
         )
       ),
       ins_p AS (
         INSERT INTO products (id, product_type, name) OVERRIDING SYSTEM VALUE
         SELECT id, 'TCG', name FROM prepared
       ),
       ins_i AS (
         INSERT INTO tcg_items (
           product_id, collectible_domain, game, product_category, name, normalized_name,
           set_code, normalized_set_code, set_name, normalized_set_name,
           collector_number, normalized_collector_number, rarity, series, edition,
           artwork_variant, is_promo, sport, league, player_name, team,
           release_year, parallel_name, serial_numbered, is_rookie,
           is_autograph, is_memorabilia, pack_count, cards_per_pack
         )
         SELECT id, "collectibleDomain", game, category, name, "normName",
                "setCode", "normSetCode", "setName", "normSetName",
                "collectorNumber", "normNumber", rarity, series, edition,
                "artworkVariant", "isPromo", sport, league, "playerName", team,
                "releaseYear", "parallelName", "serialNumbered", "isRookie",
                "isAutograph", "isMemorabilia", "packCount", "cardsPerPack"
         FROM prepared
         ON CONFLICT DO NOTHING
         RETURNING product_id
       )
       SELECT p."itemKey", p.id::text AS "productId", (ins_i.product_id IS NOT NULL) AS inserted
       FROM prepared p
       LEFT JOIN ins_i ON ins_i.product_id = p.id`,
      [JSON.stringify(missingItems)],
    );
    statements++;
    const unusedProductIds: string[] = [];
    for (const row of insertRes.rows) {
      if (row.inserted) {
        itemIds.set(row.itemKey, row.productId);
      } else {
        unusedProductIds.push(row.productId);
      }
    }

    if (unusedProductIds.length > 0) {
      await db.query(`DELETE FROM products WHERE id = ANY($1::bigint[])`, [unusedProductIds]);
      statements++;
      const stillMissing = missingItems.filter(i => !itemIds.has(i.itemKey));
      const reread = await db.query<{
        itemKey: string;
        productId: string;
        setCode: string | null;
        setName: string | null;
      }>(lookupSql, [
        JSON.stringify(stillMissing),
      ]);
      statements++;
      applyItemLookupRows(reread.rows);
    }
  }

  // 2. Deduplicate canonical variants in memory.
  const uniqueVariants = new Map<
    string,
    {
      variantKey: string;
      productId: string;
      language: string | null;
      normLanguage: string;
      finish: string | null;
      normFinish: string;
      imageUrl: string | null;
    }
  >();

  for (const offer of matchableOffers) {
    const productId = itemIds.get(getCanonicalItemKey(offer));
    if (!productId) continue;
    const variantKey = getCanonicalVariantKey(productId, offer);
    if (uniqueVariants.has(variantKey)) continue;
    uniqueVariants.set(variantKey, {
      variantKey,
      productId,
      language: offer.language ?? null,
      normLanguage: offer.language ? normKey(offer.language) : "",
      finish: offer.finish ?? null,
      normFinish: offer.finish ? normKey(offer.finish) : "",
      imageUrl: offer.imageUrl,
    });
  }

  const variantPayload = JSON.stringify([...uniqueVariants.values()]);
  const lookupVarSql = `
    WITH input AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
        "variantKey" text, "productId" bigint, "normLanguage" text, "normFinish" text
      )
    )
    SELECT i."variantKey", v.variant_id::text AS "variantId"
    FROM input i
    JOIN tcg_item_variants v
      ON v.product_id = i."productId"
     AND v.normalized_language = i."normLanguage"
     AND v.normalized_finish = i."normFinish"`;

  const existingVars = await db.query<{ variantKey: string; variantId: string }>(lookupVarSql, [variantPayload]);
  statements++;
  for (const row of existingVars.rows) {
    variantIds.set(row.variantKey, row.variantId);
  }

  const missingVars = [...uniqueVariants.values()]
    .filter(v => !variantIds.has(v.variantKey))
    .sort((a, b) => a.variantKey.localeCompare(b.variantKey));
  if (missingVars.length > 0) {
    const insertVars = await db.query<{ variantKey: string; variantId: string; inserted: boolean }>(
      `WITH prepared AS (
         SELECT nextval(pg_get_serial_sequence('product_variants', 'id')) AS id,
                x."variantKey", x."productId"::bigint AS product_id,
                x.language, x."normLanguage", x.finish, x."normFinish", x."imageUrl"
         FROM jsonb_to_recordset($1::jsonb) AS x(
           "variantKey" text, "productId" text, language text, "normLanguage" text,
           finish text, "normFinish" text, "imageUrl" text
         )
       ),
       ins_pv AS (
         INSERT INTO product_variants (id, product_id, product_type, image_url) OVERRIDING SYSTEM VALUE
         SELECT id, product_id, 'TCG', "imageUrl" FROM prepared
       ),
       ins_tv AS (
         INSERT INTO tcg_item_variants (
           variant_id, product_id, language, normalized_language, finish, normalized_finish
         )
         SELECT id, product_id, language, "normLanguage", finish, "normFinish"
         FROM prepared
         ON CONFLICT ON CONSTRAINT uq_tcg_item_variants_identity DO NOTHING
         RETURNING variant_id
       )
       SELECT p."variantKey", p.id::text AS "variantId", (ins_tv.variant_id IS NOT NULL) AS inserted
       FROM prepared p
       LEFT JOIN ins_tv ON ins_tv.variant_id = p.id`,
      [JSON.stringify(missingVars)],
    );
    statements++;
    const unusedVariantIds: string[] = [];
    for (const row of insertVars.rows) {
      if (row.inserted) {
        variantIds.set(row.variantKey, row.variantId);
      } else {
        unusedVariantIds.push(row.variantId);
      }
    }

    if (unusedVariantIds.length > 0) {
      await db.query(`DELETE FROM product_variants WHERE id = ANY($1::bigint[])`, [unusedVariantIds]);
      statements++;
      const stillMissing = missingVars.filter(v => !variantIds.has(v.variantKey));
      const reread = await db.query<{ variantKey: string; variantId: string }>(lookupVarSql, [
        JSON.stringify(stillMissing),
      ]);
      statements++;
      for (const row of reread.rows) {
        variantIds.set(row.variantKey, row.variantId);
      }
    }
  }

  return { itemIds, variantIds, statements };
}

/**
 * Set-based batch persistence for an entire page of TCG offers:
 * - Resolves items & variants in batches (vs N queries per offer)
 * - Upserts listings with separate last_checked_at freshness
 * - Writes price_history ONLY when (price, shipping, currency, in_stock) changes
 */
export async function persistTcgOfferBatchInTransaction(
  input: PersistBatchInput,
  db: QueryExecutor,
): Promise<BatchPersistenceSummary> {
  const summary: BatchPersistenceSummary = {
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

  if (input.notModifiedOfferKeys && input.notModifiedOfferKeys.length > 0) {
    const res = await db.query<{ id: string; became_fresh: boolean }>(
      `UPDATE listings
       SET last_checked_at = $3::timestamptz,
           last_seen_at = GREATEST(last_seen_at, $3::timestamptz),
           last_scan_id = CASE
             WHEN catalog_scope IS NOT DISTINCT FROM $5::text
               THEN GREATEST(COALESCE(last_scan_id, 0), $4::bigint)
             ELSE $4::bigint
           END,
           catalog_scope = $5::text,
           updated_at = clock_timestamp()
       WHERE retailer_id = $1::bigint
         AND listing_domain = 'TCG'
         AND offer_key = ANY($2::text[])
         AND GREATEST(last_seen_at, last_checked_at) < $3::timestamptz
       RETURNING new.id::text AS id,
         (old.last_checked_at IS NULL OR old.last_checked_at < $3::timestamptz - interval '24 hours') AS became_fresh`,
      [input.retailerId, [...input.notModifiedOfferKeys], input.checkedAt, input.scanGeneration, input.catalogScope],
    );
    summary.dbStatements++;
    summary.freshnessRefreshedOnly += res.rows.length;
    summary.unchangedSnapshotsSkipped += res.rows.length;
    summary.listingsNewlyFresh += res.rows.filter(r => r.became_fresh).length;
  }

  if (input.offers.length === 0) {
    return summary;
  }

  const dedupedOffers = new Map<string, TcgOffer>();
  for (const offer of input.offers) {
    dedupedOffers.set(offer.offerKey, offer);
  }
  const uniqueOffers = [...dedupedOffers.values()];

  const classified = uniqueOffers.map(offer => {
    const isExcluded = offer.category === "ACCESSORY" || offer.category === "UNKNOWN";
    const unresolvedReasons = isExcluded ? [] : getUnresolvedReasons(offer);
    const canMatch = !isExcluded && unresolvedReasons.length === 0;
    return { offer, isExcluded, unresolvedReasons, canMatch };
  });

  const placeholders = await loadRetailerPricePlaceholders(input.retailerId, db);
  summary.dbStatements++;
  const matchableOffers = classified.filter(c => c.canMatch).map(c => c.offer);
  const { itemIds, variantIds, statements } = await batchResolveTcgItemsAndVariants(matchableOffers, db);
  summary.dbStatements += statements;

  const listingRowsInput = classified.map(({ offer, isExcluded, unresolvedReasons, canMatch }) => {
    const productId = canMatch ? itemIds.get(getCanonicalItemKey(offer)) : undefined;
    const variantId =
      canMatch && productId ? variantIds.get(getCanonicalVariantKey(productId, offer)) ?? null : null;

    if (isExcluded) {
      summary.excluded++;
      const reasonKey = `excluded_category:${offer.category}`;
      summary.excludedReasons[reasonKey] = (summary.excludedReasons[reasonKey] ?? 0) + 1;
    } else if (canMatch && variantId) {
      summary.saved++;
    } else {
      summary.pending++;
      if (canMatch && !variantId) {
        summary.pendingReasons["ambiguous_set_identity_collision"] =
          (summary.pendingReasons["ambiguous_set_identity_collision"] ?? 0) + 1;
      }
      for (const r of unresolvedReasons) {
        summary.pendingReasons[r] = (summary.pendingReasons[r] ?? 0) + 1;
      }
    }

    return {
      variantId,
      collectibleDomain: offer.collectibleDomain ?? "TCG",
      game: offer.game,
      category: offer.category,
      offerKey: offer.offerKey,
      externalVariantId: offer.externalVariantId,
      title: offer.title,
      cardName: offer.cardName,
      setCode: offer.setCode,
      setName: offer.setName,
      collectorNumber: offer.collectorNumber,
      language: offer.language,
      finish: offer.finish,
      isGraded: offer.isGraded,
      cardCondition: resolveCardConditionForDb(offer),
      gradingCompany: offer.gradingCompany,
      grade: offer.grade,
      series: offer.series ?? null,
      edition: offer.edition ?? null,
      rarity: offer.rarity ?? null,
      artworkVariant: offer.artworkVariant ?? null,
      certNumber: offer.certNumber ?? null,
      barcode: offer.barcode ?? null,
      availableQuantity: offer.availableQuantity ?? null,
      sport: offer.sport ?? null,
      league: offer.league ?? null,
      playerName: offer.playerName ?? null,
      team: offer.team ?? null,
      releaseYear: offer.releaseYear ?? null,
      parallelName: offer.parallelName ?? null,
      serialNumbered: offer.serialNumbered ?? null,
      isRookie: offer.isRookie ?? false,
      isAutograph: offer.isAutograph ?? false,
      isMemorabilia: offer.isMemorabilia ?? false,
      url: offer.variantUrl ?? offer.productUrl,
      imageUrl: offer.imageUrl,
      matchStatus: canMatch && variantId ? "MATCH" : "PENDING",
      isActive: !isExcluded && isPublishablePrice(offer.priceCents, offer.currency, placeholders),
      extractedAt: offer.extractedAt,
      priceCents: offer.priceCents,
      shippingCents: offer.shippingCents,
      currency: offer.currency,
      inStock: offer.inStock,
    };
  });

  const { rows: upserted } = await db.query<{ listingId: string; offerKey: string; becameFresh: boolean; changed: boolean }>(
    `INSERT INTO listings (
       retailer_id, variant_id, listing_domain, collectible_domain, game, product_category,
       offer_key, external_offer_id, title,
       card_name, set_code, set_name, collector_number, language, finish,
       is_graded, card_condition, grading_company, grade,
       series, edition, rarity, artwork_variant, cert_number, barcode, available_quantity,
       sport, league, player_name, team, release_year, parallel_name, serial_numbered,
       is_rookie, is_autograph, is_memorabilia,
       condition, url, image_url, match_status, is_active,
       first_seen_at, last_seen_at, last_checked_at,
       catalog_scope, last_scan_id,
       latest_price_cents, latest_shipping_cents, latest_currency, latest_in_stock
     )
     SELECT
       $1::bigint, x."variantId"::bigint, 'TCG', x."collectibleDomain", x.game, x.category,
       x."offerKey", x."externalVariantId", x.title,
       x."cardName", x."setCode", x."setName", x."collectorNumber", x.language, x.finish,
       x."isGraded", x."cardCondition", x."gradingCompany", x.grade,
       x.series, x.edition, x.rarity, x."artworkVariant", x."certNumber", x.barcode, x."availableQuantity",
       x.sport, x.league, x."playerName", x.team, x."releaseYear", x."parallelName", x."serialNumbered",
       x."isRookie", x."isAutograph", x."isMemorabilia",
       'UNKNOWN', x.url, x."imageUrl", x."matchStatus", x."isActive",
       x."extractedAt"::timestamptz, x."extractedAt"::timestamptz, $4::timestamptz,
       $2, $3::bigint,
       x."priceCents", x."shippingCents", x.currency, x."inStock"
     FROM jsonb_to_recordset($5::jsonb) AS x(
       "variantId" text, "collectibleDomain" text, game text, category text, "offerKey" text,
       "externalVariantId" text, title text, "cardName" text, "setCode" text,
       "setName" text, "collectorNumber" text, language text, finish text,
       "isGraded" boolean, "cardCondition" text, "gradingCompany" text, grade text,
       series text, edition text, rarity text, "artworkVariant" text, "certNumber" text, barcode text, "availableQuantity" int,
       sport text, league text, "playerName" text, team text, "releaseYear" int, "parallelName" text, "serialNumbered" text,
       "isRookie" boolean, "isAutograph" boolean, "isMemorabilia" boolean,
       url text, "imageUrl" text, "matchStatus" text, "isActive" boolean,
       "extractedAt" text, "priceCents" bigint, "shippingCents" bigint,
       currency text, "inStock" boolean
     )
     ON CONFLICT ON CONSTRAINT uq_listings_retailer_offer DO UPDATE SET
       variant_id = EXCLUDED.variant_id,
       collectible_domain = EXCLUDED.collectible_domain,
       game = EXCLUDED.game,
       product_category = EXCLUDED.product_category,
       external_offer_id = EXCLUDED.external_offer_id,
       title = EXCLUDED.title,
       card_name = EXCLUDED.card_name,
       set_code = EXCLUDED.set_code,
       set_name = EXCLUDED.set_name,
       collector_number = EXCLUDED.collector_number,
       language = EXCLUDED.language,
       finish = EXCLUDED.finish,
       is_graded = EXCLUDED.is_graded,
       card_condition = EXCLUDED.card_condition,
       grading_company = EXCLUDED.grading_company,
       grade = EXCLUDED.grade,
       series = EXCLUDED.series,
       edition = EXCLUDED.edition,
       rarity = EXCLUDED.rarity,
       artwork_variant = EXCLUDED.artwork_variant,
       cert_number = EXCLUDED.cert_number,
       barcode = EXCLUDED.barcode,
       available_quantity = EXCLUDED.available_quantity,
       sport = EXCLUDED.sport,
       league = EXCLUDED.league,
       player_name = EXCLUDED.player_name,
       team = EXCLUDED.team,
       release_year = EXCLUDED.release_year,
       parallel_name = EXCLUDED.parallel_name,
       serial_numbered = EXCLUDED.serial_numbered,
       is_rookie = EXCLUDED.is_rookie,
       is_autograph = EXCLUDED.is_autograph,
       is_memorabilia = EXCLUDED.is_memorabilia,
       url = EXCLUDED.url,
       image_url = COALESCE(EXCLUDED.image_url, listings.image_url),
       match_status = EXCLUDED.match_status,
       is_active = EXCLUDED.is_active,
       last_seen_at = GREATEST(listings.last_seen_at, EXCLUDED.last_seen_at),
       last_checked_at = GREATEST(COALESCE(listings.last_checked_at, EXCLUDED.last_checked_at), EXCLUDED.last_checked_at),
       catalog_scope = EXCLUDED.catalog_scope,
       last_scan_id = CASE
         WHEN listings.catalog_scope IS NOT DISTINCT FROM EXCLUDED.catalog_scope
           THEN GREATEST(COALESCE(listings.last_scan_id, 0), EXCLUDED.last_scan_id)
         ELSE EXCLUDED.last_scan_id
       END,
       latest_price_cents = EXCLUDED.latest_price_cents,
       latest_shipping_cents = EXCLUDED.latest_shipping_cents,
       latest_currency = EXCLUDED.latest_currency,
       latest_in_stock = EXCLUDED.latest_in_stock,
       updated_at = clock_timestamp()
     WHERE listings.listing_domain = 'TCG'
       AND GREATEST(listings.last_seen_at, listings.last_checked_at) < EXCLUDED.last_seen_at
     RETURNING new.id::text AS "listingId", new.offer_key AS "offerKey",
       (old.id IS NULL OR old.last_checked_at IS NULL
        OR old.last_checked_at < new.last_checked_at - interval '24 hours') AS "becameFresh",
       (old.id IS NULL OR
        (old.latest_price_cents, old.latest_shipping_cents, old.latest_currency, old.latest_in_stock)
        IS DISTINCT FROM
        (new.latest_price_cents, new.latest_shipping_cents, new.latest_currency, new.latest_in_stock)) AS changed`,
    [
      input.retailerId,
      input.catalogScope,
      input.scanGeneration,
      input.checkedAt,
      JSON.stringify(listingRowsInput),
    ],
  );
  summary.dbStatements++;
  summary.listingsUpserted += upserted.length;
  summary.listingsNewlyFresh += upserted.filter(row => row.becameFresh).length;

  const writtenByKey = new Map(upserted.map(row => [row.offerKey, row]));
  const changedHistoryRows: Array<{
    listingId: string;
    priceCents: number;
    shippingCents: number | null;
    currency: string;
    inStock: boolean | null;
    observedAt: string;
  }> = [];

  for (const offer of uniqueOffers) {
    const written = writtenByKey.get(offer.offerKey);
    if (!written) continue;
    if (!written.changed) {
      summary.unchangedSnapshotsSkipped++;
      continue;
    }

    changedHistoryRows.push({
      listingId: written.listingId,
      priceCents: offer.priceCents,
      shippingCents: offer.shippingCents,
      currency: offer.currency,
      inStock: offer.inStock,
      observedAt: offer.extractedAt,
    });
  }

  if (changedHistoryRows.length > 0) {
    const { rows: historyInserted } = await db.query<{ id: string }>(
      `INSERT INTO price_history (
         listing_id, scrape_job_id, retailer_id,
         price_cents, shipping_cents, currency, in_stock, observed_at
       )
       SELECT
         x."listingId"::bigint, $1::bigint, $2::bigint,
         x."priceCents", x."shippingCents", x.currency, x."inStock", x."observedAt"::timestamptz
       FROM jsonb_to_recordset($3::jsonb) AS x(
         "listingId" text, "priceCents" bigint, "shippingCents" bigint,
         currency text, "inStock" boolean, "observedAt" text
       )
       ON CONFLICT ON CONSTRAINT uq_price_history_listing_job DO NOTHING
       RETURNING id::text AS id`,
      [input.scrapeJobId, input.retailerId, JSON.stringify(changedHistoryRows)],
    );
    summary.dbStatements++;
    summary.priceHistoryWritten += historyInserted.length;
  }

  return summary;
}

export async function finalizeScrapeJob(claim: ScrapeJob, db: QueryExecutor): Promise<void> {
  if (!claim.workerId) throw new Error("Claimed job missing workerId");
  await completeScrapeJob(
    { id: claim.id, workerId: claim.workerId, attemptCount: claim.attemptCount },
    db,
  );
}
