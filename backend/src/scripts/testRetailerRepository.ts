import assert from "node:assert/strict";
import {
  inRollbackTransaction, pool, runRepositoryTests, schema, withClients,
} from "./repositoryTest.js";

const {
  createRetailer,
  DuplicateRetailerError,
  findActiveRetailers,
  findRetailerById,
  findRetailerBySlug,
  getOrCreateRetailer,
  RetailerValidationError,
  setRetailerActiveStatus,
} = await import("../repositories/retailerRepository.js");

async function testValidation(): Promise<void> {
  const input = { name: "Cedar Loop", slug: "cedar-loop" };
  for (const slug of ["", "  ", "-cedar", "cedar-", "cedar--loop", "cedar_loop", "cedar loop", "a/b"]) {
    await assert.rejects(createRetailer({ ...input, slug }), RetailerValidationError);
    await assert.rejects(findRetailerBySlug(slug), RetailerValidationError);
  }
  await assert.rejects(createRetailer({ ...input, name: " \t " }), RetailerValidationError);
  for (const baseUrl of ["", "ftp://example.invalid", "https://", "http:///bad", "https://bad host"]) {
    await assert.rejects(getOrCreateRetailer({ ...input, baseUrl }), RetailerValidationError);
  }
  await assert.rejects(findRetailerById("9223372036854775808"), RetailerValidationError);
  await assert.rejects(setRetailerActiveStatus("1", "false" as unknown as boolean), RetailerValidationError);
  assert.equal(await findRetailerBySlug(input.slug), null);
  console.log("PASS invalid slug, empty name, invalid URL, status and ID rejection");
}

async function testTransactions(): Promise<void> {
  const input = { name: "Baytone Audio", slug: "baytone-audio", baseUrl: "http://baytone.example.invalid" };
  await inRollbackTransaction(async client => {
    const created = await createRetailer(input, client);
    await assert.rejects(createRetailer({ ...input, slug: " BAYTONE-AUDIO " }, client), DuplicateRetailerError);
    await assert.rejects(
      createRetailer({ name: "Baytone Mirror", slug: "baytone-mirror", baseUrl: "https://www.baytone.example.invalid/catalog" }, client),
      DuplicateRetailerError,
    );
    assert.deepEqual(
      await getOrCreateRetailer({ name: "Baytone Alias", slug: "baytone-alias", baseUrl: "https://www.baytone.example.invalid" }, client),
      created,
    );
    assert.deepEqual(await findRetailerById(created.id, client), created);
    const inactive = await setRetailerActiveStatus(created.id, false, client);
    assert.equal(inactive?.isActive, false);
    assert.deepEqual(await getOrCreateRetailer(input, client), inactive);
    const { rows } = await client.query(
      "SELECT updated_at > created_at AS advanced FROM retailers WHERE id = $1",
      [created.id],
    );
    assert.equal(rows[0]?.advanced, true);
  });
  assert.equal(await findRetailerBySlug(input.slug), null);
  console.log("PASS duplicate-safe transaction, updated_at advancement and rollback");
}

async function testBigInt(): Promise<void> {
  const id = "9223372036854775807";
  await inRollbackTransaction(async client => {
    await client.query(
      `INSERT INTO retailers (id, name, slug) OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3)`,
      [id, "Big ID", "big-id"],
    );
    assert.equal((await findRetailerById(id, client))?.id, id);
    assert.equal((await setRetailerActiveStatus(id, false, client))?.id, id);
  });
  assert.equal(await findRetailerById(id), null);
  console.log("PASS exact BIGINT ID lookup and update");
}

async function runTests(): Promise<void> {
  await pool.query(`CREATE TABLE ${schema}.retailers (
    LIKE public.retailers INCLUDING ALL EXCLUDING INDEXES,
    PRIMARY KEY (id),
    CONSTRAINT uq_retailers_slug UNIQUE (slug)
  )`);
  const resolved = await pool.query(
    "SELECT to_regclass('retailers') = to_regclass($1) AS isolated",
    [schema + ".retailers"],
  );
  assert.equal(resolved.rows[0]?.isolated, true);

  const control = await createRetailer({ name: "Unrelated", slug: "unrelated", baseUrl: null });
  assert.equal(control.baseUrl, null);
  const input = { name: "  Aspen Dial  ", slug: " ASPEN-Dial ", baseUrl: "https://example.invalid/aspen/" };
  const retailer = await createRetailer(input);
  assert.equal(retailer.name, "Aspen Dial");
  assert.equal(retailer.slug, "aspen-dial");
  assert.equal(retailer.baseUrl, input.baseUrl);
  assert.equal(retailer.isActive, true);
  assert.deepEqual(await findRetailerById(retailer.id), retailer);
  assert.deepEqual(await findRetailerBySlug(" ASPEN-DIAL "), retailer);
  await assert.rejects(createRetailer({ ...input, slug: "aspen-dial" }), DuplicateRetailerError);
  console.log("PASS creation, nullable URL, ID and normalized slug lookup, duplicate rejection");

  await testValidation();
  await testTransactions();
  await testBigInt();

  const inactive = await setRetailerActiveStatus(retailer.id, false);
  assert.equal(inactive?.isActive, false);
  assert.deepEqual(await findActiveRetailers(), [control]);
  assert.deepEqual(await getOrCreateRetailer({ ...input, isActive: true }), inactive);
  assert.deepEqual(await findRetailerBySlug(input.slug), inactive);
  const active = await setRetailerActiveStatus(retailer.id, true);
  assert.equal(active?.isActive, true);
  assert.deepEqual(await findActiveRetailers(), [active, control]);
  console.log("PASS explicit activation, deactivation, filtering and no implicit reactivation");

  const results = await withClients(6, (client, index) =>
    getOrCreateRetailer({
      name: "Driftwave Sound",
      slug: index % 2 ? " DRIFTWAVE-SOUND " : "driftwave-sound",
      isActive: false,
    }, client),
  );
  assert.equal(new Set(results.map(row => row.id)).size, 1);
  const [winner] = results;
  assert.ok(winner);
  assert.equal(winner.isActive, false);
  assert.equal(winner.baseUrl, null);
  assert.deepEqual(await findRetailerBySlug("driftwave-sound"), winner);
  const count = await pool.query("SELECT count(*)::int AS total FROM retailers WHERE slug = $1", [winner.slug]);
  assert.equal(count.rows[0]?.total, 1);
  console.log("PASS six concurrent clients created one inactive retailer");

  await pool.query(`DELETE FROM ${schema}.retailers WHERE id = ANY($1::bigint[])`, [[retailer.id, winner.id]]);
  assert.deepEqual(await findRetailerById(control.id), control);
  assert.deepEqual(await findActiveRetailers(), [control]);
  console.log("PASS unrelated retailer preserved");
}

await runRepositoryTests(runTests);
console.log("Retailer repository integration tests passed.");
