import assert from "node:assert/strict";
import {
  inRollbackTransaction, pool, runRepositoryTests, schema, withClients,
} from "./repositoryTest.js";

const { createProduct } = await import("../repositories/productRepository.js");
const {
  createProductVariant,
  DuplicateProductVariantError,
  findProductVariantById,
  findProductVariantByIdentity,
  findVariantsByProductId,
  getOrCreateProductVariant,
  ProductVariantValidationError,
} = await import("../repositories/productVariantRepository.js");

async function testBigInt(): Promise<void> {
  await inRollbackTransaction(async client => {
    const productId = "9007199254740993";
    const variantId = "9223372036854775807";
    await client.query(
      `INSERT INTO products (id, name, brand, model, normalized_brand, normalized_model)
       OVERRIDING SYSTEM VALUE VALUES ($1, 'Large ID', 'Sony', 'Large', 'sony', 'large')`,
      [productId],
    );
    await client.query(
      `INSERT INTO product_variants (id, product_id, color, normalized_color)
       OVERRIDING SYSTEM VALUE VALUES ($1, $2, 'Black', 'black')`,
      [variantId, productId],
    );
    const variant = await findProductVariantById(variantId, client);
    assert.equal(variant?.id, variantId);
    assert.equal(variant.productId, productId);
    assert.deepEqual(await findVariantsByProductId(productId, client), [variant]);
  });
  console.log("PASS exact BIGINT variant and product IDs");
}

async function testRetries(productId: string): Promise<void> {
  const input = { productId, color: "Red" };
  const empty = { rows: [], fields: [], rowCount: 0, oid: 0, command: "" };
  let calls = 0;
  await assert.rejects(getOrCreateProductVariant(input, {
    async query() {
      assert.ok(++calls <= 7);
      return empty;
    },
  }), /three insert conflicts/);
  assert.equal(calls, 7);

  calls = 0;
  await inRollbackTransaction(async client => {
    const result = await getOrCreateProductVariant(input, {
      async query(text, values) {
        if (++calls <= 3) return empty;
        return client.query(text, values);
      },
    });
    assert.equal(result.normalizedColor, "red");
    assert.equal(calls, 4);
  });
  console.log("PASS bounded retries and recovery after a vanished conflict");
}

async function runTests(): Promise<void> {
  await pool.query(`CREATE TABLE ${schema}.product_variants (
    LIKE public.product_variants INCLUDING ALL EXCLUDING INDEXES,
    PRIMARY KEY (id),
    FOREIGN KEY (product_id) REFERENCES ${schema}.products(id) ON DELETE RESTRICT,
    CONSTRAINT uq_product_variants_identity UNIQUE (product_id, normalized_color)
  )`);
  const resolved = await pool.query(
    "SELECT to_regclass('product_variants') = to_regclass($1) AS isolated",
    [schema + ".product_variants"],
  );
  assert.equal(resolved.rows[0]?.isolated, true);

  const { id: productId } = await createProduct({
    name: "Sony WH-1000XM5", brand: "Sony", model: "WH1000XM5",
  });
  const other = await createProduct({
    name: "Sony WH-1000XM4", brand: "Sony", model: "WH1000XM4",
  });
  const control = await createProductVariant({ productId: other.id, color: "Black" });
  const black = await createProductVariant({ productId, color: " Black ", imageUrl: null });
  const imageUrl = "https://example.invalid/silver.jpg";
  const silver = await createProductVariant({ productId, color: "Silver", imageUrl });
  assert.equal(black.color, "Black");
  assert.equal(black.normalizedColor, "black");
  assert.equal(black.imageUrl, null);
  assert.equal(silver.imageUrl, imageUrl);
  assert.notEqual(black.id, control.id);
  assert.deepEqual(await findProductVariantById(black.id), black);
  assert.deepEqual(await findProductVariantByIdentity({ productId, color: "  SILVER " }), silver);
  assert.deepEqual(await findVariantsByProductId(productId), [black, silver]);
  assert.deepEqual(await findVariantsByProductId(other.id), [control]);
  console.log("PASS Black and Silver, images, ID and identity lookups, product-scoped lists and uniqueness");

  await inRollbackTransaction(async client => {
    const input = { productId, color: " BLACK " };
    await assert.rejects(createProductVariant(input, client), DuplicateProductVariantError);
    assert.deepEqual(await getOrCreateProductVariant(input, client), black);
    const created = await getOrCreateProductVariant({ productId, color: "Gold" }, client);
    assert.deepEqual(await findProductVariantById(created.id, client), created);
  });
  assert.equal(await findProductVariantByIdentity({ productId, color: "Gold" }), null);
  console.log("PASS duplicate-safe transaction and rollback");

  await assert.rejects(
    createProductVariant({ productId: "9223372036854775807", color: "Pink" }),
    { code: "23503", constraint: "product_variants_product_id_fkey" },
  );
  for (const value of ["", "  \t", null, undefined, 123, {}]) {
    const input = { productId, color: value as string };
    await assert.rejects(createProductVariant(input), ProductVariantValidationError);
    await assert.rejects(getOrCreateProductVariant(input), ProductVariantValidationError);
    await assert.rejects(findProductVariantByIdentity(input), ProductVariantValidationError);
  }
  await assert.rejects(
    createProductVariant({ productId, color: "Pink", imageUrl: "file:///invalid" }),
    ProductVariantValidationError,
  );
  await assert.rejects(findProductVariantById("9223372036854775808"), ProductVariantValidationError);
  console.log("PASS missing product, invalid colors, image URL and ID rejection");

  const results = await withClients(6, (client, index) =>
    getOrCreateProductVariant({ productId, color: index % 2 ? "Midnight‑Blue" : " midnight-blue " }, client),
  );
  assert.equal(new Set(results.map(row => row.id)).size, 1);
  assert.equal(results[0]?.normalizedColor, "midnight-blue");
  assert.equal((await findVariantsByProductId(productId)).length, 3);
  console.log("PASS concurrent creation across six clients and Unicode normalization");

  await testBigInt();
  await testRetries(productId);
  await pool.query(`DELETE FROM ${schema}.product_variants WHERE product_id = $1`, [productId]);
  assert.deepEqual(await findVariantsByProductId(productId), []);
  assert.deepEqual(await findProductVariantById(control.id), control);
  console.log("PASS unrelated Sony variant preserved during cleanup");
}

await runRepositoryTests(runTests);
console.log("Product variant repository integration tests passed.");
