import { z } from "zod";
import { pool } from "../config/database.js";
import { productListingSchema } from "../schemas/productListingSchema.js";
import { normalizeProductIdentity, normalizeText } from "../services/productMatcher.js";
import type { DatabaseExecutor, QueryExecutor } from "./productRepository.js";

const id = z.string().regex(/^[1-9]\d{0,18}$/).refine(
  value => /^\d+$/.test(value) && BigInt(value) <= 9223372036854775807n,
);
const text = z.string().trim().min(1);
const url = z.string().regex(/^https?:\/\/[^/\s]/i).pipe(productListingSchema.shape.url);
const time = z.union([z.date(), productListingSchema.shape.extractedAt]);
const match = z.object({
  matchStatus: z.enum(["PENDING", "MATCH", "NO_MATCH", "UNCERTAIN"]),
  variantId: id.nullable().default(null),
  referenceListingId: id.nullable().default(null),
}).refine(({ matchStatus, variantId, referenceListingId }) => {
  if (matchStatus === "MATCH") return variantId !== null;
  if (variantId !== null) return false;
  return matchStatus === "PENDING" ? referenceListingId === null : referenceListingId !== null;
});

const observation = z.object({
  retailerId: id,
  offerKey: text,
  title: text,
  brand: text.nullable().default(null),
  model: text.nullable().default(null),
  color: text.nullable().default(null),
  condition: productListingSchema.shape.condition.default("UNKNOWN"),
  url,
  imageUrl: url.nullable().default(null),
  isActive: z.boolean().default(true),
  firstSeenAt: time.optional(),
  lastSeenAt: time,
});

export type ListingId = string;
export type ListingMatchInput = z.input<typeof match>;
export type CreateListingInput = z.input<typeof observation> & Partial<ListingMatchInput>;
export type Listing = Omit<z.output<typeof observation>, "firstSeenAt" | "lastSeenAt"> &
  z.output<typeof match> & {
    id: ListingId;
    firstSeenAt: Date;
    lastSeenAt: Date;
    createdAt: Date;
    updatedAt: Date;
  };

export class ListingValidationError extends Error {
  override name = "ListingValidationError";
}

export class DuplicateListingError extends Error {
  override name = "DuplicateListingError";
}

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ListingValidationError(result.error.message);
  return result.data;
}

function prepare(input: CreateListingInput) {
  const data = validate(observation, input);
  const decision = validate(match, { matchStatus: "PENDING", ...input });
  if (decision.matchStatus === "MATCH" &&
      (!data.brand || !data.model || !data.color || data.condition === "UNKNOWN")) {
    throw new ListingValidationError("MATCH requires complete identity and known condition");
  }
  return { ...data, ...decision };
}

const columns = `id::text AS id, retailer_id::text AS "retailerId", variant_id::text AS "variantId",
  offer_key AS "offerKey", title, brand, model, color, condition, url, image_url AS "imageUrl",
  match_status AS "matchStatus", reference_listing_id::text AS "referenceListingId",
  is_active AS "isActive", first_seen_at AS "firstSeenAt", last_seen_at AS "lastSeenAt",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

const insert = `INSERT INTO listings (
    retailer_id, offer_key, title, brand, model, color, condition, url, image_url,
    match_status, variant_id, reference_listing_id, is_active, first_seen_at, last_seen_at
  ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
  ON CONFLICT ON CONSTRAINT uq_listings_retailer_offer`;

function values(data: ReturnType<typeof prepare>) {
  return [
    data.retailerId, data.offerKey, data.title, data.brand, data.model, data.color,
    data.condition, data.url, data.imageUrl, data.matchStatus, data.variantId,
    data.referenceListingId, data.isActive, data.firstSeenAt ?? data.lastSeenAt, data.lastSeenAt,
  ];
}

async function one(db: QueryExecutor, sql: string, params: unknown[]): Promise<Listing | null> {
  const { rows } = await db.query<Listing>(sql, params);
  return rows[0] ?? null;
}

export async function createListing(input: CreateListingInput, client: DatabaseExecutor = pool): Promise<Listing> {
  const row = await one(client, `${insert} DO NOTHING RETURNING ${columns}`, values(prepare(input)));
  if (!row) throw new DuplicateListingError("Retailer offer already exists");
  return row;
}

export async function findListingById(listingId: ListingId, client: DatabaseExecutor = pool) {
  return one(client, `SELECT ${columns} FROM listings WHERE id = $1`, [validate(id, listingId)]);
}

export async function findListingByOfferKey(retailerId: string, offerKey: string, client: DatabaseExecutor = pool) {
  return one(client, `SELECT ${columns} FROM listings WHERE retailer_id = $1 AND offer_key = $2`,
    [validate(id, retailerId), validate(text, offerKey)]);
}

export async function findListingsByVariantId(variantId: string, client: DatabaseExecutor = pool) {
  const db: QueryExecutor = client;
  return (await db.query<Listing>(
    `SELECT ${columns} FROM listings WHERE variant_id = $1 ORDER BY listings.id`, [validate(id, variantId)],
  )).rows;
}

export async function findListingsByRetailerId(retailerId: string, client: DatabaseExecutor = pool) {
  const db: QueryExecutor = client;
  return (await db.query<Listing>(
    `SELECT ${columns} FROM listings WHERE retailer_id = $1 ORDER BY listings.id`, [validate(id, retailerId)],
  )).rows;
}

type Identity = Pick<Listing, "brand" | "model" | "color" | "condition">;

function sameIdentity(left: Identity, right: Identity): boolean {
  const a = normalizeProductIdentity(left.brand, left.model);
  const b = normalizeProductIdentity(right.brand, right.model);
  return a.normalizedBrand === b.normalizedBrand && a.normalizedModel === b.normalizedModel &&
    normalizeText(left.color) === normalizeText(right.color) && left.condition === right.condition;
}

export async function upsertListing(input: CreateListingInput, client: DatabaseExecutor = pool): Promise<Listing> {
  return (await upsertWithOutcome(input, client)).listing;
}

// Ingestion needs the database's timestamp decision. JS Date truncates microseconds.
export async function upsertListingForObservation(input: CreateListingInput, client: QueryExecutor) {
  const result = await upsertWithOutcome(input, client);
  if (!result.identityMatches) {
    throw new ListingValidationError("Observation identity conflicts with the retained listing");
  }
  return result;
}

async function upsertWithOutcome(input: CreateListingInput, client: QueryExecutor) {
  const data = prepare(input);
  const db: QueryExecutor = client;
  const params = values(data);
  for (let attempt = 0; attempt < 8; attempt++) {
    const { rows } = await db.query<Listing & { stale: boolean }>(
      `SELECT ${columns}, last_seen_at >= $3::timestamptz AS stale
       FROM listings WHERE retailer_id = $1 AND offer_key = $2`,
      [data.retailerId, data.offerKey, data.lastSeenAt],
    );
    const previous = rows[0];
    if (previous?.stale) {
      const { stale, ...current } = previous;
      return { listing: current, applied: false, identityMatches: sameIdentity(current, data) };
    }

    // Compare the raw identity again under the conflict lock. A changed snapshot
    // requires fresh normalization, while concurrent match and active edits survive.
    const result = await one(db, `${insert} DO UPDATE SET
        title = EXCLUDED.title, brand = EXCLUDED.brand, model = EXCLUDED.model,
        color = EXCLUDED.color, condition = EXCLUDED.condition, url = EXCLUDED.url,
        image_url = EXCLUDED.image_url, last_seen_at = EXCLUDED.last_seen_at,
        match_status = CASE WHEN $16 THEN listings.match_status ELSE 'PENDING' END,
        variant_id = CASE WHEN $16 THEN listings.variant_id END,
        reference_listing_id = CASE WHEN $16 THEN listings.reference_listing_id END,
        updated_at = clock_timestamp()
      WHERE listings.last_seen_at < EXCLUDED.last_seen_at AND listings.id = $17
        AND (listings.brand, listings.model, listings.color, listings.condition)
          IS NOT DISTINCT FROM ($18::text, $19::text, $20::text, $21::text)
      RETURNING ${columns}`, [
      ...params, previous ? sameIdentity(previous, data) : false, previous?.id ?? null,
      previous?.brand ?? null, previous?.model ?? null, previous?.color ?? null, previous?.condition ?? null,
    ]);
    if (result) return { listing: result, applied: true, identityMatches: true };
  }
  throw new Error("Listing changed repeatedly during upsert");
}

export async function updateListingMatchStatus(
  listingId: ListingId, input: ListingMatchInput, client: DatabaseExecutor = pool,
) {
  const decision = validate(match, input);
  if (decision.referenceListingId === listingId) throw new ListingValidationError("Self-reference");
  return one(client, `UPDATE listings SET match_status = $2, variant_id = $3,
    reference_listing_id = $4, updated_at = clock_timestamp() WHERE id = $1 RETURNING ${columns}`,
    [validate(id, listingId), decision.matchStatus, decision.variantId, decision.referenceListingId]);
}

export async function setListingActiveStatus(
  listingId: ListingId, isActive: boolean, client: DatabaseExecutor = pool,
) {
  return one(client, `UPDATE listings SET is_active = $2, updated_at = clock_timestamp()
    WHERE id = $1 RETURNING ${columns}`, [validate(id, listingId), validate(z.boolean(), isActive)]);
}
