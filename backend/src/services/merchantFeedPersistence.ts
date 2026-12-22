import type { PoolClient } from "pg";
import type { ScrapeJob } from "../repositories/scrapeJobRepository.js";
import { ingestMerchantFeed, type MerchantFeedIngestOptions } from "../ingestion/merchantFeedAdapter.js";
import { persistTcgOfferBatchInTransaction } from "./tcgPersistenceService.js";

/** Caller owns the transaction and job finalization. Partial exports never imply delistings. */
export async function persistMerchantFeedInTransaction(
  content: string,
  options: MerchantFeedIngestOptions & { extractedAt: string },
  claim: ScrapeJob,
  scanGeneration: number,
  db: PoolClient,
) {
  const result = ingestMerchantFeed(content, options);
  const { rowCount } = await db.query(
    `SELECT 1 FROM scrape_jobs j JOIN retailers r ON r.id = j.retailer_id
     WHERE j.id = $1 AND r.id = $2 AND r.slug = $3 AND j.worker_id = $4
       AND j.attempt_count = $5 AND j.status = 'RUNNING' AND j.lease_expires_at > clock_timestamp()
     FOR UPDATE OF j`,
    [claim.id, claim.retailerId, options.retailer.slug, claim.workerId, claim.attemptCount],
  );
  if (!rowCount) throw new Error("Merchant feed claim mismatch or expired lease");
  let priceHistoryWritten = 0;
  for (let start = 0; start < result.offers.length; start += 500) {
    const batch = await persistTcgOfferBatchInTransaction({
      retailerId: claim.retailerId,
      scrapeJobId: claim.id,
      catalogScope: options.offerKeyPrefix ?? "merchant-feed",
      scanGeneration,
      checkedAt: options.extractedAt,
      offers: result.offers.slice(start, start + 500),
    }, db);
    priceHistoryWritten += batch.priceHistoryWritten;
  }
  return { ...result, priceHistoryWritten };
}
