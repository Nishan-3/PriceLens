import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import { pool } from "../config/database.js";
import { normalizeProductIdentity, normalizeText } from "../services/productMatcher.js";

const MAX_PG_BIGINT = 9223372036854775807n;
const POSITIVE_BIGINT_PATTERN = /^[1-9]\d{0,18}$/;

const PRODUCT_COLUMNS =
  "id, name, brand, model, normalized_brand, normalized_model, created_at, updated_at";

export type ProductId = string;

export interface QueryExecutor {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

export type DatabaseExecutor = Pool | PoolClient | QueryExecutor;

export interface CreateProductInput {
  name: string;
  brand: string;
  model: string;
}

export interface ProductIdentityInput {
  brand: string;
  model: string;
}

export interface ProductSearch {
  search?: string | undefined;
  brand?: string | undefined;
  page: number;
  limit: number;
}

export interface Product {
  id: ProductId;
  name: string;
  brand: string;
  model: string;
  normalizedBrand: string;
  normalizedModel: string;
  createdAt: Date;
  updatedAt: Date;
}

interface ProductRow {
  id: string;
  name: string;
  brand: string;
  model: string;
  normalized_brand: string;
  normalized_model: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface NormalizedProductInput {
  name: string;
  brand: string;
  model: string;
  normalizedBrand: string;
  normalizedModel: string;
}

interface NormalizedIdentity {
  brand: string;
  model: string;
  normalizedBrand: string;
  normalizedModel: string;
}

export class ProductValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProductValidationError";
  }
}

export class DuplicateProductError extends Error {
  readonly normalizedBrand: string;
  readonly normalizedModel: string;

  constructor(normalizedBrand: string, normalizedModel: string) {
    super(`Product already exists for normalized identity (${normalizedBrand}, ${normalizedModel})`);
    this.name = "DuplicateProductError";
    this.normalizedBrand = normalizedBrand;
    this.normalizedModel = normalizedModel;
  }
}

function validateProductId(id: ProductId): ProductId {
  if (typeof id !== "string" || !POSITIVE_BIGINT_PATTERN.test(id)) {
    throw new ProductValidationError("Product id must be a positive 64-bit integer string");
  }
  if (BigInt(id) > MAX_PG_BIGINT) {
    throw new ProductValidationError("Product id exceeds PostgreSQL BIGINT range");
  }
  return id;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new ProductValidationError(`Product ${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ProductValidationError(`Product ${field} must not be empty`);
  }
  return trimmed;
}

function validateIdentityInput(identity: ProductIdentityInput): NormalizedIdentity {
  if (typeof identity !== "object" || identity === null) {
    throw new ProductValidationError("Product identity must be an object");
  }
  const brand = requireNonEmptyString(identity.brand, "brand");
  const model = requireNonEmptyString(identity.model, "model");
  const { normalizedBrand, normalizedModel } = normalizeProductIdentity(brand, model);
  if (!normalizedBrand) {
    throw new ProductValidationError("Product brand must normalize to a non-empty value");
  }
  if (!normalizedModel) {
    throw new ProductValidationError("Product model must normalize to a non-empty value");
  }
  return { brand, model, normalizedBrand, normalizedModel };
}

function validateCreateInput(input: CreateProductInput): NormalizedProductInput {
  if (typeof input !== "object" || input === null) {
    throw new ProductValidationError("Product input must be an object");
  }
  const name = requireNonEmptyString(input.name, "name");
  return { name, ...validateIdentityInput(input) };
}

function mapProductRow(row: ProductRow): Product {
  if (typeof row.id !== "string" || !POSITIVE_BIGINT_PATTERN.test(row.id)) {
    throw new Error("Unexpected product id format returned from PostgreSQL");
  }
  return {
    id: row.id,
    name: row.name,
    brand: row.brand,
    model: row.model,
    normalizedBrand: row.normalized_brand,
    normalizedModel: row.normalized_model,
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at),
  };
}

async function selectByNormalizedIdentity(
  normalizedBrand: string,
  normalizedModel: string,
  executor: QueryExecutor,
): Promise<Product | null> {
  const { rows } = await executor.query<ProductRow>(
    `SELECT ${PRODUCT_COLUMNS}
     FROM products
     WHERE normalized_brand = $1 AND normalized_model = $2`,
    [normalizedBrand, normalizedModel],
  );
  const row = rows[0];
  return row ? mapProductRow(row) : null;
}

/**
 * Inserts a new product row using normalized brand and model identity.
 * Throws ProductValidationError on invalid input and DuplicateProductError
 * when the normalized identity already exists.
 */
export async function createProduct(
  input: CreateProductInput,
  client: DatabaseExecutor = pool,
): Promise<Product> {
  const { name, brand, model, normalizedBrand, normalizedModel } = validateCreateInput(input);
  const executor: QueryExecutor = client;

  const { rows } = await executor.query<ProductRow>(
    `INSERT INTO products (name, brand, model, normalized_brand, normalized_model)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ON CONSTRAINT uq_products_identity DO NOTHING
     RETURNING ${PRODUCT_COLUMNS}`,
    [name, brand, model, normalizedBrand, normalizedModel],
  );
  const row = rows[0];
  if (!row) throw new DuplicateProductError(normalizedBrand, normalizedModel);
  return mapProductRow(row);
}

/**
 * Retrieves a product by its PostgreSQL BIGINT primary key (represented as a string).
 */
export async function findProductById(
  id: ProductId,
  client: DatabaseExecutor = pool,
): Promise<Product | null> {
  const validId = validateProductId(id);
  const executor: QueryExecutor = client;

  const { rows } = await executor.query<ProductRow>(
    `SELECT ${PRODUCT_COLUMNS}
     FROM products
     WHERE id = $1::bigint`,
    [validId],
  );
  const row = rows[0];
  return row ? mapProductRow(row) : null;
}

export async function searchProducts(
  { search, brand, page, limit }: ProductSearch,
  client: DatabaseExecutor = pool,
) {
  const offset = (page - 1) * limit;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) ||
      limit < 1 || limit > 100 || !Number.isSafeInteger(offset)) {
    throw new ProductValidationError("Invalid pagination");
  }

  // One snapshot for both the count and page, including pages past the end.
  // strpos treats SQL wildcard characters as literal search text.
  const db: QueryExecutor = client;
  const { rows } = await db.query<ProductRow & { total: string }>(
    `WITH filtered AS NOT MATERIALIZED (
       SELECT ${PRODUCT_COLUMNS} FROM products
       WHERE ($1::text IS NULL OR strpos(lower(name), lower($1)) > 0
              OR strpos(lower(brand), lower($1)) > 0 OR strpos(lower(model), lower($1)) > 0)
         AND ($2::text IS NULL OR normalized_brand = $2)
     ), paged AS (
       SELECT * FROM filtered ORDER BY id LIMIT $3 OFFSET $4
     )
     SELECT paged.*, totals.total
     FROM (SELECT count(*)::text AS total FROM filtered) totals
     LEFT JOIN paged ON true ORDER BY paged.id`,
    [search ?? null, brand === undefined ? null : normalizeText(brand), limit, offset],
  );
  const total = Number(rows[0]?.total);
  if (!Number.isSafeInteger(total)) throw new Error("Invalid product count");
  const products = rows.filter(row => row.id !== null).map(mapProductRow);
  return { products, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

/**
 * Retrieves a product by normalized (brand, model) identity.
 */
export async function findProductByIdentity(
  identity: ProductIdentityInput,
  client: DatabaseExecutor = pool,
): Promise<Product | null> {
  const { normalizedBrand, normalizedModel } = validateIdentityInput(identity);
  return selectByNormalizedIdentity(normalizedBrand, normalizedModel, client);
}

/**
 * Lookup-or-insert under READ COMMITTED. Callers retry serialization failures.
 * Reads first to avoid unnecessary sequence consumption/write locks, then falls
 * back to ON CONFLICT DO NOTHING plus a post-conflict read if racing a concurrent writer.
 */
export async function getOrCreateProduct(
  input: CreateProductInput,
  client: DatabaseExecutor = pool,
): Promise<Product> {
  const { name, brand, model, normalizedBrand, normalizedModel } = validateCreateInput(input);
  const executor: QueryExecutor = client;

  const existing = await selectByNormalizedIdentity(normalizedBrand, normalizedModel, executor);
  if (existing) {
    return existing;
  }

  // A competing row can disappear before the follow-up read.
  const maxInsertAttempts = 3;
  for (let attempt = 0; attempt < maxInsertAttempts; attempt++) {
    const { rows } = await executor.query<ProductRow>(
      `INSERT INTO products (name, brand, model, normalized_brand, normalized_model)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (normalized_brand, normalized_model) DO NOTHING
       RETURNING ${PRODUCT_COLUMNS}`,
      [name, brand, model, normalizedBrand, normalizedModel],
    );
    const inserted = rows[0];
    if (inserted) {
      return mapProductRow(inserted);
    }

    // Another transaction committed the same normalized identity concurrently.
    const concurrent = await selectByNormalizedIdentity(normalizedBrand, normalizedModel, executor);
    if (concurrent) {
      return concurrent;
    }
  }

  throw new Error(
    `Failed to get or create product for normalized identity (${normalizedBrand}, ${normalizedModel})`,
  );
}
