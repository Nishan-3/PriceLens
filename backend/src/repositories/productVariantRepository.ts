import { pool } from "../config/database.js";
import { normalizeText } from "../services/productMatcher.js";
import type { DatabaseExecutor, ProductId, QueryExecutor } from "./productRepository.js";

export type ProductVariantId = string;

export interface ProductVariantIdentityInput {
  productId: ProductId;
  color: string;
}

export interface CreateProductVariantInput extends ProductVariantIdentityInput {
  imageUrl?: string | null;
}

export interface ProductVariant extends ProductVariantIdentityInput {
  id: ProductVariantId;
  normalizedColor: string;
  imageUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class ProductVariantValidationError extends Error {
  override name = "ProductVariantValidationError";
}

export class DuplicateProductVariantError extends Error {
  override name = "DuplicateProductVariantError";
}

const columns = `id::text AS id, product_id::text AS "productId", color,
  normalized_color AS "normalizedColor", image_url AS "imageUrl",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

function validateId(id: string): string {
  if (typeof id !== "string" || !/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
    throw new ProductVariantValidationError("Expected a positive PostgreSQL BIGINT string");
  }
  return id;
}

function identity(input: ProductVariantIdentityInput) {
  if (typeof input?.color !== "string" || !input.color.trim()) {
    throw new ProductVariantValidationError("Color must be a non-empty string");
  }
  const color = input.color.trim();
  return { productId: validateId(input.productId), color, normalizedColor: normalizeText(color) };
}

function validateCreate(input: CreateProductVariantInput) {
  const key = identity(input);
  const imageUrl = input.imageUrl ?? null;
  if (imageUrl !== null && (
    typeof imageUrl !== "string" || !/^https?:\/\//i.test(imageUrl) || !URL.canParse(imageUrl)
  )) {
    throw new ProductVariantValidationError("Expected an HTTP or HTTPS image URL");
  }
  return { ...key, imageUrl };
}

async function insert(input: ReturnType<typeof validateCreate>, db: QueryExecutor) {
  const { rows } = await db.query<ProductVariant>(
    `INSERT INTO product_variants (product_id, color, normalized_color, image_url)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT ON CONSTRAINT uq_product_variants_identity DO NOTHING
     RETURNING ${columns}`,
    [input.productId, input.color, input.normalizedColor, input.imageUrl],
  );
  return rows[0] ?? null;
}

export async function createProductVariant(
  input: CreateProductVariantInput,
  client: DatabaseExecutor = pool,
): Promise<ProductVariant> {
  const row = await insert(validateCreate(input), client);
  if (!row) throw new DuplicateProductVariantError("Product already has this color");
  return row;
}

export async function findProductVariantById(
  id: ProductVariantId,
  client: DatabaseExecutor = pool,
): Promise<ProductVariant | null> {
  const db: QueryExecutor = client;
  const { rows } = await db.query<ProductVariant>(
    `SELECT ${columns} FROM product_variants WHERE id = $1`,
    [validateId(id)],
  );
  return rows[0] ?? null;
}

async function lookup(key: ReturnType<typeof identity>, db: QueryExecutor) {
  const { rows } = await db.query<ProductVariant>(
    `SELECT ${columns} FROM product_variants WHERE product_id = $1 AND normalized_color = $2`,
    [key.productId, key.normalizedColor],
  );
  return rows[0] ?? null;
}

export async function findProductVariantByIdentity(
  input: ProductVariantIdentityInput,
  client: DatabaseExecutor = pool,
): Promise<ProductVariant | null> {
  return lookup(identity(input), client);
}

export async function findVariantsByProductId(
  productId: ProductId,
  client: DatabaseExecutor = pool,
): Promise<ProductVariant[]> {
  const db: QueryExecutor = client;
  const { rows } = await db.query<ProductVariant>(
    `SELECT ${columns} FROM product_variants WHERE product_id = $1 ORDER BY product_variants.id`,
    [validateId(productId)],
  );
  return rows;
}

export async function getOrCreateProductVariant(
  input: CreateProductVariantInput,
  client: DatabaseExecutor = pool,
): Promise<ProductVariant> {
  const data = validateCreate(input);
  const existing = await lookup(data, client);
  if (existing) return existing;

  // A conflicting row may be deleted before the next READ COMMITTED snapshot.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await insert(data, client) ?? await lookup(data, client);
    if (row) return row;
  }
  throw new Error("Variant disappeared after three insert conflicts");
}
