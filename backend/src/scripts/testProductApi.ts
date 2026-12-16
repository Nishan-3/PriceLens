import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { pool, runRepositoryTests, schema } from "./repositoryTest.js";

// Import the Express app and repositories only after repositoryTest sets the private search_path.
const { app } = await import("../app.js");
const { createProduct } = await import("../repositories/productRepository.js");

interface JsonResponse<T = unknown> {
  status: number;
  body: T;
}

async function requestJson<T = unknown>(
  baseUrl: string,
  path: string,
  init?: RequestInit,
): Promise<JsonResponse<T>> {
  const response = await fetch(`${baseUrl}${path}`, init);
  const body = (await response.json()) as T;
  return { status: response.status, body };
}

async function runApiTests(): Promise<void> {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo | null;
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Health endpoint
    const health = await requestJson(baseUrl, "/health");
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { success: true, message: "PriceLens API is running" });
    console.log("PASS GET /health");

    // 2. Empty catalog behavior
    const emptyList = await requestJson(baseUrl, "/api/products");
    assert.equal(emptyList.status, 200);
    assert.deepEqual(emptyList.body, {
      success: true,
      data: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
    });

    const missing = await requestJson(baseUrl, "/api/products/1");
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.body, { success: false, message: "Product not found" });
    console.log("PASS empty catalog list and 404 lookup");

    // 3. Seed products and verify public response shape + BIGINT IDs
    const sonyXm5 = await createProduct({
      name: "Sony WH-1000XM5",
      brand: "Sony",
      model: "WH-1000XM5/B",
    });
    const sonyXm4 = await createProduct({
      name: "Sony WH-1000XM4",
      brand: "Sony",
      model: "WH-1000XM4",
    });
    const bose = await createProduct({
      name: "Bose QuietComfort 45",
      brand: "Bose",
      model: "QC45",
    });
    const wildcard = await createProduct({
      name: "100% Real_Deal Audio",
      brand: "Acme Audio",
      model: "A_100%",
    });

    const byId = await requestJson(baseUrl, `/api/products/${sonyXm5.id}`);
    assert.equal(byId.status, 200);
    assert.deepEqual(byId.body, {
      success: true,
      data: {
        id: sonyXm5.id,
        name: "Sony WH-1000XM5",
        brand: "Sony",
        model: "WH-1000XM5/B",
      },
    });

    // Verify 64-bit BIGINT precision above Number.MAX_SAFE_INTEGER
    const largeId = "9007199254740993";
    await pool.query(
      `INSERT INTO ${schema}.products (id, name, brand, model, normalized_brand, normalized_model)
       OVERRIDING SYSTEM VALUE
       VALUES ($1::bigint, 'BigInt Headphones', 'BigBrand', 'BB-1', 'bigbrand', 'bb-1')`,
      [largeId],
    );
    const largeById = await requestJson(baseUrl, `/api/products/${largeId}`);
    assert.equal(largeById.status, 200);
    assert.deepEqual(largeById.body, {
      success: true,
      data: {
        id: largeId,
        name: "BigInt Headphones",
        brand: "BigBrand",
        model: "BB-1",
      },
    });
    const maxMissing = await requestJson(baseUrl, "/api/products/9223372036854775807");
    assert.equal(maxMissing.status, 404);
    await pool.query(`DELETE FROM ${schema}.products WHERE id = $1::bigint`, [largeId]);
    console.log("PASS GET /api/products/:id public fields and BIGINT precision");

    // 4. Search, normalized brand filtering, and literal wildcard handling
    const searchName = await requestJson(baseUrl, "/api/products?search=quietcomfort");
    assert.equal(searchName.status, 200);
    assert.deepEqual(searchName.body, {
      success: true,
      data: [{ id: bose.id, name: bose.name, brand: bose.brand, model: bose.model }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });

    const searchModel = await requestJson(baseUrl, "/api/products?search=wh-1000xm4");
    assert.equal(searchModel.status, 200);
    assert.deepEqual(searchModel.body, {
      success: true,
      data: [{ id: sonyXm4.id, name: sonyXm4.name, brand: sonyXm4.brand, model: sonyXm4.model }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });

    const literalWildcard = await requestJson(
      baseUrl,
      `/api/products?search=${encodeURIComponent("100% Real_Deal")}`,
    );
    assert.equal(literalWildcard.status, 200);
    assert.deepEqual(literalWildcard.body, {
      success: true,
      data: [{ id: wildcard.id, name: wildcard.name, brand: wildcard.brand, model: wildcard.model }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });

    const byBrand = await requestJson(
      baseUrl,
      `/api/products?brand=${encodeURIComponent("  SONY  ")}`,
    );
    assert.equal(byBrand.status, 200);
    assert.deepEqual(byBrand.body, {
      success: true,
      data: [
        { id: sonyXm5.id, name: sonyXm5.name, brand: sonyXm5.brand, model: sonyXm5.model },
        { id: sonyXm4.id, name: sonyXm4.name, brand: sonyXm4.brand, model: sonyXm4.model },
      ],
      pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
    });

    const combined = await requestJson(baseUrl, "/api/products?brand=sony&search=xm5");
    assert.equal(combined.status, 200);
    assert.deepEqual(combined.body, {
      success: true,
      data: [{ id: sonyXm5.id, name: sonyXm5.name, brand: sonyXm5.brand, model: sonyXm5.model }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    console.log("PASS search, literal wildcards, normalized brand filter, and combined query");

    // 5. Pagination and past-the-end page behavior
    const page1 = await requestJson(baseUrl, "/api/products?page=1&limit=2");
    assert.equal(page1.status, 200);
    assert.deepEqual(page1.body, {
      success: true,
      data: [
        { id: sonyXm5.id, name: sonyXm5.name, brand: sonyXm5.brand, model: sonyXm5.model },
        { id: sonyXm4.id, name: sonyXm4.name, brand: sonyXm4.brand, model: sonyXm4.model },
      ],
      pagination: { page: 1, limit: 2, total: 4, totalPages: 2 },
    });

    const page2 = await requestJson(baseUrl, "/api/products?page=2&limit=2");
    assert.equal(page2.status, 200);
    assert.deepEqual(page2.body, {
      success: true,
      data: [
        { id: bose.id, name: bose.name, brand: bose.brand, model: bose.model },
        { id: wildcard.id, name: wildcard.name, brand: wildcard.brand, model: wildcard.model },
      ],
      pagination: { page: 2, limit: 2, total: 4, totalPages: 2 },
    });

    const pagePastEnd = await requestJson(baseUrl, "/api/products?page=10&limit=2");
    assert.equal(pagePastEnd.status, 200);
    assert.deepEqual(pagePastEnd.body, {
      success: true,
      data: [],
      pagination: { page: 10, limit: 2, total: 4, totalPages: 2 },
    });
    console.log("PASS pagination and past-the-end snapshot");

    // 6. Validation errors (400)
    for (const badId of ["0", "-1", "abc", "01", "9223372036854775808"]) {
      const res = await requestJson(baseUrl, `/api/products/${badId}`);
      assert.equal(res.status, 400, `Expected 400 for id=${badId}`);
      assert.deepEqual(res.body, { success: false, message: "Invalid product ID" });
    }

    for (const badQuery of [
      "?extra=1",
      "?search=%20%20",
      "?brand=",
      "?search=a%00b",
      "?brand=sony&brand=bose",
      "?page=0",
      "?limit=0",
      "?limit=101",
      "?page=abc",
      "?page=9007199254740991&limit=2",
    ]) {
      const res = await requestJson(baseUrl, `/api/products${badQuery}`);
      assert.equal(res.status, 400, `Expected 400 for query=${badQuery}`);
      assert.deepEqual(res.body, { success: false, message: "Invalid product query" });
    }

    const badJson = await requestJson(baseUrl, "/api/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{invalid json",
    });
    assert.equal(badJson.status, 400);
    assert.deepEqual(badJson.body, { success: false, message: "Invalid JSON" });

    const badUri = await requestJson(baseUrl, "/api/products/%E0%A4%A");
    assert.equal(badUri.status, 400);
    assert.deepEqual(badUri.body, { success: false, message: "Invalid request URI" });
    console.log("PASS 400 validation, malformed JSON, and invalid URI handling");

    // 7. Unhandled server error path (500)
    await pool.query(`ALTER TABLE ${schema}.products RENAME TO products_hidden`);
    try {
      const serverError = await requestJson(baseUrl, "/api/products");
      assert.equal(serverError.status, 500);
      assert.deepEqual(serverError.body, { success: false, message: "Internal server error" });
    } finally {
      await pool.query(`ALTER TABLE ${schema}.products_hidden RENAME TO products`);
    }
    console.log("PASS 500 error handling without leaking internal details");
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => (error ? reject(error) : resolve()));
    });
  }
}

await runRepositoryTests(runApiTests);
console.log("Product API integration tests passed.");
