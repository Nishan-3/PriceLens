import { pool } from "../config/database.js";
import type { DatabaseExecutor, QueryExecutor } from "./productRepository.js";

export type RetailerId = string;

export interface CreateRetailerInput {
  name: string;
  slug: string;
  baseUrl?: string | null;
  isActive?: boolean;
}

export interface Retailer {
  id: RetailerId;
  name: string;
  slug: string;
  baseUrl: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export class RetailerValidationError extends Error {
  override name = "RetailerValidationError";
}

export class DuplicateRetailerError extends Error {
  override name = "DuplicateRetailerError";
}

const columns = `id::text AS id, name, slug, base_url AS "baseUrl",
  is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt"`;

function validateId(id: string): RetailerId {
  if (typeof id !== "string" || !/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
    throw new RetailerValidationError("Expected a positive PostgreSQL BIGINT string");
  }
  return id;
}

function normalizeSlug(value: string): string {
  const slug = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
    throw new RetailerValidationError("Invalid retailer slug");
  }
  return slug;
}

function validateStatus(value: boolean): boolean {
  if (typeof value !== "boolean") throw new RetailerValidationError("Expected a boolean status");
  return value;
}

function validateCreate(input: CreateRetailerInput) {
  if (typeof input?.name !== "string" || !input.name.trim()) {
    throw new RetailerValidationError("Retailer name must be a non-empty string");
  }
  const baseUrl = input.baseUrl ?? null;
  if (baseUrl !== null && (
    typeof baseUrl !== "string" || !/^https?:\/\/[^/\s]/i.test(baseUrl) ||
    /[\s\\]/.test(baseUrl) || !URL.canParse(baseUrl)
  )) {
    throw new RetailerValidationError("Expected an HTTP or HTTPS base URL");
  }
  return {
    name: input.name.trim(),
    slug: normalizeSlug(input.slug),
    baseUrl,
    isActive: input.isActive === undefined ? true : validateStatus(input.isActive),
  };
}

function normalizeRetailerDomain(baseUrl: string): string {
  return new URL(baseUrl).hostname.trim().toLowerCase().replace(/^www\./, "");
}

async function insert(input: ReturnType<typeof validateCreate>, db: QueryExecutor) {
  try {
    const { rows } = await db.query<Retailer>(
      `INSERT INTO retailers (name, slug, base_url, is_active)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ON CONSTRAINT uq_retailers_slug DO NOTHING
       RETURNING ${columns}`,
      [input.name, input.slug, input.baseUrl, input.isActive],
    );
    return rows[0] ?? null;
  } catch (error) {
    const pgCode =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : "";
    if (pgCode === "23505") {
      throw new DuplicateRetailerError("Retailer domain or slug already exists");
    }
    throw error;
  }
}

export async function createRetailer(
  input: CreateRetailerInput,
  client: DatabaseExecutor = pool,
): Promise<Retailer> {
  const data = validateCreate(input);
  if (data.baseUrl) {
    const existingByDomain = await findRetailerByNormalizedDomain(normalizeRetailerDomain(data.baseUrl), client);
    if (existingByDomain) {
      throw new DuplicateRetailerError(`Retailer domain ${normalizeRetailerDomain(data.baseUrl)} already exists`);
    }
  }
  const row = await insert(data, client);
  if (!row) throw new DuplicateRetailerError("Retailer slug already exists");
  return row;
}

export async function findRetailerByNormalizedDomain(
  domain: string,
  client: DatabaseExecutor = pool,
): Promise<Retailer | null> {
  const norm = domain.trim().toLowerCase().replace(/^www\./, "");
  if (!norm) return null;
  const db: QueryExecutor = client;
  const { rows } = await db.query<Retailer>(
    `SELECT ${columns}
     FROM retailers
     WHERE base_url IS NOT NULL
       AND regexp_replace(lower(base_url), '^https?://(www\\.)?([^/]+).*$', '\\2') = $1
     ORDER BY id ASC
     LIMIT 1`,
    [norm],
  );
  return rows[0] ?? null;
}

export async function findRetailerById(
  id: RetailerId,
  client: DatabaseExecutor = pool,
): Promise<Retailer | null> {
  const db: QueryExecutor = client;
  const { rows } = await db.query<Retailer>(
    `SELECT ${columns} FROM retailers WHERE id = $1`,
    [validateId(id)],
  );
  return rows[0] ?? null;
}

async function lookup(slug: string, db: QueryExecutor) {
  const { rows } = await db.query<Retailer>(
    `SELECT ${columns} FROM retailers WHERE slug = $1`,
    [slug],
  );
  return rows[0] ?? null;
}

export async function findRetailerBySlug(
  slug: string,
  client: DatabaseExecutor = pool,
): Promise<Retailer | null> {
  return lookup(normalizeSlug(slug), client);
}

export async function findActiveRetailers(client: DatabaseExecutor = pool): Promise<Retailer[]> {
  const db: QueryExecutor = client;
  const { rows } = await db.query<Retailer>(
    `SELECT ${columns} FROM retailers WHERE is_active ORDER BY slug`,
  );
  return rows;
}

export async function getOrCreateRetailer(
  input: CreateRetailerInput,
  client: DatabaseExecutor = pool,
): Promise<Retailer> {
  const data = validateCreate(input);
  const existing = await lookup(data.slug, client);
  if (existing) return existing;
  if (data.baseUrl) {
    const existingDomain = await findRetailerByNormalizedDomain(normalizeRetailerDomain(data.baseUrl), client);
    if (existingDomain) return existingDomain;
  }

  // A concurrent winner may disappear before the next READ COMMITTED snapshot.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await insert(data, client) ?? await lookup(data.slug, client);
    if (row) return row;
  }
  throw new Error("Retailer disappeared after three insert conflicts");
}

export async function setRetailerActiveStatus(
  id: RetailerId,
  isActive: boolean,
  client: DatabaseExecutor = pool,
): Promise<Retailer | null> {
  const db: QueryExecutor = client;
  const { rows } = await db.query<Retailer>(
    `UPDATE retailers
     SET is_active = $2,
         updated_at = CASE WHEN is_active IS DISTINCT FROM $2 THEN clock_timestamp() ELSE updated_at END
     WHERE id = $1
     RETURNING ${columns}`,
    [validateId(id), validateStatus(isActive)],
  );
  return rows[0] ?? null;
}
