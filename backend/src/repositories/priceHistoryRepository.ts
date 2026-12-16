import { z } from "zod";
import { pool } from "../config/database.js";
import type { DatabaseExecutor, QueryExecutor } from "./productRepository.js";

const id = z.string().regex(/^[1-9]\d{0,18}$/).pipe(
  z.string().refine(value => BigInt(value) <= 9223372036854775807n),
);
const cents = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const isoCurrency = z.string().regex(/^[A-Z]{3}$/);
const observationCurrency = z.string().regex(/^([A-Z]{3}|UNKNOWN)$/);
const timestamp = z.union([z.date(), z.iso.datetime({ offset: true })]);
const observation = z.object({
  retailerId: id,
  listingId: id,
  scrapeJobId: id,
  priceCents: cents,
  shippingCents: cents.nullable(),
  currency: observationCurrency,
  inStock: z.boolean().nullable(),
  observedAt: timestamp,
});

const page = z.object({
  from: timestamp.optional(),
  to: timestamp.optional(),
  limit: z.int().min(1).max(100).default(50),
  offset: z.int().min(0).max(100000).default(0),
}).refine(({ from, to }) => !from || !to || new Date(from) <= new Date(to));

export type RecordPriceObservationInput = z.input<typeof observation>;
export type PriceHistoryOptions = z.input<typeof page>;
export type PriceObservation = Omit<RecordPriceObservationInput, "observedAt"> & {
  id: string;
  observedAt: Date;
  createdAt: Date;
};

export class PriceHistoryValidationError extends Error {
  override name = "PriceHistoryValidationError";
}

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new PriceHistoryValidationError(result.error.message);
  return result.data;
}

const columns = `h.id::text AS id, h.retailer_id::text AS "retailerId", h.listing_id::text AS "listingId",
  h.scrape_job_id::text AS "scrapeJobId", h.price_cents AS "priceCents",
  h.shipping_cents AS "shippingCents", h.currency, h.in_stock AS "inStock",
  h.observed_at AS "observedAt", h.created_at AS "createdAt"`;
const newest = "h.observed_at DESC, h.id DESC";

// pg reads BIGINT as text. Only the two individually bounded amounts become numbers.
type Row = Omit<PriceObservation, "priceCents" | "shippingCents"> & {
  priceCents: string;
  shippingCents: string | null;
};

function mapObservation(row: Row): PriceObservation {
  return {
    ...row,
    priceCents: validate(cents, Number(row.priceCents)),
    shippingCents: row.shippingCents === null ? null : validate(cents, Number(row.shippingCents)),
  };
}

async function one(db: QueryExecutor, sql: string, params: unknown[]): Promise<PriceObservation | null> {
  const { rows } = await db.query<Row>(sql, params);
  return rows[0] ? mapObservation(rows[0]) : null;
}

export async function recordPriceObservation(
  input: RecordPriceObservationInput, client: DatabaseExecutor = pool,
): Promise<PriceObservation> {
  const data = validate(observation, input);
  const key = [data.listingId, data.scrapeJobId, data.retailerId];
  const inserted = await one(client, `
    INSERT INTO price_history AS h
      (listing_id, scrape_job_id, retailer_id, price_cents, shipping_cents, currency, in_stock, observed_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT ON CONSTRAINT uq_price_history_listing_job DO NOTHING
    RETURNING ${columns}`,
    [...key, data.priceCents, data.shippingCents, data.currency, data.inStock, data.observedAt]);
  if (inserted) return inserted;

  // A new READ COMMITTED snapshot can see the concurrent winner. A conflicting
  // insert skips FK checks, so require the original retailer on this path too.
  const existing = await one(client, `SELECT ${columns} FROM price_history h
    WHERE h.listing_id = $1 AND h.scrape_job_id = $2 AND h.retailer_id = $3`, key);
  if (!existing) throw new PriceHistoryValidationError("Observation conflicts with another retailer");
  return existing;
}

export async function findPriceObservationById(observationId: string, client: DatabaseExecutor = pool) {
  return one(client, `SELECT ${columns} FROM price_history h WHERE h.id = $1`, [validate(id, observationId)]);
}

export async function findLatestPriceByListingId(listingId: string, client: DatabaseExecutor = pool) {
  return one(client, `SELECT ${columns} FROM price_history h
    WHERE h.listing_id = $1 ORDER BY ${newest} LIMIT 1`, [validate(id, listingId)]);
}

// Half-open time windows allow consecutive pages of dates without overlapping boundaries.
async function history(
  field: "listing_id" | "scrape_job_id", key: string,
  options: PriceHistoryOptions | DatabaseExecutor, client: QueryExecutor,
): Promise<PriceObservation[]> {
  const db: QueryExecutor = "query" in options ? options : client;
  const { from, to, limit, offset } = validate(page, "query" in options ? {} : options);
  const { rows } = await db.query<Row>(`SELECT ${columns} FROM price_history h
    WHERE h.${field} = $1
      AND ($2::timestamptz IS NULL OR h.observed_at >= $2)
      AND ($3::timestamptz IS NULL OR h.observed_at < $3)
    ORDER BY ${newest} LIMIT $4 OFFSET $5`, [validate(id, key), from ?? null, to ?? null, limit, offset]);
  return rows.map(mapObservation);
}

export async function findPriceHistoryByListingId(
  listingId: string, options: PriceHistoryOptions | DatabaseExecutor = {}, client: DatabaseExecutor = pool,
) {
  return history("listing_id", listingId, options, client);
}

export async function findPriceObservationsByJobId(
  scrapeJobId: string, options: PriceHistoryOptions | DatabaseExecutor = {}, client: DatabaseExecutor = pool,
) {
  return history("scrape_job_id", scrapeJobId, options, client);
}

export async function findLatestPricesByListingIds(
  listingIds: readonly string[], client: DatabaseExecutor = pool,
): Promise<PriceObservation[]> {
  const ids = validate(z.array(id), listingIds);
  if (!ids.length) return [];
  const db: QueryExecutor = client;
  const { rows } = await db.query<Row>(`
    SELECT ${columns}
    FROM (SELECT DISTINCT unnest($1::bigint[]) AS listing_id) requested
    CROSS JOIN LATERAL (
      SELECT * FROM price_history p WHERE p.listing_id = requested.listing_id
      ORDER BY p.observed_at DESC, p.id DESC LIMIT 1
    ) h ORDER BY ${newest}`, [ids]);
  return rows.map(mapObservation);
}

export async function findLowestHistoricalPrice(
  listingId: string, currencyCode: string, client: DatabaseExecutor = pool,
): Promise<(PriceObservation & { totalCents: bigint }) | null> {
  const result = await one(client, `SELECT ${columns} FROM price_history h
    WHERE h.listing_id = $1 AND h.currency = $2 AND h.in_stock IS TRUE AND h.shipping_cents IS NOT NULL
    ORDER BY h.price_cents + h.shipping_cents, ${newest} LIMIT 1`,
    [validate(id, listingId), validate(isoCurrency, currencyCode)]);
  if (!result || result.shippingCents === null) return null;
  return { ...result, totalCents: BigInt(result.priceCents) + BigInt(result.shippingCents) };
}
