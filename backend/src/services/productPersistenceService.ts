import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import { getOrCreateProduct } from "../repositories/productRepository.js";
import { getOrCreateProductVariant } from "../repositories/productVariantRepository.js";
import { getOrCreateRetailer } from "../repositories/retailerRepository.js";
import {
  findListingsByVariantId, updateListingMatchStatus, upsertListingForObservation,
} from "../repositories/listingRepository.js";
import {
  completeScrapeJob, findScrapeJobById, ScrapeJobStateError, type ScrapeJob,
} from "../repositories/scrapeJobRepository.js";
import {
  findLatestPricesByListingIds, findPriceObservationsByJobId, recordPriceObservation,
} from "../repositories/priceHistoryRepository.js";
import { productListingSchema } from "../schemas/productListingSchema.js";
import type { ProductListing } from "../types/productListing.js";
import { matchProducts } from "./productMatcher.js";
import { compareProductListings } from "./productComparisonPipeline.js";

async function transaction<T>(work: (client: PoolClient) => Promise<T>, readOnly = false): Promise<T> {
  const client = await pool.connect();
  let discard = true;
  try {
    await client.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
    try {
      const result = await work(client);
      await client.query("COMMIT");
      discard = false;
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      discard = false;
      throw error;
    }
  } finally {
    client.release(discard);
  }
}

export async function resolveCatalog(reference: ProductListing) {
  const { title, brand, model, color, condition, imageUrl } = productListingSchema.parse(reference);
  if (!brand || !model || !color || condition === "UNKNOWN") throw new Error("Incomplete reference");
  return transaction(async client => {
    const product = await getOrCreateProduct({ name: title, brand, model }, client);
    const variant = await getOrCreateProductVariant({ productId: product.id, color, imageUrl }, client);
    return { product, variant, condition };
  });
}

function retailerSlug(name: string) {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
}

export async function resolveRetailer(name: string) {
  return getOrCreateRetailer({ name, slug: retailerSlug(name) });
}

export async function persistClaimedOffer(
  claim: ScrapeJob,
  input: ProductListing,
  catalog: Awaited<ReturnType<typeof resolveCatalog>>,
  referenceId: string | null,
) {
  const offer = productListingSchema.parse(input);
  const { id, workerId, attemptCount } = claim;
  if (!workerId || claim.status !== "RUNNING") throw new ScrapeJobStateError("Expected a claimed job");

  return transaction(async client => {
    // Serialize retries before inspecting job state. Completion checks the live lease again.
    const locked = await client.query(
      `SELECT j.id FROM scrape_jobs j JOIN retailers r ON r.id = j.retailer_id
       WHERE j.id = $1 AND r.slug = $2 FOR UPDATE OF j`,
      [id, retailerSlug(offer.retailer)],
    );
    if (!locked.rowCount) throw new ScrapeJobStateError("Offer retailer does not match the job");
    const job = await findScrapeJobById(id, client);
    if (!job || job.retailerId !== claim.retailerId || job.targetUrl !== offer.url ||
        job.attemptCount !== attemptCount) {
      throw new ScrapeJobStateError("Job does not match the claimed offer");
    }
    if (job.status === "SUCCEEDED") {
      const [original] = await findPriceObservationsByJobId(id, client);
      if (!original) throw new Error("Completed job has no observation");
      return original;
    }
    if (job.status !== "RUNNING" || job.workerId !== workerId) {
      throw new ScrapeJobStateError("Job is not owned by this worker");
    }

    const { product, variant, condition } = catalog;
    const { decision } = matchProducts({
      ...offer, brand: product.brand, model: product.model, color: variant.color, condition,
    }, offer);
    const { listing, applied } = await upsertListingForObservation({
      retailerId: job.retailerId, offerKey: offer.url, title: offer.title,
      brand: offer.brand, model: offer.model, color: offer.color, condition: offer.condition,
      url: offer.url, imageUrl: offer.imageUrl, lastSeenAt: offer.extractedAt,
    }, client);

    if (applied && listing.matchStatus === "PENDING") {
      await updateListingMatchStatus(listing.id, {
        matchStatus: decision,
        variantId: decision === "MATCH" ? variant.id : null,
        referenceListingId: referenceId === listing.id ? null : referenceId,
      }, client);
    }
    const observation = await recordPriceObservation({
      listingId: listing.id, retailerId: job.retailerId, scrapeJobId: id,
      priceCents: offer.priceCents, shippingCents: offer.shippingCents, currency: offer.currency,
      inStock: offer.inStock, observedAt: offer.extractedAt,
    }, client);
    await completeScrapeJob({ id, workerId, attemptCount }, client);
    return observation;
  });
}

export async function comparePersistedVariant(variantId: string, referenceId: string) {
  return transaction(async client => {
    const listings = (await findListingsByVariantId(variantId, client)).filter(row => row.isActive);
    const { rows } = await client.query<{ id: string; name: string }>(
      "SELECT id::text AS id, name FROM retailers WHERE is_active AND id = ANY($1::bigint[])",
      [listings.map(row => row.retailerId)],
    );
    const retailers = new Map(rows.map(row => [row.id, row.name]));
    const latest = await findLatestPricesByListingIds(listings.map(row => row.id), client);
    const observations = new Map(latest.map(row => [row.listingId, row]));
    const candidates = new Map<string, ProductListing>();
    for (const row of listings) {
      const retailer = retailers.get(row.retailerId);
      if (!retailer) continue;
      const observation = observations.get(row.id);
      if (!observation) throw new Error("Listing has no stored observation");
      candidates.set(row.id, productListingSchema.parse({
        title: row.title, brand: row.brand, model: row.model, color: row.color,
        condition: row.condition, retailer, url: row.url, imageUrl: row.imageUrl,
        priceCents: observation.priceCents, shippingCents: observation.shippingCents,
        currency: observation.currency, inStock: observation.inStock,
        extractedAt: observation.observedAt.toISOString(),
      }));
    }
    const reference = candidates.get(referenceId);
    if (!reference) throw new Error("Reference listing unavailable");
    return compareProductListings(reference, [...candidates.values()]);
  }, true);
}
