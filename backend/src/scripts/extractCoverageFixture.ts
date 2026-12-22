/**
 * Read-only extraction of collection evidence for the P1 coverage benchmark and simulation.
 *
 * Reads catalog_subfeed_checkpoints, catalog_checkpoint_pages and listings for US retailers and writes
 * a compact fixture: offer keys become per-retailer integers, so no URL, key or price leaves the
 * database. Every session is forced read-only (default_transaction_read_only=on), and the script
 * refuses to run otherwise. No network requests.
 *
 * Usage: DATABASE_URL=... node --import tsx src/scripts/extractCoverageFixture.ts <out.json>
 * The output belongs in the private, git-ignored .metrics/ directory.
 */
import { writeFileSync } from "node:fs";
import pg from "pg";
import { completePassPages } from "../services/collectionCoverageService.js";

// Mirrors tcgPersistenceService.isEligibleTcgCollectionFeed (copied so this script never imports
// the application's read-write pool).
const EXCLUDED_COLLECTION_HANDLE_PATTERN =
  /^(all|frontpage|new-arrivals|sale|featured-products|on-special|events|gift-cards?|jewelry)$|\b(shirt|shirts|hoodie|hoodies|apparel|clothing|paint|paints|glue|basing|miniatures|warhammer|board-?games?|role-?playing|rpg|dice|sleeves?|deck-?box|playmats?|binders?|folios?|supplies|accessories|toploader|toys?|plush(?:ies)?|puzzles?|lego|fidget|scents?|candles?|springbok|ravensburger|word-?games?)\b/i;
const isEligible = (handle: string, title: string) =>
  !EXCLUDED_COLLECTION_HANDLE_PATTERN.test(handle) && !EXCLUDED_COLLECTION_HANDLE_PATTERN.test(`${handle} ${title}`);

const out = process.argv[2];
if (!out) throw new Error("usage: extractCoverageFixture.ts <out.json>");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  application_name: "pricelens-p1-coverage-extract",
});
// One dedicated connection, made read-only (and verified) before any other query.
const db = await pool.connect();
await db.query("SET default_transaction_read_only = on; SET statement_timeout = 300000; SET lock_timeout = 1000");

const b64 = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");

try {
  const ro = (await db.query<{ v: string }>(`SELECT current_setting('default_transaction_read_only') AS v`)).rows[0]?.v;
  if (ro !== "on") throw new Error("refusing to run: session is not read-only");
  const started = Date.now();
  const snapshotAt = (await db.query<{ now: Date }>(`SELECT now()`)).rows[0]!.now;

  // Cards sold by two or more active US retailers (comparison value), by variant.
  const comparableVariants = new Set((await db.query<{ v: string }>(
    `SELECT l.variant_id::text AS v FROM listings l JOIN retailers r ON r.id = l.retailer_id
     WHERE l.variant_id IS NOT NULL AND l.is_active AND r.is_active AND r.country_code = 'US' AND l.latest_currency = 'USD'
     GROUP BY l.variant_id HAVING count(DISTINCT l.retailer_id) > 1`,
  )).rows.map(r => r.v));

  const retailers = (await db.query<{ id: string; slug: string }>(
    `SELECT r.id::text AS id, r.slug FROM retailers r
     WHERE r.is_active AND r.country_code = 'US'
       AND EXISTS (SELECT 1 FROM catalog_subfeed_checkpoints s WHERE s.retailer_id = r.id)
     ORDER BY r.slug`,
  )).rows;

  const fixture: Record<string, unknown>[] = [];
  let totalMemberships = 0;
  for (const r of retailers) {
    const subfeeds = (await db.query<{
      id: string; endpoint_url: string; collection_handle: string | null; collection_title: string | null;
      scan_status: string; last_error: string | null; next_cursor: string | null; next_page: number; page_size: number;
      reported_products_count: number | null; anchor_age_h: number | null;
    }>(
      `SELECT id::text AS id, endpoint_url, collection_handle, collection_title, scan_status, last_error, next_cursor,
              next_page, page_size, reported_products_count,
              extract(epoch FROM $2::timestamptz - coalesce(scan_started_at, last_synced_at)) / 3600 AS anchor_age_h
       FROM catalog_subfeed_checkpoints WHERE retailer_id = $1::bigint ORDER BY id`,
      [r.id, snapshotAt],
    )).rows;
    const pages = (await db.query<{ catalog_url: string; page_no: number; is_last_page: boolean; offer_keys: string[] }>(
      `SELECT catalog_url, substr(page_key, 6)::int AS page_no, is_last_page, offer_keys
       FROM catalog_checkpoint_pages WHERE retailer_id = $1::bigint AND page_key ~ '^page:[0-9]+$'`,
      [r.id],
    )).rows;
    const byUrl = new Map<string, Array<{ pageNo: number; isLastPage: boolean; offerKeys: string[] }>>();
    for (const p of pages) {
      const list = byUrl.get(p.catalog_url) ?? [];
      list.push({ pageNo: p.page_no, isLastPage: p.is_last_page, offerKeys: p.offer_keys });
      byUrl.set(p.catalog_url, list);
    }
    const keyIndex = new Map<string, number>();
    const idx = (k: string) => {
      let i = keyIndex.get(k);
      if (i === undefined) { i = keyIndex.size; keyIndex.set(k, i); }
      return i;
    };
    const anyEligible = subfeeds.some(sf => sf.collection_handle !== "__root_head__" &&
      isEligible(sf.collection_handle ?? "", sf.collection_title ?? ""));
    const collections = subfeeds.map(sf => {
      const sfLike = { scanStatus: sf.scan_status as never, lastError: sf.last_error, nextCursor: sf.next_cursor, nextPage: sf.next_page, pageSize: sf.page_size };
      const stored = byUrl.get(sf.endpoint_url) ?? [];
      const pass = completePassPages(sfLike, stored);
      // Per-page key lists (pages 1..N of the complete pass, or the stored pages of a pass in flight).
      const pageLists = (pass
        ? stored.filter(p => p.pageNo <= pass.pages).sort((a, b) => a.pageNo - b.pageNo)
        : [...stored].sort((a, b) => a.pageNo - b.pageNo)
      ).map(p => Int32Array.from(new Set(p.offerKeys).values(), idx));
      for (const l of pageLists) totalMemberships += l.length;
      const root = sf.collection_handle === "__root_head__";
      const eligible = root || isEligible(sf.collection_handle ?? "", sf.collection_title ?? "");
      return {
        id: sf.id,
        handle: sf.collection_handle,
        title: sf.collection_title,
        status: sf.scan_status,
        reported: sf.reported_products_count,
        required: root,
        unavailable: sf.scan_status === "BLOCKED" || (anyEligible && !eligible),
        complete: pass !== null,
        anchorAgeHours: sf.anchor_age_h,
        pages: pageLists.map(b64),
      };
    });
    // Attributes of each key from its listing: bit0 in stock, bit1 comparable, bit2 active listing.
    const attrs = new Uint8Array(keyIndex.size);
    const ageHours = new Uint16Array(keyIndex.size).fill(65535);
    const productOf = new Int32Array(keyIndex.size);
    const productIndex = new Map<string, number>();
    for (const [k, i] of keyIndex) {
      const p = k.slice(0, Math.max(0, k.lastIndexOf(":")) || k.length);
      let pi = productIndex.get(p);
      if (pi === undefined) { pi = productIndex.size; productIndex.set(p, pi); }
      productOf[i] = pi;
    }
    if (keyIndex.size > 0) {
      const { rows } = await db.query<{ offer_key: string; in_stock: boolean; active: boolean; variant_id: string | null; age_h: number | null }>(
        `SELECT l.offer_key, coalesce(l.latest_in_stock, false) AS in_stock, l.is_active AS active, l.variant_id::text AS variant_id,
                extract(epoch FROM $2::timestamptz - l.last_checked_at) / 3600 AS age_h
         FROM listings l
         WHERE l.retailer_id = $1::bigint
           AND l.offer_key IN (SELECT DISTINCT unnest(offer_keys) FROM catalog_checkpoint_pages
                               WHERE retailer_id = $1::bigint AND page_key ~ '^page:[0-9]+$')`,
        [r.id, snapshotAt],
      );
      for (const row of rows) {
        const i = keyIndex.get(row.offer_key);
        if (i === undefined) continue;
        attrs[i] = (row.in_stock ? 1 : 0) | (row.variant_id && comparableVariants.has(row.variant_id) ? 2 : 0) | (row.active ? 4 : 0);
        if (row.age_h !== null) ageHours[i] = Math.max(0, Math.min(65534, Math.round(row.age_h)));
      }
    }
    fixture.push({
      retailerId: r.id, slug: r.slug, keyCount: keyIndex.size,
      attrs: b64(attrs), ageHours: b64(ageHours), productOf: b64(productOf), collections,
    });
    process.stderr.write(`${r.slug}: ${collections.length} collections, ${keyIndex.size} keys\n`);
  }
  writeFileSync(out, JSON.stringify({
    source: "read-only snapshot of catalog_subfeed_checkpoints, catalog_checkpoint_pages and listings (US retailers)",
    snapshotAt, extractedInMs: Date.now() - started, comparableVariants: comparableVariants.size,
    totalMemberships, retailers: fixture,
  }));
  console.log(JSON.stringify({ out, retailers: fixture.length, totalMemberships, ms: Date.now() - started }));
} finally {
  db.release();
  await pool.end();
}
