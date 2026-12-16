import assert from "node:assert/strict";
import type { Product, QueryExecutor } from "../repositories/productRepository.js";
import {
  checkIsolation, inRollbackTransaction, pool, runRepositoryTests, schema, withClients,
} from "./repositoryTest.js";

const {
  DuplicateProductError,
  ProductValidationError,
  createProduct,
  findProductById,
  findProductByIdentity,
  getOrCreateProduct,
} = await import("../repositories/productRepository.js");

const runTag = schema.slice(-12);
const trackedIds = new Set<string>();

function trackProduct(product: Product): Product {
  trackedIds.add(product.id);
  return product;
}

async function testRecovery(): Promise<void> {
  await assert.rejects(inRollbackTransaction(async client => {
    await client.query("SELECT 1 / 0");
  }), { code: "22012" });
  await checkIsolation(pool);
  console.log("PASS failed transaction recovery");

  let requests = 0;
  await assert.rejects(withClients(3, async () => assert.fail("Unexpected work"), async () => {
    if (++requests === 2) throw new Error("Acquisition failed");
    return pool.connect();
  }), /Acquisition failed/);
  assert.equal(pool.idleCount, pool.totalCount);

  let finished = false;
  await assert.rejects(withClients(2, async (client, index) => {
    if (index === 0) throw new Error("Worker failed");
    await client.query("SELECT 1");
    finished = true;
  }), /Worker failed/);
  assert.ok(finished);
  assert.equal(pool.idleCount, pool.totalCount);
  console.log("PASS partial acquisition and concurrent worker failure cleanup");
}

async function testRetries(): Promise<void> {
  const input = { name: "Retry", brand: "Retry", model: "One" };
  const empty = { rows: [], rowCount: 0, fields: [], command: "", oid: 0 };
  let calls = 0;
  const recovered = await getOrCreateProduct(input, {
    async query(text, values) {
      // Simulate a lost conflict and missing row, then execute the retry.
      if (++calls <= 3) return empty;
      return pool.query(text, values);
    },
  });
  trackProduct(recovered);
  assert.equal(calls, 4);
  calls = 0;
  await assert.rejects(getOrCreateProduct(input, {
    async query() {
      assert.ok(++calls <= 7, "Retry limit exceeded");
      return empty;
    },
  }), /Failed to get or create/);
  assert.equal(calls, 7);
  const serialization = Object.assign(new Error("Serialization failure"), { code: "40001" });
  calls = 0;
  await assert.rejects(getOrCreateProduct(input, {
    async query() {
      if (++calls === 1) return empty;
      throw serialization;
    },
  }), error => error === serialization);
  assert.equal(calls, 2);
  console.log("PASS conflict recovery, retry bound and serialization propagation");
}

async function countRowsByIdentity(normalizedBrand: string, normalizedModel: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM products
     WHERE normalized_brand = $1 AND normalized_model = $2`,
    [normalizedBrand, normalizedModel],
  );
  return Number(rows[0]?.count ?? "0");
}

async function runTests(): Promise<void> {
  const sonySuffixA = runTag.slice(0, 6);
  const sonySuffixB = runTag.slice(6, 12);
  const sonyModelA = `wh1000xm5/${sonySuffixA}`;
  const sonyModelB = `wh1000xm5/${sonySuffixB}`;
  const acmeBrand = `acme-${runTag}`;
  const specialBrand = `brand'; select 1; -- ${runTag}`;
  const txBrand = `tx-brand-${runTag}`;
  const bigintBrand = `bigint-brand-${runTag}`;

  const control = await createProduct({ name: "Unrelated Sony", brand: "Sony", model: "WH1000XM4/B" });
  try {
    await testRecovery();
    await testRetries();
    // 1. Create a valid product and retrieve by ID.
    const acme = trackProduct(
      await createProduct({
        name: `  Acme Audio\t Headphones ${runTag}  `,
        brand: `  Acme-${runTag}  `,
        model: "  AB-12  ",
      }),
    );
    assert.equal(typeof acme.id, "string");
    assert.match(acme.id, /^[1-9]\d*$/);
    assert.equal(acme.name, `Acme Audio\t Headphones ${runTag}`);
    assert.equal(acme.brand, `Acme-${runTag}`);
    assert.equal(acme.model, "AB-12");
    assert.equal(acme.normalizedBrand, acmeBrand);
    assert.equal(acme.normalizedModel, "ab-12");
    assert.ok(acme.createdAt instanceof Date);
    assert.ok(acme.updatedAt instanceof Date);

    const byId = await findProductById(acme.id);
    assert.deepEqual(byId, acme);
    console.log("PASS create valid product and retrieve by ID");

    // 2. Retrieve product by normalized identity (whitespace, case, Unicode hyphens, Sony folding).
    const sonyCreated = trackProduct(
      await createProduct({
        name: `Sony WH-1000XM5 ${sonySuffixA}`,
        brand: "Sony",
        model: `WH-1000XM5/${sonySuffixA}`,
      }),
    );
    assert.equal(sonyCreated.normalizedBrand, "sony");
    assert.equal(sonyCreated.normalizedModel, sonyModelA);

    const foundAcmeNormalized = await findProductByIdentity({
      brand: `  ACME-${runTag.toUpperCase()} `,
      model: "ab\u201012",
    });
    assert.deepEqual(foundAcmeNormalized, acme);

    const foundSonyNormalized = await findProductByIdentity({
      brand: "  SONY  ",
      model: `wh\u20111000 xm5/${sonySuffixA.toUpperCase()}`,
    });
    assert.deepEqual(foundSonyNormalized, sonyCreated);
    console.log("PASS retrieve product by normalized identity");

    // 3. Handle nonexistent products and BIGINT precision > Number.MAX_SAFE_INTEGER.
    assert.equal(await findProductById("9007199254740993"), null);
    assert.equal(await findProductById("9223372036854775807"), null);
    assert.equal(
      await findProductByIdentity({ brand: `missing-${runTag}`, model: "no-model" }),
      null,
    );

    await inRollbackTransaction(async bigintClient => {
      await bigintClient.query(
        `INSERT INTO products (id, name, brand, model, normalized_brand, normalized_model)
         OVERRIDING SYSTEM VALUE
         VALUES ($1::bigint, $2, $3, $4, $5, $6)`,
        ["9007199254740993", "BigInt Precision Product", bigintBrand, "m-1", bigintBrand, "m-1"],
      );
      const foundBigInt = await findProductById("9007199254740993", bigintClient);
      assert.ok(foundBigInt !== null);
      assert.equal(foundBigInt.id, "9007199254740993");
    });
    console.log("PASS handle nonexistent products and BIGINT precision");

    // 4. Reject invalid product input before hitting database.
    let queries = 0;
    const noQueries: QueryExecutor = {
      async query() {
        queries++;
        throw new Error("Unexpected database access");
      },
    };
    const invalidIds = ["", "   ", "0", "-1", "abc", "12.3", " 1 ", "9223372036854775808"];
    for (const badId of invalidIds) {
      await assert.rejects(() => findProductById(badId, noQueries), ProductValidationError);
    }
    await assert.rejects(() => findProductById(123 as unknown as string, noQueries), ProductValidationError);

    const invalidCreateInputs = [
      { name: "", brand: "Sony", model: "XM5" },
      { name: "   ", brand: "Sony", model: "XM5" },
      { name: "Headphones", brand: "", model: "XM5" },
      { name: "Headphones", brand: "   ", model: "XM5" },
      { name: "Headphones", brand: "Sony", model: "" },
      { name: "Headphones", brand: "Sony", model: " -- - " },
      { name: "Headphones", brand: "Sony", model: "\u2010 \u2011" },
      { name: null as unknown as string, brand: "Sony", model: "XM5" },
    ];
    for (const badInput of invalidCreateInputs) {
      await assert.rejects(() => createProduct(badInput, noQueries), ProductValidationError);
      await assert.rejects(() => getOrCreateProduct(badInput, noQueries), ProductValidationError);
    }

    for (const badIdentity of [
      { brand: "", model: "XM5" },
      { brand: "Sony", model: "" },
      { brand: "Sony", model: " -- - " },
      { brand: "Sony", model: undefined as unknown as string },
    ]) {
      await assert.rejects(() => findProductByIdentity(badIdentity, noQueries), ProductValidationError);
    }
    assert.equal(queries, 0);
    console.log("PASS reject invalid product input");

    // 5. Prevent duplicate normalized products.
    await assert.rejects(
      () =>
        createProduct({
          name: "Duplicate Acme",
          brand: acmeBrand.toUpperCase(),
          model: "AB\u201112",
        }),
      DuplicateProductError,
    );
    await assert.rejects(
      () =>
        createProduct({
          name: "Duplicate Sony",
          brand: "  SONY  ",
          model: `WH1000XM5/${sonySuffixA}`,
        }),
      DuplicateProductError,
    );
    assert.equal(await countRowsByIdentity(acmeBrand, "ab-12"), 1);
    assert.equal(await countRowsByIdentity("sony", sonyModelA), 1);
    console.log("PASS prevent duplicate products");

    // 6. Verify repeated getOrCreateProduct calls.
    const repeat1 = trackProduct(
      await getOrCreateProduct({
        name: "Sony Headphones Repeat",
        brand: "SONY",
        model: `wh 1000 xm5/${sonySuffixA}`,
      }),
    );
    const repeat2 = trackProduct(
      await getOrCreateProduct({
        name: "Sony Headphones Repeat 2",
        brand: "Sony",
        model: `WH\u20101000\u2011XM5/${sonySuffixA}`,
      }),
    );
    assert.equal(repeat1.id, sonyCreated.id);
    assert.equal(repeat2.id, sonyCreated.id);
    assert.equal(repeat2.name, sonyCreated.name);
    assert.equal(await countRowsByIdentity("sony", sonyModelA), 1);
    console.log("PASS repeated getOrCreateProduct calls");

    // 7. Verify concurrent getOrCreateProduct calls using independent database connections.
    const concurrency = 6;
    const concurrentVariants = [
      { name: `Sony Concurrent ${sonySuffixB}`, brand: "Sony", model: `WH-1000XM5/${sonySuffixB}` },
      { name: `Sony Concurrent ${sonySuffixB} v2`, brand: "SONY", model: `wh1000xm5/${sonySuffixB}` },
      { name: `Sony Concurrent ${sonySuffixB} v3`, brand: " sony ", model: `WH 1000 XM5/${sonySuffixB}` },
      { name: `Sony Concurrent ${sonySuffixB} v4`, brand: "Sony", model: `wh\u20101000\u2011xm5/${sonySuffixB}` },
      { name: `Sony Concurrent ${sonySuffixB} v5`, brand: "SONY", model: `WH-1000XM5/${sonySuffixB.toUpperCase()}` },
      { name: `Sony Concurrent ${sonySuffixB} v6`, brand: "Sony", model: `wh1000xm5/${sonySuffixB}` },
    ];
    const concurrentResults = await withClients(concurrency, (client, index) =>
      getOrCreateProduct(concurrentVariants[index]!, client),
    );
    for (const result of concurrentResults) {
      trackProduct(result);
    }
    const uniqueIds = new Set(concurrentResults.map((p) => p.id));
    assert.equal(uniqueIds.size, 1);
    assert.equal(await countRowsByIdentity("sony", sonyModelB), 1);
    console.log("PASS concurrent getOrCreateProduct calls");

    // 8. Verify parameterized handling of special characters.
    const specialName = `O'Reilly "Pro"; DROP TABLE products; -- $1 \\ % _ ${runTag}`;
    const specialBrandRaw = `Brand'; SELECT 1; -- ${runTag}`;
    const specialModelRaw = `M\\100%'"$2--`;
    const special = trackProduct(
      await createProduct({
        name: specialName,
        brand: specialBrandRaw,
        model: specialModelRaw,
      }),
    );
    assert.equal(special.name, specialName);
    assert.equal(special.brand, specialBrandRaw);
    assert.equal(special.model, specialModelRaw);
    const fetchedSpecial = await findProductByIdentity({
      brand: specialBrandRaw,
      model: specialModelRaw,
    });
    assert.deepEqual(fetchedSpecial, special);
    console.log("PASS parameterized special characters");

    // 9. Verify transaction rollback with injected PoolClient.
    let rolledBackId: string | null = null;
    await inRollbackTransaction(async txClient => {
      const createdInTx = await createProduct(
        {
          name: `Tx Product ${runTag}`,
          brand: txBrand,
          model: "TX-100",
        },
        txClient,
      );
      rolledBackId = createdInTx.id;
      await assert.rejects(
        createProduct({ name: "Duplicate", brand: txBrand, model: "TX-100" }, txClient),
        DuplicateProductError,
      );
      const foundInTx = await findProductById(createdInTx.id, txClient);
      assert.deepEqual(foundInTx, createdInTx);

      const getOrCreateInTx = await getOrCreateProduct(
        {
          name: `Tx Product Duplicate ${runTag}`,
          brand: txBrand.toUpperCase(),
          model: "tx-100",
        },
        txClient,
      );
      assert.equal(getOrCreateInTx.id, createdInTx.id);
      console.log("PASS duplicate creation preserves caller transaction");
    });
    assert.ok(rolledBackId !== null);
    assert.equal(await findProductById(rolledBackId), null);
    assert.equal(await findProductByIdentity({ brand: txBrand, model: "TX-100" }), null);
    console.log("PASS transaction rollback");
  } finally {
    await pool.query(`DELETE FROM ${schema}.products WHERE id = ANY($1::bigint[])`, [[...trackedIds]]);
    assert.deepEqual(await findProductById(control.id), control);
    const remaining = await pool.query("SELECT id FROM products");
    assert.deepEqual(remaining.rows, [{ id: control.id }]);
    console.log("PASS cleanup preserves unrelated Sony control");
  }
}

await runRepositoryTests(runTests);
console.log("Product repository integration tests passed.");
