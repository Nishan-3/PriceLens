/**
 * Hosted mode against a throwaway database with two made-up products. Needs TEST_DATABASE_URL, an empty database.
 *   npm run test:hosted
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { COMPACT_TABLES_SQL } from "../catalog/compactSchema.js";
import { CatalogBusyError, createStatementBudget } from "../catalog/database.js";
import { encodePack } from "../catalog/offerPack.js";
import type { CatalogItem } from "../catalog/repository.js";
import { NORMALIZE_FUNCTION_SQL } from "../catalog/text.js";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is required");
// The app reads its settings while loading, so they are set before anything that imports it.
process.env.DATABASE_URL = url;
process.env.PRICELENS_PUBLIC_CATALOG = "1";
process.env.API_RATE_LIMIT_PER_MINUTE = "0";
const { pickValuable, inTurn, compareGroups, pickSpreads, pickShop, stockAt, catalogSummary, searchCatalog } = await import("../catalog/repository.js");
const passed = (s: string) => console.log(`ok  ${s}`);

{
  let t = 0;
  const spend = createStatementBudget(730_000, () => t); // 1,000 an hour
  let used = 0;
  const drain = () => { for (;;) { try { spend(); used++; } catch (e) { assert.ok(e instanceof CatalogBusyError); return; } } };
  drain();
  assert.equal(used, Math.ceil(730_000 / 60));
  used = 0;
  for (let h = 0; h < 24; h++) { t += 3_600_000; drain(); }
  assert.ok(used >= 23_990 && used <= 24_001, String(used));
  passed("the statement budget never exceeds its hourly share after the reserve");

  const item = (id: string, game: string, cents: number, isCurrent = false) => ({ id, game, price: { cents, isCurrent } }) as CatalogItem;
  const list = [item("a", "X", 900_000), item("b", "Y", 900_000), item("c", "X", 500_000), item("d", "X", 400_000), item("e", "X", 300_000), item("f", "Y", 5_000, true), item("g", "Y", 5_000)];
  assert.deepEqual(pickValuable(list, false).map(i => i.id), ["c", "d", "f", "g"]);
  assert.equal(pickValuable(list, true)[0]!.id, "f");
  assert.deepEqual(inTurn(list, 5).map(i => i.id), ["a", "b", "c", "f", "d"]);
  const single = (id: string, game: string, cents: number, category = "SINGLE") => ({ ...item(id, game, cents), category, kind: "STORE_ITEM", name: id === "set" ? "Boxed Set (GD06)" : `${id} #1` }) as CatalogItem;
  const shop = pickShop([single("top", "X", 90_000), single("top2", "X", 80_000), single("t3", "Y", 70_000), single("t4", "Y", 65_000), single("t5", "Z", 60_000), single("p1", "X", 15_999), single("p2", "Y", 15_999), single("m", "X", 2_000), single("set", "Y", 3_000), single("box", "X", 9_000, "SEALED"), single("b", "Y", 100), single("o", "UNKNOWN", 700)]);
  assert.deepEqual(shop.premium.map(i => i.id), ["top", "top2", "t3", "t4", "t5"]);
  assert.deepEqual([shop.singles, shop.sealed, shop.budget].map(r => r.map(i => i.id)), [["m"], ["box"], ["b"]]);
  passed("high-value picks skip repeated placeholder prices and keep two per game");
}

{
  const offer = (store: string, itemPriceCents: number | null, over = {}) =>
    ({ retailer: { id: store, name: store }, itemPriceCents, currency: "USD", inStock: true, availableQuantity: null, freshness: { observedAt: "2026-12-20T00:00:00.000Z" }, ...over });
  const group = (condition: string | null, offers: ReturnType<typeof offer>[], graded = {}) =>
    ({ compatibility: { isGraded: false, gradingCompany: null, grade: null, condition, ...graded }, offers, excludedOffers: [] });
  const best = compareGroups([
    group("NM", [offer("A", 900), offer("A", 700), offer("B", 800), offer("C", 100, { inStock: false }), offer("D", 100, { inStock: null }), offer("E", 100, { availableQuantity: 0 }), offer("F", 100, { currency: "CAD" }), offer("G", null)]),
    group("LP", [offer("A", 10)]),
    group("UNKNOWN", [offer("A", 1), offer("B", 2), offer("C", 3)]),
    group(null, [offer("A", 1), offer("B", 2)], { isGraded: true, gradingCompany: "PSA" }),
  ], false);
  assert.deepEqual(best, { condition: "NM", prices: [700, 800], cheapestStore: "A", observedAt: "2026-12-20T00:00:00.000Z" });
  assert.equal(compareGroups([group("LP", [offer("A", 10), offer("A", 20)])], false), null);
  assert.equal(compareGroups([group("PSA", [offer("A", 1), offer("B", 2)], { isGraded: true, gradingCompany: "PSA", grade: "10" })], false)?.condition, "PSA 10");
  assert.deepEqual(compareGroups([group(null, [offer("A", 5), offer("B", 4)])], true)?.prices, [4, 5]);
  const gap = (id: string, game: string, prices: number[]) => ({ item: { id, game } as never, condition: "NM", prices, cheapestStore: "A", observedAt: "2026-12-20T00:00:00.000Z" });
  const gaps = pickSpreads([gap("two", "A", [100, 900]), gap("wild", "A", [100, 110, 99900]), gap("cheap", "A", [1, 100, 110]), gap("same", "A", [5, 5, 5]),
    gap("a", "A", [1000, 1500, 2000]), gap("b", "A", [1000, 1500, 3000]), gap("c", "A", [1000, 1500, 2500]), gap("d", "B", [1000, 1100, 1600]), gap("small", "B", [100, 110, 120])]);
  assert.deepEqual(gaps.map(c => c.item.id), ["b", "c", "d"], "three stores, five dollars apart, no price far from the middle one, two per game, largest first");
  passed("a comparison counts each store once, in stock, in US dollars and in one stated condition");
}

const admin = new pg.Client({ connectionString: url });
await admin.connect();
assert.equal((await admin.query("SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'")).rowCount, 0, "TEST_DATABASE_URL must be empty");
await admin.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
await admin.query(NORMALIZE_FUNCTION_SQL.replace("FUNCTION catalog_norm", "FUNCTION public.catalog_norm"));
await admin.query(COMPACT_TABLES_SQL);
const dictionary = Buffer.from("[test dictionary");
const hosts = new Map([[1, "https://store.example/products/"]]);
const now = Math.floor(Date.now() / 1000);
await admin.query("INSERT INTO store VALUES (7, 'Cleared Store', 'holo-reserve', 'US'); INSERT INTO host VALUES (1, 7, 'https://store.example/products/')");
await admin.query("INSERT INTO attr (id, rookie, autograph, memorabilia, graded, condition, currency) VALUES (1, false, false, false, false, 'NM', 'USD')");
await admin.query("INSERT INTO pack_dictionary VALUES ($1)", [dictionary]);
for (const [id, name, cents] of [[1, "test alpha", 500], [2, "test beta", 9900]] as const) {
  const pack = encodePack(name, [{ hostId: 1, slug: `p${id}`, title: name, checkedAt: now, seenAt: now, variantId: id, attrId: 1, priceCents: cents, inStock: true, quantity: 1,
    certNumber: null, url: `https://store.example/products/p${id}`, offerKey: `k${id}` }], hosts, dictionary);
  await admin.query(`INSERT INTO product (id, retailer_id, offers, low_cents, now_cents, low_at, now_at, stores, comparable_stores, now_stores, name_len, set_len, promo, domain, game, category, name,
    currency, cond, search_text, pack) VALUES (-$1::int, 7, 1, $2::int, $2::int, now(), now(), 1, 0, 1, length($3::text), 0, false, 'TCG', 'POKEMON', 'SINGLE', $3::text, 'USD', ARRAY[$2::int::bigint * 1000 + 1], ' ' || $3::text, $4)`, [id, cents, name, pack]);
}
await admin.query("CREATE TABLE suggestion AS SELECT name_norm, name, game, 1 AS items, 1 AS stores FROM item");
await admin.query(`CREATE TABLE summary AS SELECT now() AS built_at, '{"products":2,"cards":0,"storeItems":2,"listings":2,"stores":1,"multiStoreCards":0,"comparableCards":0,"games":[{"domain":"TCG","game":"POKEMON","products":2,"sealed":0}]}'::jsonb AS data`);

const { catalogSearchSchema } = await import("../catalog/schema.js");
const { app } = await import("../app.js");
const { db, shutdownCatalogPool } = await import("../catalog/database.js");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const get = async (path: string) => {
  const res = await fetch(base + path);
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() as any : null };
};
try {
  await admin.query("UPDATE store SET slug = 'not-cleared'");
  assert.equal((await get("/api/catalog/summary")).status, 500);
  assert.equal((await get("/ready")).status, 503);
  await admin.query("UPDATE store SET slug = 'holo-reserve'; UPDATE product SET photo = 'https://x.example/a.jpg' WHERE id = -1");
  assert.equal((await get("/api/catalog/summary")).status, 500);
  await admin.query("UPDATE product SET photo = NULL");
  passed("a database with an uncleared store or a photo is refused");

  const summary = (await get("/api/catalog/summary")).body.data;
  assert.deepEqual(summary.valuable.map((i: CatalogItem) => i.id), ["s2", "s1"]);
  assert.deepEqual(summary.shop.games, [{ domain: "TCG", game: "POKEMON", priced: 2 }]);
  assert.deepEqual(summary.shop.conditions, ["NM"]);
  assert.deepEqual((await get("/api/catalog/search")).body.data.map((i: CatalogItem) => i.id), ["s2", "s1"]);
  assert.equal((await get("/api/catalog/search?condition=NM")).body.data[0].price.cents, 9900);
  assert.equal((await get("/api/catalog/suggestions?q=test")).body.data.suggestions.length, 2);
  const detail = (await get("/api/catalog/items/s1")).body.data;
  assert.equal(detail.groups[0].offers[0].itemPriceCents, 500);
  assert.equal(detail.groups[0].offers[0].productUrl, "https://store.example/products/p1");
  passed("search, filters, suggestions and product pages work, with the most valuable product first");

  // A price that is not from the last 24 hours says what the store showed then, and never counts as in stock.
  const stockOf = async (path: string) => { const { body } = await get(path); return (Array.isArray(body.data) ? body.data : [body.data.item]).map((i: CatalogItem) => [i.id, i.price!.isCurrent, i.price!.stock, i.price!.inStockStores]); };
  assert.deepEqual(await stockOf("/api/catalog/search?limit=59"), [["s2", true, "IN", 1], ["s1", true, "IN", 1]]);
  const packOf = (stock: boolean | null, quantity: number | null, age: number) => encodePack("test alpha", [{ hostId: 1, slug: "p1", title: "test alpha", checkedAt: now - age, seenAt: now - age, variantId: 1, attrId: 1, priceCents: 500, inStock: stock, quantity,
    certNumber: null, url: "https://store.example/products/p1", offerKey: "k1" }], hosts, dictionary);
  const original = (await admin.query("SELECT pack, low_at, now_at FROM product WHERE id = -1")).rows[0];
  let n = 0;
  for (const [stock, quantity, age, expected] of [[true, 1, 90_000, "IN"], [false, null, 90_000, "OUT"], [true, 0, 90_000, "OUT"], [null, null, 90_000, "UNKNOWN"], [false, null, 60, "OUT"]] as const) {
    await admin.query("UPDATE product SET pack = $1, low_at = to_timestamp($2), now_at = NULL, now_cents = NULL, now_stores = 0 WHERE id = -1", [packOf(stock, quantity, age), now - age]);
    const want = [["s1", false, expected, 0]];
    assert.deepEqual(await stockOf(`/api/catalog/search?q=alpha&limit=${++n}`), want);
    assert.deepEqual(await stockOf(`/api/catalog/search?q=alpha&condition=NM&limit=${n}`), want);
    assert.equal((await get(`/api/catalog/search?q=alpha&inStock=true&limit=${n}`)).body.pagination.total, 0);
  }
  await admin.query("UPDATE product SET pack = $1, low_at = $2, now_at = $3, now_cents = 500, now_stores = 1 WHERE id = -1", [original.pack, original.low_at, original.now_at]);
  const seen = (cents: number, at: string, inStock: boolean | null, availableQuantity: number | null = null) => ({ priceCents: cents, currency: "USD", observedAt: at, inStock, availableQuantity });
  const low = { low_cents: "500", currency: "USD" };
  assert.equal(stockAt(low, [seen(500, "2026-12-02", false), seen(900, "2026-12-03", true)]), "OUT", "a dearer offer in stock does not make the lowest one available");
  assert.equal(stockAt(low, [seen(500, "2026-12-02", false), seen(500, "2026-12-01", true)]), "IN", "the store that had it is the one shown");
  assert.equal(stockAt(low, [seen(500, "2026-12-02", false), seen(500, "2026-12-02", true)]), "IN");
  assert.equal(stockAt(low, []), "UNKNOWN");
  passed("a past price says whether it was in stock or sold out, and is never counted as available");

  await admin.query(`INSERT INTO product (id, offers, stores, comparable_stores, now_stores, name_len, set_len, promo, domain, game, category, name, search_text)
    VALUES (1000000001, 0, 0, 0, 0, 4, 0, false, 'TCG', 'POKEMON', 'SINGLE', 'test', ' test')`);
  const mixed = (await get("/api/catalog/search?q=test")).body.data;
  assert.deepEqual(mixed.map((i: CatalogItem) => [i.id, i.price?.cents ?? null]), [["s2", 9900], ["s1", 500], ["1000000001", null]]);
  assert.deepEqual((await get("/api/catalog/items/1000000001")).body.data.groups, []);
  // The dearer product was last seen sold out: it follows the available one, stays ahead of cards without a price, and an order by price ignores it.
  const pack2 = (await admin.query("SELECT pack, low_at, now_at FROM product WHERE id = -2")).rows[0];
  const gone = encodePack("test beta", [{ hostId: 1, slug: "p2", title: "test beta", checkedAt: now - 90_000, seenAt: now - 90_000, variantId: 2, attrId: 1, priceCents: 9900, inStock: false, quantity: null, certNumber: null, url: "https://store.example/products/p2", offerKey: "k2" }], hosts, dictionary);
  await admin.query("UPDATE product SET pack = $1, low_at = to_timestamp($2), now_at = NULL, now_cents = NULL, now_stores = 0 WHERE id = -2", [gone, now - 90_000]);
  const realNow = Date.now;
  Date.now = () => realNow() + 16 * 60_000;
  try {
    const ids = async (q: Record<string, string>) => (await searchCatalog(catalogSearchSchema.parse(q))).items.map(i => i.id);
    await catalogSummary();
    assert.deepEqual(await ids({ limit: "57" }), ["s1", "s2", "1000000001"]);
    assert.deepEqual(await ids({ q: "test" }), ["s1", "s2", "1000000001"]);
    assert.deepEqual(await ids({ condition: "NM" }), ["s1", "s2"]);
    assert.deepEqual(await ids({ sort: "price_desc" }), ["s2", "s1", "1000000001"]);
    await admin.query("UPDATE product SET pack = $1, low_at = $2, now_at = $3, now_cents = 9900, now_stores = 1 WHERE id = -2", [pack2.pack, pack2.low_at, pack2.now_at]);
    Date.now = () => realNow() + 32 * 60_000;
    await catalogSummary();
    // Once some product has two stores, the rest still start with the most valuable.
    await admin.query("UPDATE summary SET data = data || '{\"multiStoreCards\":1}'");
    Date.now = () => realNow() + 48 * 60_000;
    await catalogSummary();
    assert.deepEqual(await ids({ limit: "56" }), ["s2", "s1", "1000000001"]);
    await admin.query("UPDATE summary SET data = data || '{\"multiStoreCards\":0}'");
    Date.now = () => realNow() + 64 * 60_000;
    await catalogSummary();
  } finally {
    Date.now = realNow;
  }
  passed("sold-out products follow available ones unless an order was asked for");

  // Two ways to browse: products with a price, or the complete catalog.
  assert.deepEqual((await get("/api/catalog/search?minStores=1")).body.data.map((i: CatalogItem) => i.id), ["s2", "s1"]);
  assert.equal((await get("/api/catalog/search?q=test&minStores=1")).body.pagination.total, 2);
  await admin.query("UPDATE product SET artwork = 'Borderless, Showcase', promo = true WHERE id = 1000000001; UPDATE product SET search_text = ' test alpha r foil' WHERE id = -1; UPDATE product SET search_text = ' test beta non foil' WHERE id = -2");
  for (const [printing, ids] of [["BORDERLESS", ["1000000001"]], ["SHOWCASE", ["1000000001"]], ["PROMO", ["1000000001"]], ["EXTENDED", []], ["FOIL", ["s1"]]] as const) {
    const r = (await get(`/api/catalog/search?printing=${printing}`)).body;
    assert.deepEqual([r.data.map((i: CatalogItem) => i.id), r.pagination.total], [ids, ids.length], printing);
  }
  assert.equal((await get("/api/catalog/search?printing=SHINY")).status, 400);
  await admin.query("UPDATE product SET search_text = ' test alpha' WHERE id = -1; UPDATE product SET search_text = ' test beta' WHERE id = -2");
  await admin.query("DELETE FROM product WHERE id > 0");
  passed("a card without a store price is findable, says so, and ranks after priced ones");

  // The hosted plan stops at a fixed number of statements a month, so what a visit costs is part of the contract.
  const pool = pg.Pool.prototype as unknown as { query: (...a: unknown[]) => unknown };
  const real = pool.query;
  let statements = 0;
  pool.query = function (this: unknown, ...a: unknown[]) { statements++; return real.apply(this, a); };
  const cost = async (path: string) => { statements = 0; const { status, body } = await get(`/api/catalog/${path}`); assert.equal(status, 200, path); return [statements, body.pagination?.total ?? null]; };
  try {
    assert.deepEqual(await cost("suggestions?q=tes"), [0, null]);
    assert.deepEqual(await cost("search?q=beta"), [1, 1]);
    assert.deepEqual(await cost("search?game=POKEMON"), [1, 2]);
    assert.deepEqual(await cost("search?game=POKEMON&category=SEALED"), [1, 0]);
    assert.deepEqual(await cost("search?inStock=true&minPriceCents=1000"), [1, 1]);
    assert.deepEqual(await cost("search?q=nothing"), [1, 0]);
    assert.deepEqual(await cost("search?q=tset+beta"), [2, 1], "a corrected spelling costs one more search, never a statement to find it");
    assert.deepEqual(await cost("search?q=test&page=9"), [2, 2]);
    assert.deepEqual(await cost("search?q=beta"), [0, 1]);
    assert.deepEqual(await cost("items/s2"), [1, null]);
    const order = async (q: string) => (await get(`/api/catalog/suggestions?q=${q}`)).body.data.suggestions.map((s: { text: string }) => s.text);
    assert.deepEqual(await order("beta"), ["test beta"]);
    assert.deepEqual(await order("est"), []);
    passed("a search or product page costs one statement, autocomplete and repeats cost none, and totals stay right");

    const clock = Date.now;
    const later = async (minutes: number) => {
      Date.now = () => clock() + minutes * 60_000;
      await get("/api/catalog/summary");
      await new Promise(done => setTimeout(done, 100));
    };
    await later(6);
    await admin.query("UPDATE summary SET data = data || '{\"products\":3}'; INSERT INTO suggestion SELECT 'test gamma', 'test gamma', 'POKEMON', 1, 1");
    assert.deepEqual(await order("gam"), []);
    try {
      await later(12);
      assert.equal((await get("/api/catalog/summary")).body.data.products, 3);
      assert.deepEqual(await order("gam"), ["test gamma"]);
    } finally {
      Date.now = clock;
    }
    passed("a republished catalog replaces everything the API remembered within minutes");
  } finally {
    pool.query = real;
  }

  for (const path of ["/api/cards", "/api/products", "/api/cards/stats"]) assert.equal((await get(path)).status, 404);
  assert.equal((await get("/ready")).status, 200);
  await assert.rejects(db().query("DELETE FROM product"), /read-only transaction/);
  passed("only catalog routes exist and the session cannot write");

  // Republish while the API runs, with other dictionaries: offers must decode with the new ones.
  const next = Buffer.from("[another dictionary");
  const pack = encodePack("test beta", [{ hostId: 1, slug: "new", title: "test beta", checkedAt: now, seenAt: now, variantId: 2, attrId: 2, priceCents: 7700, inStock: true, quantity: 1,
    certNumber: null, url: "https://store.example/products/new", offerKey: "k2" }], hosts, next);
  await admin.query("BEGIN");
  await admin.query("INSERT INTO attr (id, rookie, autograph, memorabilia, graded, condition, currency) VALUES (2, false, false, false, false, 'LP', 'USD')");
  await admin.query("UPDATE pack_dictionary SET dictionary = $1", [next]);
  await admin.query("UPDATE product SET pack = $1 WHERE id = -2", [pack]);
  await admin.query("COMMIT");
  const offer = (await get("/api/catalog/items/s2")).body.data.groups[0].offers[0];
  assert.deepEqual([offer.itemPriceCents, offer.condition, offer.productUrl], [7700, "LP", "https://store.example/products/new"]);
  passed("a republished catalog is read with its own dictionaries, without a restart");
} finally {
  server.close();
  server.closeAllConnections();
  await shutdownCatalogPool();
  await admin.end();
}
