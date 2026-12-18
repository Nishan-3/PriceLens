import "dotenv/config";
import pg from "pg";
import { loadRetailerDirectory } from "../ingestion/retailerDirectory.js";
import { recoverPendingListingAttributes } from "../normalizers/tcgNormalizer.js";
import { getUnresolvedReasons } from "../services/tcgPersistenceService.js";
import type { ProductCategory, TcgOffer } from "../types/tcgListing.js";

function normKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ");
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const recoverableOnly = args.includes("--only-recoverable");
const scopeIndex = args.indexOf("--retailer-file");
const scopePath = scopeIndex === -1 ? null : args[scopeIndex + 1];
if (scopeIndex !== -1 && (!scopePath || scopePath.startsWith("--"))) {
  throw new Error("--retailer-file requires a retailer directory path");
}
const retailerSlugs = scopePath ? loadRetailerDirectory([scopePath]).entries.map(entry => entry.slug) : null;
if (retailerSlugs?.length === 0) throw new Error("No retailers found in the supplied directory");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  const { rows: pendingRows } = await pool.query<{
    id: string;
    retailerId: string;
    title: string;
    url: string;
    game: string | null;
    productCategory: ProductCategory;
    setCode: string | null;
    setName: string | null;
    collectorNumber: string | null;
    language: string | null;
    finish: string | null;
    isGraded: boolean;
    cardCondition: TcgOffer["condition"];
    gradingCompany: TcgOffer["gradingCompany"];
    grade: string | null;
    currency: string | null;
    priceCents: string | null;
    shippingCents: string | null;
    inStock: boolean | null;
    imageUrl: string | null;
    offerKey: string;
    retailerSlug: string;
    retailerName: string;
    lastSeenAt: Date;
    rowVersion: string;
  }>(`
    SELECT l.id::text AS id,
           l.retailer_id::text AS "retailerId",
           l.title,
           l.url,
           l.game,
           l.product_category AS "productCategory",
           l.set_code AS "setCode",
           l.set_name AS "setName",
           l.collector_number AS "collectorNumber",
           l.language,
           l.finish,
           l.is_graded AS "isGraded",
           l.card_condition AS "cardCondition",
           l.grading_company AS "gradingCompany",
           l.grade,
           l.latest_currency AS currency,
           l.latest_price_cents::text AS "priceCents",
           l.latest_shipping_cents::text AS "shippingCents",
           l.latest_in_stock AS "inStock",
           l.image_url AS "imageUrl",
           l.offer_key AS "offerKey",
           r.slug AS "retailerSlug",
           r.name AS "retailerName",
           l.last_seen_at AS "lastSeenAt",
           l.xmin::text AS "rowVersion"
    FROM listings l
    JOIN retailers r ON r.id = l.retailer_id
    WHERE l.listing_domain = 'TCG'
      AND l.is_active = TRUE
      AND l.match_status = 'PENDING'
      AND ($1::text[] IS NULL OR r.slug = ANY($1::text[]))
    ORDER BY l.id
  `, [retailerSlugs]);

  const previouslyPending = pendingRows.length;
  let recovered = 0;
  let newlyExcluded = 0;
  let metadataUpdatedOnly = 0;
  let skippedNonCards = 0;
  let changedConcurrently = 0;
  const remainingReasons: Record<string, number> = {};

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const row of pendingRows) {
      const next = recoverPendingListingAttributes(row);
      const isExcluded = next.category === "ACCESSORY" || next.category === "UNKNOWN";

      if (isExcluded) {
        if (recoverableOnly) {
          skippedNonCards++;
          continue;
        }
        newlyExcluded++;
        if (!dryRun) {
          await client.query(
            `UPDATE listings
             SET collectible_domain = $2,
                 game = $3,
                 product_category = $4,
                 is_graded = FALSE,
                 grading_company = NULL,
                 grade = NULL,
                 card_condition = CASE WHEN $4 = 'UNKNOWN' THEN 'UNKNOWN' ELSE NULL END,
                 is_active = FALSE,
                 updated_at = clock_timestamp()
             WHERE id = $1::bigint`,
            [row.id, next.collectibleDomain, next.game, next.category],
          );
        }
        continue;
      }

      const reasons = getUnresolvedReasons({
        retailerSlug: row.retailerSlug,
        retailerName: row.retailerName,
        offerKey: row.offerKey,
        externalProductId: null,
        externalVariantId: null,
        sku: null,
        title: row.title,
        collectibleDomain: next.collectibleDomain,
        category: next.category,
        game: next.game,
        cardName: next.cardName,
        setName: next.setName,
        setCode: next.setCode,
        collectorNumber: next.collectorNumber,
        language: next.language,
        finish: next.finish,
        isGraded: next.isGraded,
        condition: next.condition,
        gradingCompany: next.gradingCompany,
        grade: next.grade,
        certNumber: null,
        series: null,
        edition: null,
        rarity: null,
        artworkVariant: null,
        isPromo: false,
        barcode: null,
        availableQuantity: null,
        sport: null,
        league: null,
        playerName: null,
        team: null,
        releaseYear: null,
        parallelName: null,
        serialNumbered: null,
        isRookie: false,
        isAutograph: false,
        isMemorabilia: false,
        packCount: null,
        cardsPerPack: null,
        priceCents: Number(row.priceCents ?? "0"),
        currency: row.currency ?? "UNKNOWN",
        shippingCents: row.shippingCents ? Number(row.shippingCents) : null,
        inStock: row.inStock,
        productUrl: row.url,
        variantUrl: null,
        imageUrl: row.imageUrl,
        extractedAt: row.lastSeenAt.toISOString(),
      });
      if (recoverableOnly && Number(row.priceCents) <= 0) {
        reasons.push("missing_positive_price");
      }

      if (reasons.length === 0) {
        recovered++;
        if (!dryRun) {
          const current = await client.query(
            `SELECT 1 FROM listings
             WHERE id = $1::bigint AND xmin::text = $2 AND is_active AND match_status = 'PENDING'
             FOR UPDATE`,
            [row.id, row.rowVersion],
          );
          if (current.rowCount === 0) {
            recovered--;
            changedConcurrently++;
            continue;
          }
          const isSingle = next.category === "SINGLE";
          const itemName = (isSingle ? next.cardName : row.title) ?? row.title;
          const normName = normKey(itemName);
          const normSetCode = next.setCode ? normKey(next.setCode) : null;
          const normSetName = next.setName ? normKey(next.setName) : null;
          const normNum = isSingle && next.collectorNumber ? normKey(next.collectorNumber).replace(/^#/, "") : null;

          let productId: string | undefined;
          const findItem = isSingle
            ? await client.query<{ productId: string }>(
                `SELECT product_id::text AS "productId"
                 FROM tcg_items
                 WHERE product_category = 'SINGLE'
                   AND game = $1
                   AND COALESCE(normalized_set_code, normalized_set_name) = $2
                   AND normalized_collector_number = $3
                   AND normalized_name = $4`,
                [next.game, normSetCode ?? normSetName, normNum, normName],
              )
            : await client.query<{ productId: string }>(
                `SELECT product_id::text AS "productId"
                 FROM tcg_items
                 WHERE product_category = 'SEALED'
                   AND game = $1
                   AND normalized_name = $2`,
                [next.game, normName],
              );
          productId = findItem.rows[0]?.productId;

          if (!productId) {
            const pIns = await client.query<{ id: string }>(
              `INSERT INTO products (product_type, name) VALUES ('TCG', $1) RETURNING id::text AS id`,
              [itemName],
            );
            const candidatePid = pIns.rows[0]!.id;
            const iIns = await client.query<{ productId: string }>(
              `INSERT INTO tcg_items (
                 product_id, collectible_domain, game, product_category, name, normalized_name,
                 set_code, normalized_set_code, set_name, normalized_set_name,
                 collector_number, normalized_collector_number
               ) VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
               ON CONFLICT DO NOTHING
               RETURNING product_id::text AS "productId"`,
              [
                candidatePid,
                next.collectibleDomain,
                next.game,
                next.category,
                itemName,
                normName,
                next.setCode,
                normSetCode,
                next.setName,
                normSetName,
                isSingle ? next.collectorNumber : null,
                normNum,
              ],
            );
            if (iIns.rows[0]?.productId) {
              productId = iIns.rows[0].productId;
            } else {
              await client.query(`DELETE FROM products WHERE id = $1::bigint`, [candidatePid]);
              const refetch = await client.query<{ productId: string }>(
                isSingle
                  ? `SELECT product_id::text AS "productId" FROM tcg_items WHERE product_category='SINGLE' AND game=$1 AND COALESCE(normalized_set_code, normalized_set_name)=$2 AND normalized_collector_number=$3 AND normalized_name=$4`
                  : `SELECT product_id::text AS "productId" FROM tcg_items WHERE product_category='SEALED' AND game=$1 AND normalized_name=$2`,
                isSingle ? [next.game, normSetCode ?? normSetName, normNum, normName] : [next.game, normName],
              );
              productId = refetch.rows[0]!.productId;
            }
          }

          const normLang = next.language ? normKey(next.language) : "";
          const normFin = next.finish ? normKey(next.finish) : "";
          const findVar = await client.query<{ variantId: string }>(
            `SELECT variant_id::text AS "variantId"
             FROM tcg_item_variants
             WHERE product_id = $1::bigint AND normalized_language = $2 AND normalized_finish = $3`,
            [productId, normLang, normFin],
          );
          let variantId = findVar.rows[0]?.variantId;
          if (!variantId) {
            const pvIns = await client.query<{ id: string }>(
              `INSERT INTO product_variants (product_id, product_type, image_url) VALUES ($1::bigint, 'TCG', $2) RETURNING id::text AS id`,
              [productId, row.imageUrl],
            );
            const candidateVid = pvIns.rows[0]!.id;
            const tvIns = await client.query<{ variantId: string }>(
              `INSERT INTO tcg_item_variants (variant_id, product_id, language, normalized_language, finish, normalized_finish)
               VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6)
               ON CONFLICT ON CONSTRAINT uq_tcg_item_variants_identity DO NOTHING
               RETURNING variant_id::text AS "variantId"`,
              [candidateVid, productId, next.language, normLang, next.finish, normFin],
            );
            if (tvIns.rows[0]?.variantId) {
              variantId = tvIns.rows[0].variantId;
            } else {
              await client.query(`DELETE FROM product_variants WHERE id = $1::bigint`, [candidateVid]);
              const refetchV = await client.query<{ variantId: string }>(
                `SELECT variant_id::text AS "variantId" FROM tcg_item_variants WHERE product_id=$1::bigint AND normalized_language=$2 AND normalized_finish=$3`,
                [productId, normLang, normFin],
              );
              variantId = refetchV.rows[0]!.variantId;
            }
          }

          await client.query(
            `UPDATE listings
             SET variant_id = $2::bigint,
                 collectible_domain = $3,
                 game = $4,
                 product_category = $5,
                 card_name = COALESCE($6, card_name),
                 set_code = COALESCE($7, set_code),
                 set_name = COALESCE($8, set_name),
                 collector_number = COALESCE($9, collector_number),
                 language = COALESCE($10, language),
                 finish = COALESCE($11, finish),
                 is_graded = $12,
                 card_condition = $13,
                 grading_company = $14,
                 grade = $15,
                 match_status = 'MATCH',
                 updated_at = clock_timestamp()
             WHERE id = $1::bigint`,
            [
              row.id,
              variantId,
              next.collectibleDomain,
              next.game,
              next.category,
              next.cardName,
              next.setCode,
              next.setName,
              next.collectorNumber,
              next.language,
              next.finish,
              next.isGraded,
              next.isGraded ? null : next.condition,
              next.gradingCompany,
              next.grade,
            ],
          );
        }
      } else {
        for (const r of reasons) {
          remainingReasons[r] = (remainingReasons[r] ?? 0) + 1;
        }
        const changedFields =
          next.game !== row.game ||
          next.collectorNumber !== row.collectorNumber ||
          next.language !== row.language ||
          next.finish !== row.finish ||
          next.setCode !== row.setCode ||
          next.setName !== row.setName;
        if (changedFields && !recoverableOnly) {
          metadataUpdatedOnly++;
          if (!dryRun) {
            await client.query(
              `UPDATE listings
               SET collectible_domain = $2,
                   game = $3,
                   card_name = COALESCE($4, card_name),
                   set_code = COALESCE($5, set_code),
                   set_name = COALESCE($6, set_name),
                   collector_number = COALESCE($7, collector_number),
                   language = COALESCE($8, language),
                   finish = COALESCE($9, finish),
                   updated_at = clock_timestamp()
               WHERE id = $1::bigint`,
              [
                row.id,
                next.collectibleDomain,
                next.game,
                next.cardName,
                next.setCode,
                next.setName,
                next.collectorNumber,
                next.language,
                next.finish,
              ],
            );
          }
        }
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  console.log("=== PENDING LISTINGS RECOVERY ===");
  console.log({
    dryRun,
    recoverableOnly,
    scopedRetailers: retailerSlugs?.length ?? null,
    previouslyPending,
    recoveredToMatched: recovered,
    newlyExcludedNonCards: newlyExcluded,
    skippedNonCards,
    changedConcurrently,
    partialAttributesEnriched: metadataUpdatedOnly,
    remainingPending: previouslyPending - recovered - newlyExcluded,
    recoveryRatePct:
      previouslyPending > 0
        ? Number((((recovered + newlyExcluded) / previouslyPending) * 100).toFixed(2))
        : 0,
    remainingReasonsOverlapping: remainingReasons,
  });
} finally {
  await pool.end();
}
