import "dotenv/config";
import fs from "node:fs";
import pg from "pg";
import { loadRetailerDirectory } from "../ingestion/retailerDirectory.js";
import { recoverPendingListingAttributes } from "../normalizers/tcgNormalizer.js";
import { getUnresolvedReasons, selectCompatibleTcgItem } from "../services/tcgPersistenceService.js";
import type { ProductCategory, TcgOffer } from "../types/tcgListing.js";

function normKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ");
}

const args = process.argv.slice(2);
const dryRun = !args.includes("--execute") || args.includes("--dry-run");
// --simulate runs the full write path inside a transaction and always rolls it back,
// so the preview reports exact match/ambiguity counts instead of metadata eligibility.
const simulate = dryRun && args.includes("--simulate");
const applyWrites = !dryRun || simulate;

function pathFlag(name: string): string | null {
  const idx = args.indexOf(name);
  if (idx === -1) return null;
  const value = args[idx + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a file path`);
  return value;
}

const backupPath = pathFlag("--backup");
const rollbackPath = pathFlag("--rollback");
if (!dryRun && !rollbackPath && !backupPath) {
  throw new Error("--execute requires --backup <journal.jsonl> so the remediation can be reverted");
}
if (backupPath && fs.existsSync(backupPath)) {
  throw new Error("--backup refuses to overwrite an existing journal");
}

/** Listing columns rewritten by this tool; the journal stores them before and after each change. */
interface ListingState {
  variantId: string | null;
  matchStatus: string;
  isActive: boolean;
  collectibleDomain: string | null;
  game: string | null;
  productCategory: string | null;
  cardName: string | null;
  setCode: string | null;
  setName: string | null;
  collectorNumber: string | null;
  language: string | null;
  finish: string | null;
  isGraded: boolean;
  cardCondition: string | null;
  gradingCompany: string | null;
  grade: string | null;
}

interface JournalEntry {
  id: string;
  action: "EXCLUDE" | "MATCH" | "ENRICH";
  before: ListingState;
}

const STATE_SQL = `
  l.variant_id::text AS "variantId", l.match_status AS "matchStatus", l.is_active AS "isActive",
  l.collectible_domain AS "collectibleDomain", l.game, l.product_category AS "productCategory",
  l.card_name AS "cardName", l.set_code AS "setCode", l.set_name AS "setName",
  l.collector_number AS "collectorNumber", l.language, l.finish, l.is_graded AS "isGraded",
  l.card_condition AS "cardCondition", l.grading_company AS "gradingCompany", l.grade`;

function sameState(a: ListingState, b: ListingState): boolean {
  return (Object.keys(a) as (keyof ListingState)[]).every(key => a[key] === b[key]);
}

if (rollbackPath) {
  await rollbackJournal(rollbackPath, dryRun);
  process.exit(0);
}

/**
 * Restores journaled listings to their pre-remediation state. A row is restored only when its
 * current state still equals the state the remediation wrote; later changes are reported, not overwritten.
 */
async function rollbackJournal(journalPath: string, previewOnly: boolean): Promise<void> {
  const lines = fs.readFileSync(journalPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
  const header = JSON.parse(lines[0] ?? "{}") as { kind?: string };
  if (header.kind !== "recoverPendingOffers.journal") throw new Error("Not a recovery journal");
  const entries = lines.slice(1).map(line => JSON.parse(line) as JournalEntry & { after?: ListingState });
  const rollbackPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await rollbackPool.connect();
  let restored = 0;
  let conflicts = 0;
  let missing = 0;
  try {
    await client.query("BEGIN");
    for (const entry of entries) {
      if (!entry.after) continue; // change never reached the database
      const { rows } = await client.query<ListingState>(
        `SELECT ${STATE_SQL} FROM listings l WHERE l.id = $1::bigint FOR UPDATE`,
        [entry.id],
      );
      const current = rows[0];
      if (!current) {
        missing++;
      } else if (!sameState(current, entry.after)) {
        conflicts++;
      } else {
        const b = entry.before;
        await client.query(
          `UPDATE listings SET variant_id = $2::bigint, match_status = $3, is_active = $4,
             collectible_domain = $5, game = $6, product_category = $7, card_name = $8,
             set_code = $9, set_name = $10, collector_number = $11, language = $12, finish = $13,
             is_graded = $14, card_condition = $15, grading_company = $16, grade = $17,
             updated_at = clock_timestamp()
           WHERE id = $1::bigint`,
          [entry.id, b.variantId, b.matchStatus, b.isActive, b.collectibleDomain, b.game, b.productCategory,
            b.cardName, b.setCode, b.setName, b.collectorNumber, b.language, b.finish, b.isGraded,
            b.cardCondition, b.gradingCompany, b.grade],
        );
        restored++;
      }
    }
    await client.query(previewOnly ? "ROLLBACK" : "COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await rollbackPool.end();
  }
  console.log("=== PENDING LISTINGS ROLLBACK ===");
  console.log({ dryRun: previewOnly, journaled: entries.length, restored, conflicts, missing });
}
const recoverableOnly = args.includes("--only-recoverable");
// --include-matched re-resolves ledger-listed MATCH rows (e.g. reprints attached to the wrong
// canonical item). It is limited to an explicit ledger and to the re-match path: matched rows are
// never deactivated or partially rewritten.
const includeMatched = args.includes("--include-matched");
if (includeMatched && (!args.includes("--ledger") || !recoverableOnly)) {
  throw new Error("--include-matched requires --ledger and --only-recoverable");
}
const candidateStatuses = includeMatched ? ["PENDING", "MATCH"] : ["PENDING"];
const scopeIndex = args.indexOf("--retailer-file");
const scopePath = scopeIndex === -1 ? null : args[scopeIndex + 1];
if (scopeIndex !== -1 && (!scopePath || scopePath.startsWith("--"))) {
  throw new Error("--retailer-file requires a retailer directory path");
}
const ledgerIndex = args.indexOf("--ledger");
const ledgerPath = ledgerIndex === -1 ? null : args[ledgerIndex + 1];
const actionIndex = args.indexOf("--ledger-action");
const ledgerAction = actionIndex === -1 ? "SEALED_SINGLE" : (args[actionIndex + 1] ?? "SEALED_SINGLE");
if (ledgerIndex !== -1 && (!ledgerPath || ledgerPath.startsWith("--"))) {
  throw new Error("--ledger requires a JSONL ledger path");
}
const scopedListingIds: string[] | null = ledgerPath
  ? fs
      .readFileSync(ledgerPath, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => JSON.parse(line) as { id?: string | number; action?: string })
      .filter(rec => rec.action === ledgerAction && rec.id !== undefined)
      .map(rec => String(rec.id))
  : null;
if (!dryRun && !scopedListingIds?.length && !scopePath) {
  throw new Error("--execute requires --ledger or --retailer-file");
}
const retailerSlugs = scopePath ? loadRetailerDirectory([scopePath]).entries.map(entry => entry.slug) : null;
if (retailerSlugs?.length === 0) throw new Error("No retailers found in the supplied directory");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ...(dryRun && !simulate ? { options: "-c default_transaction_read_only=on" } : {}) });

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
      AND l.is_active = TRUE AND r.is_active = TRUE
      AND l.match_status::text = ANY($3::text[])
      AND ($1::text[] IS NULL OR r.slug = ANY($1::text[]))
      AND ($2::bigint[] IS NULL OR l.id = ANY($2::bigint[]))
    ORDER BY l.id
  `, [retailerSlugs, scopedListingIds, candidateStatuses]);

  const previouslyPending = pendingRows.length;
  let recovered = 0;
  let newlyExcluded = 0;
  let metadataUpdatedOnly = 0;
  let skippedNonCards = 0;
  let changedConcurrently = 0;
  let ambiguousPreserved = 0;
  const remainingReasons: Record<string, number> = {};

  const client = await pool.connect();
  const journal: (JournalEntry & { after: ListingState })[] = [];
  const readState = async (id: string): Promise<ListingState | undefined> =>
    (await client.query<ListingState>(`SELECT ${STATE_SQL} FROM listings l WHERE l.id = $1::bigint`, [id])).rows[0];
  const journaled = async (id: string, action: JournalEntry["action"], write: () => Promise<pg.QueryResult>) => {
    const before = await readState(id);
    const result = await write();
    const after = result.rowCount ? await readState(id) : undefined;
    if (before && after) journal.push({ id, action, before, after });
    return result;
  };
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
        if (applyWrites) {
          await journaled(row.id, "EXCLUDE", () => client.query(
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
             WHERE id = $1::bigint AND xmin::text = $5 AND is_active AND match_status = 'PENDING'`,
            [row.id, next.collectibleDomain, next.game, next.category, row.rowVersion],
          ));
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
      if (Number(row.priceCents) <= 0) {
        reasons.push("missing_positive_price");
      }

      if (reasons.length === 0) {
        recovered++;
        if (applyWrites) {
          const current = await client.query(
            `SELECT 1 FROM listings
             WHERE id = $1::bigint AND xmin::text = $2 AND is_active AND match_status::text = ANY($3::text[])
             FOR UPDATE`,
            [row.id, row.rowVersion, candidateStatuses],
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
          let isAmbiguous = false;
          if (isSingle) {
            const findItem = await client.query<{
              productId: string;
              setCode: string | null;
              setName: string | null;
            }>(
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
              [next.game, normSetCode ?? normSetName, normNum, normName, normSetName, normSetCode],
            );
            const selected = selectCompatibleTcgItem(next.setCode, next.setName, findItem.rows);
            isAmbiguous = selected.ambiguous;
            productId = selected.productId;
          } else {
            const findItem = await client.query<{ productId: string }>(
              `SELECT product_id::text AS "productId"
               FROM tcg_items
               WHERE product_category = 'SEALED'
                 AND game = $1
                 AND normalized_name = $2`,
              [next.game, normName],
            );
            productId = findItem.rows[0]?.productId;
          }

          if (!isAmbiguous && !productId) {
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
              if (isSingle) {
                const refetch = await client.query<{
                  productId: string;
                  setCode: string | null;
                  setName: string | null;
                }>(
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
                  [next.game, normSetCode ?? normSetName, normNum, normName, normSetName, normSetCode],
                );
                const selected = selectCompatibleTcgItem(next.setCode, next.setName, refetch.rows);
                if (selected.productId) {
                  productId = selected.productId;
                } else {
                  isAmbiguous = true;
                }
              } else {
                const refetch = await client.query<{ productId: string }>(
                  `SELECT product_id::text AS "productId" FROM tcg_items WHERE product_category='SEALED' AND game=$1 AND normalized_name=$2`,
                  [next.game, normName],
                );
                productId = refetch.rows[0]!.productId;
              }
            }
          }

          if (isAmbiguous || !productId) {
            recovered--;
            ambiguousPreserved++;
            remainingReasons["ambiguous_set_identity_collision"] =
              (remainingReasons["ambiguous_set_identity_collision"] ?? 0) + 1;
            continue;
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

          await journaled(row.id, "MATCH", () => client.query(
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
          ));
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
          if (applyWrites) {
            await journaled(row.id, "ENRICH", () => client.query(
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
               WHERE id = $1::bigint AND xmin::text = $10 AND is_active AND match_status = 'PENDING'`,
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
                row.rowVersion,
              ],
            ));
          }
        }
      }
    }
    if (!dryRun && backupPath) {
      // Durable journal before COMMIT: if COMMIT fails, rollback finds no matching "after" state and skips.
      const fd = fs.openSync(backupPath, "wx", 0o600);
      fs.writeSync(fd, JSON.stringify({ kind: "recoverPendingOffers.journal", createdAt: new Date().toISOString(), entries: journal.length }) + "\n");
      for (const entry of journal) fs.writeSync(fd, JSON.stringify(entry) + "\n");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
    }
    await client.query(dryRun ? "ROLLBACK" : "COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  console.log("=== PENDING LISTINGS RECOVERY ===");
  console.log({
    dryRun,
    simulate,
    journaledChanges: dryRun ? 0 : journal.length,
    includeMatched,
    variantChanged: journal.filter(entry => entry.before.variantId !== entry.after.variantId).length,
    recoverableOnly,
    scopedRetailers: retailerSlugs?.length ?? null,
    previouslyPending,
    ...(!applyWrites ? { metadataEligibleForMatching: recovered } : dryRun ? { simulatedMatches: recovered } : { recoveredToMatched: recovered }),
    ambiguousPreserved,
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
