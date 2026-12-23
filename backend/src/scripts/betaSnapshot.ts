/**
 * Publishes a reduced, read-only copy of the catalog to the hosted beta database.
 *
 *   npm run beta -- init      create the schema in an EMPTY database, plus the read-only API role
 *   npm run beta -- role      set a new API password (writes .env.beta.api)
 *   npm run beta:plan         dry run: what config/beta-catalog-policy.json would publish. Reads the source only
 *                             (-- --mode BROAD_CATALOG and --min-price 50 try other settings without editing the file)
 *   npm run beta -- publish   bring the beta in line with the policy; only changed rows are sent
 *   npm run beta:sync         the daily command: publish with safety checks, then status. Safe to repeat
 *   npm run beta -- status    counts, size and age; exits 1 when no price is under 24 hours old
 *
 * Data flows one way. This machine opens both connections; nothing connects back to it. The source
 * session is a read-only transaction, and a target is only written if `init` marked it as a beta database.
 *
 * A sync copies when each price was checked; it never sets it. `published_at` records the copy itself. Before
 * committing, prices, stock and every check time in the target are compared with the source.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";
import {
  loadPolicy, parsePolicy, selectCatalog, summarize, type CandidateOffer, type CatalogPolicy, type Selection,
} from "../services/betaCatalogPolicy.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const API_ROLE = "pricelens_api";
const MARKER = "beta_snapshot_meta";
const MAX_ROWS = 200_000;
const LOCK_KEY = 20261222;

interface EligibleRetailer { slug: string; baseUrl: string }

/** Child tables last. Rollups are kept by the listings trigger, so they are never copied. */
const TABLES = [
  "retailers", "retailer_price_placeholders", "retailer_shipping_policies", "products", "product_variants",
  "tcg_items", "tcg_item_variants", "scrape_jobs", "listings", "price_history",
] as const;
type TableName = (typeof TABLES)[number];
const HISTORY_TABLES: readonly TableName[] = ["scrape_jobs", "price_history"];
/** What the API role may read. Operating tables are not on the list. */
const API_TABLES = [...TABLES.filter(t => t !== "scrape_jobs"), "tcg_item_market_rollups", MARKER];
const KEYS: Record<TableName, readonly string[]> = {
  retailers: ["id"], retailer_price_placeholders: ["retailer_id", "currency", "price_cents"], retailer_shipping_policies: ["id"],
  products: ["id"], product_variants: ["id"], tcg_items: ["product_id"], tcg_item_variants: ["variant_id"],
  scrape_jobs: ["id"], listings: ["id"], price_history: ["id"],
};

/** $1: eligible retailer IDs. Every listing the policy may choose from, with the metadata it judges. */
const CANDIDATES = `SELECT l.id::text AS id, tv.product_id::text AS "productId", l.variant_id::text AS "variantId", r.slug AS retailer,
    l.title, l.url, r.base_url AS "baseUrl", l.latest_price_cents::float8 AS "priceCents", l.latest_currency AS currency,
    l.latest_in_stock AND COALESCE(l.available_quantity, 1) > 0 AS "inStock",
    EXISTS (SELECT 1 FROM retailer_price_placeholders p WHERE p.retailer_id = l.retailer_id
      AND p.currency = l.latest_currency AND p.price_cents = l.latest_price_cents) AS placeholder,
    l.card_condition AS condition, l.is_graded AS "isGraded", l.grading_company AS "gradingCompany", l.grade,
    l.game AS "listingGame", l.product_category AS "listingCategory", l.collector_number AS "listingNumber",
    t.game, t.product_category AS category, t.name, t.collector_number AS "collectorNumber", t.set_name AS "setName",
    t.collectible_domain AS domain, t.rarity, t.edition, t.artwork_variant AS "artworkVariant", t.is_promo AS "isPromo",
    t.release_year AS "releaseYear", t.serial_numbered AS "serialNumbered", t.is_autograph AS "isAutograph", t.is_memorabilia AS "isMemorabilia"
  FROM listings l JOIN retailers r ON r.id = l.retailer_id
  JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id JOIN tcg_items t ON t.product_id = tv.product_id
  WHERE l.retailer_id = ANY($1::bigint[]) AND l.is_active AND l.match_status = 'MATCH' AND l.listing_domain = 'TCG'
  ORDER BY l.id`;

/** $1: selected listing IDs, $2: eligible retailer IDs, $3: may store photos be shown. */
const OFFERS = `SELECT l.* FROM listings l WHERE l.id = ANY($1::bigint[]) AND l.retailer_id = ANY($2::bigint[])`;
const VARIANTS = `SELECT o.variant_id FROM (${OFFERS}) o`;
const PRODUCTS = `SELECT tv.product_id FROM tcg_item_variants tv WHERE tv.variant_id IN (${VARIANTS})`;
/** Internal operating details are blanked before leaving this machine. */
const SELECTS: Record<TableName, string> = {
  retailers: `SELECT to_jsonb(r) || jsonb_build_object(
      'catalog_url', NULL, 'feed_url', NULL, 'exact_product_url', NULL, 'discovery_endpoint', NULL,
      'discovery_reason', NULL, 'last_refresh_error', NULL, 'consecutive_failures', 0, 'refresh_paused_until', NULL,
      'rate_limited_until', NULL, 'rate_limit_strikes', 0, 'last_rate_limited_at', NULL,
      'response_size_unsupported_at', NULL, 'country_verification_source', NULL) AS j
    FROM retailers r WHERE r.id = ANY($2::bigint[])`,
  retailer_price_placeholders: `SELECT to_jsonb(p) || jsonb_build_object('evidence', p.reason) AS j
    FROM retailer_price_placeholders p WHERE p.retailer_id = ANY($2::bigint[])`,
  retailer_shipping_policies: `SELECT to_jsonb(s) AS j FROM retailer_shipping_policies s WHERE s.retailer_id = ANY($2::bigint[])`,
  products: `SELECT to_jsonb(p) AS j FROM products p WHERE p.id IN (${PRODUCTS})`,
  // A canonical image may come from a store that is not eligible: keep it only if an eligible offer uses it too.
  product_variants: `SELECT to_jsonb(v) || jsonb_build_object('image_url',
      CASE WHEN $3::boolean AND EXISTS (SELECT 1 FROM (${OFFERS}) o WHERE o.variant_id = v.id AND o.image_url = v.image_url) THEN v.image_url END) AS j
    FROM product_variants v WHERE v.id IN (${VARIANTS})`,
  tcg_items: `SELECT to_jsonb(t) AS j FROM tcg_items t WHERE t.product_id IN (${PRODUCTS})`,
  tcg_item_variants: `SELECT to_jsonb(t) AS j FROM tcg_item_variants t WHERE t.variant_id IN (${VARIANTS})`,
  scrape_jobs: `SELECT to_jsonb(s) || '{"error_message": null, "worker_id": null}'::jsonb AS j FROM scrape_jobs s
    WHERE s.id IN (SELECT ph.scrape_job_id FROM price_history ph WHERE ph.listing_id IN (SELECT o.id FROM (${OFFERS}) o))
      AND s.status <> 'RUNNING'`,
  listings: `SELECT to_jsonb(o) || jsonb_build_object('last_scan_id', NULL, 'catalog_scope', NULL, 'reference_listing_id', NULL,
      'image_url', CASE WHEN $3::boolean THEN o.image_url END) AS j FROM (${OFFERS}) o`,
  // An unfinished job's rows wait for the next publish; its worker details are never copied.
  price_history: `SELECT to_jsonb(ph) AS j FROM price_history ph JOIN scrape_jobs s ON s.id = ph.scrape_job_id
    WHERE ph.listing_id IN (SELECT o.id FROM (${OFFERS}) o) AND s.status <> 'RUNNING'`,
};
/** PostgreSQL rejects parameters a statement does not use, so every SELECT names all three. */
const withParams = (sql: string) => `SELECT j FROM (${sql}) q WHERE $1::bigint[] IS NOT NULL AND $2::bigint[] IS NOT NULL AND $3::boolean IS NOT NULL`;

/** Everything a shopper reads as a claim about a price: if one value differs, the sync is rolled back. */
const LISTING_PRINT = `SELECT md5(COALESCE(string_agg(concat_ws('|', o.id, o.latest_price_cents, o.latest_currency,
  o.latest_in_stock, extract(epoch FROM o.last_checked_at), extract(epoch FROM o.last_seen_at)), ',' ORDER BY o.id), '')) AS print FROM`;
const HISTORY_PRINT = `SELECT md5(COALESCE(string_agg(concat_ws('|', j->>'id', j->>'price_cents', j->>'in_stock',
  extract(epoch FROM (j->>'observed_at')::timestamptz)), ',' ORDER BY (j->>'id')::bigint), '')) AS print FROM`;

async function print(db: pg.Client, sql: string, params: unknown[] = []): Promise<string> {
  return (await db.query<{ print: string }>(sql, params)).rows[0]!.print;
}

export const POLICY_FILE = `${ROOT}config/beta-catalog-policy.json`;

/** Stores on the reviewed list, minus the ones the policy excludes. */
export function eligibleRetailers(policy: CatalogPolicy = loadPolicy(POLICY_FILE)): EligibleRetailer[] {
  const file = `${ROOT}config/${policy.retailers.reviewedList}`;
  const list = (JSON.parse(readFileSync(file, "utf8")) as { retailers: EligibleRetailer[] }).retailers
    .filter(r => !policy.retailers.exclude.includes(r.slug));
  if (!list.length) throw new Error("The policy leaves no eligible retailers");
  return list;
}

function isLocal(url: URL): boolean {
  return ["", "localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/** Never put the URL itself in an error: it holds the password. */
function requiredUrl(name: string): URL {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set (put it in backend/.env.beta)`);
  try {
    return new URL(value);
  } catch {
    throw new Error(`${name} is not a valid connection URL`);
  }
}

export function targetUrl(): URL {
  const url = requiredUrl("BETA_ADMIN_DATABASE_URL");
  if (isLocal(url)) {
    if (process.env.BETA_ALLOW_LOCAL_TARGET !== "1") throw new Error("The beta target is a local database; refusing");
  } else if (url.searchParams.get("sslmode") !== "verify-full") {
    throw new Error("The beta target must use sslmode=verify-full");
  }
  if (url.hostname.includes("-pooler")) throw new Error("Use Neon's direct host, not the -pooler host");
  return url;
}

async function connect(url: URL, readOnly = false): Promise<pg.Client> {
  const client = new pg.Client({
    connectionString: url.href,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 60_000,
    ...(readOnly ? { options: "-c default_transaction_read_only=on" } : {}),
  });
  await client.connect();
  return client;
}

async function assertBetaTarget(target: pg.Client): Promise<void> {
  const { rows } = await target.query<{ ok: boolean }>(`SELECT to_regclass('public.${MARKER}') IS NOT NULL AS ok`);
  if (!rows[0]?.ok) throw new Error("The target was not created by `beta init`; refusing to write to it");
}

/** Splits a file that cannot run as one implicit transaction (CREATE INDEX CONCURRENTLY). */
function statements(sql: string): string[] {
  if (!/\bCONCURRENTLY\b/.test(sql.replace(/--.*$/gm, ""))) return [sql];
  return sql.replace(/--.*$/gm, "").split(";").map(s => s.trim()).filter(Boolean);
}

export async function init(target: pg.Client): Promise<void> {
  const { rows } = await target.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m')`);
  if (rows[0]!.n > 0) throw new Error(`The target already has ${rows[0]!.n} tables or views in "public"; init needs an empty database`);
  const files = readdirSync(`${ROOT}migrations`).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort();
  for (const file of files) {
    for (const sql of statements(readFileSync(`${ROOT}migrations/${file}`, "utf8"))) await target.query(sql);
  }
  await target.query(`CREATE TABLE ${MARKER} (
    only_row boolean PRIMARY KEY DEFAULT TRUE CHECK (only_row), published_at timestamptz, offers integer)`);
  await target.query(`INSERT INTO ${MARKER} DEFAULT VALUES`);
  console.log(`Applied ${files.length} migrations`);
}

/** The hosted API logs in with a role that can only read. The password goes to a private file, not the terminal. */
export async function setApiRole(target: pg.Client, adminUrl: URL, outFile = `${ROOT}.env.beta.api`): Promise<void> {
  await assertBetaTarget(target);
  const password = randomBytes(24).toString("base64url");
  const { rows } = await target.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [API_ROLE]);
  await target.query(`${rows.length ? "ALTER" : "CREATE"} ROLE ${API_ROLE} LOGIN PASSWORD '${password}' CONNECTION LIMIT 15`);
  await target.query(`ALTER ROLE ${API_ROLE} SET default_transaction_read_only = on`);
  await target.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
  await target.query(`GRANT USAGE ON SCHEMA public TO ${API_ROLE}`);
  await target.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${API_ROLE}`);
  await target.query(`GRANT SELECT ON ${API_TABLES.join(", ")} TO ${API_ROLE}`);
  const url = new URL(adminUrl.href);
  url.username = API_ROLE;
  url.password = password;
  writeFileSync(outFile, `DATABASE_URL=${url.href}\n`, { mode: 0o600 });
  chmodSync(outFile, 0o600);
  console.log(`API role ready. Its connection string is in ${outFile}`);
}

interface Row { id: string; body: string; digest: string }
interface SourceSnapshot {
  selection: Selection; tables: Map<TableName, Row[]>; prints: { listings: string; history: string };
  newestCheck: string | null; retailerIds: string[]; withdrawn: boolean;
}

/** Row fingerprints compare equal only if both sessions print timestamps the same way. */
const UTC = "SET LOCAL TIME ZONE 'UTC'";
const KEY_OF = (table: TableName) => `concat_ws('|', ${KEYS[table].map(k => `j->>'${k}'`).join(", ")})`;

/** Reads everything in one read-only transaction, so prices, stock and check times belong together. */
async function readSource(
  source: pg.Client, eligible: EligibleRetailer[], policy: CatalogPolicy, withRows: boolean,
): Promise<SourceSnapshot> {
  await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await source.query(UTC);
    const { rows } = await source.query<{ id: string; slug: string; base_url: string | null; ok: boolean }>(
      `SELECT id::text, slug, base_url,
              is_active AND country_code = 'US' AND retailer_lifecycle_status <> 'REQUIRES_AUTHORIZED_ACCESS' AS ok
       FROM retailers WHERE slug = ANY($1::text[])`, [eligible.map(e => e.slug)]);
    const ids: string[] = [];
    for (const e of eligible) {
      const row = rows.find(r => r.slug === e.slug);
      // Suspending or rolling back a store locally removes it from the beta on the next publish.
      if (!row || !row.ok) console.warn(`Left out ${e.slug}: ${row ? "inactive or access suspended" : "not registered"}`);
      else if (row.base_url !== e.baseUrl) throw new Error(`${e.slug}: base URL differs from the reviewed one`);
      else ids.push(row.id);
    }
    const { rows: candidates } = await source.query<CandidateOffer>(`${CANDIDATES} LIMIT ${MAX_ROWS + 1}`, [ids]);
    if (candidates.length > MAX_ROWS) throw new Error(`More than ${MAX_ROWS} candidate offers; too many for one sync`);
    // Over every candidate, not only the selected ones: a stricter policy must not look like an older source.
    const { rows: age } = await source.query<{ newest: string | null; future: boolean | null }>(
      `SELECT max(last_checked_at)::text AS newest, bool_or(last_checked_at > now() + interval '1 minute') AS future
       FROM listings WHERE id = ANY($1::bigint[])`, [candidates.map(c => c.id)]);
    if (age[0]!.future) throw new Error("The source has a check time in the future; nothing was changed");

    const selection = selectCatalog(candidates, policy);
    const params = [selection.cards.flatMap(c => c.offers.map(o => o.id)), ids, policy.images === "ELIGIBLE_RETAILERS"];
    const tables = new Map<TableName, Row[]>();
    let prints = { listings: "", history: "" };
    if (withRows) {
      for (const table of TABLES) {
        if (policy.history === "NONE" && HISTORY_TABLES.includes(table)) { tables.set(table, []); continue; }
        const { rows: out } = await source.query<Row>(
          `SELECT ${KEY_OF(table)} AS id, j::text AS body, md5(j::text) AS digest FROM (${withParams(SELECTS[table])}) x LIMIT ${MAX_ROWS + 1}`, params);
        if (out.length > MAX_ROWS) throw new Error(`${table}: more than ${MAX_ROWS} rows; too large for the free database`);
        tables.set(table, out);
      }
      prints = {
        listings: await print(source, `${LISTING_PRINT} (SELECT * FROM listings WHERE id = ANY($1::bigint[])) o`, [params[0]]),
        history: policy.history === "NONE" ? await print(source, `${HISTORY_PRINT} (SELECT NULL::jsonb AS j WHERE FALSE) h`)
          : await print(source, `${HISTORY_PRINT} (${withParams(SELECTS.price_history)}) h`, params),
      };
    }
    // Every reviewed store is registered but on hold: remove its offers. A missing store means a wrong source.
    return { selection, tables, prints, newestCheck: age[0]!.newest, retailerIds: ids, withdrawn: ids.length === 0 && rows.length === eligible.length };
  } finally {
    await source.query("ROLLBACK");
  }
}

/** The dry run: which cards, offers and stores this policy would publish. Writes nothing. */
export async function plan(source: pg.Client, eligible: EligibleRetailer[], policy: CatalogPolicy) {
  return summarize((await readSource(source, eligible, policy, false)).selection, policy);
}

async function databaseBytes(db: pg.Client): Promise<number> {
  return Number((await db.query<{ n: string }>("SELECT pg_database_size(current_database())::text AS n")).rows[0]!.n);
}

export interface PublishResult { cards: number; offers: number; changed: number; removed: number; bytes: number; fullReload: boolean }

export async function publish(
  source: pg.Client, target: pg.Client, eligible: EligibleRetailer[], options: { policy: CatalogPolicy; allowShrink?: boolean },
): Promise<PublishResult> {
  await assertBetaTarget(target);
  const { rows: lock } = await target.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS ok`);
  if (!lock[0]!.ok) throw new Error("Another sync is running; nothing was changed");
  try {
    return await reconcile(target, await readSource(source, eligible, options.policy, true), options.policy, options.allowShrink ?? false);
  } finally {
    await target.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`);
  }
}

async function writeRows(target: pg.Client, table: TableName, rows: Row[]): Promise<void> {
  if (!rows.length) return;
  const { rows: columns } = await target.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER'`, [table]);
  const updates = columns.filter(c => !KEYS[table].includes(c.name)).map(c => `"${c.name}" = excluded."${c.name}"`).join(", ");
  for (let i = 0; i < rows.length; i += 500) {
    // Rows travel as text: parsing them here would round 64-bit IDs and microseconds.
    const batch = rows.slice(i, i + 500);
    const written = await target.query(
      `INSERT INTO ${table} OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)
       ON CONFLICT (${KEYS[table].join(", ")}) DO UPDATE SET ${updates}`, [`[${batch.map(r => r.body).join(",")}]`]);
    if (written.rowCount !== batch.length) throw new Error(`${table}: expected ${batch.length} rows, wrote ${written.rowCount}`);
  }
}

async function removeRows(target: pg.Client, table: TableName, ids: string[]): Promise<void> {
  if (ids.length) await target.query(`DELETE FROM ${table} WHERE concat_ws('|', ${KEYS[table].join(", ")}) = ANY($1::text[])`, [ids]);
}

async function reconcile(target: pg.Client, from: SourceSnapshot, policy: CatalogPolicy, allowShrink: boolean): Promise<PublishResult> {
  const { tables, selection } = from;
  const listings = tables.get("listings")!.length;
  if (!listings && !from.withdrawn) throw new Error("No eligible offers found; the beta keeps its current data");
  const { maxBytes, preferredBytes, writeAmplification } = policy.storage;
  const before = await databaseBytes(target);
  const result: PublishResult = { cards: selection.cards.length, offers: listings, changed: 0, removed: 0, bytes: before, fullReload: false };

  // One transaction: visitors see the old catalog or the new one, and a failure changes nothing.
  await target.query("BEGIN");
  try {
    await target.query("SET LOCAL lock_timeout = '10s'");
    await target.query(UTC);
    if (!from.withdrawn) {
      const { rows: old } = await target.query<{ n: number; newer: boolean | null }>(
        `SELECT count(*)::int AS n, max(last_checked_at) > $2::timestamptz AS newer FROM listings WHERE retailer_id = ANY($1::bigint[])`,
        [from.retailerIds, from.newestCheck]);
      if (old[0]!.newer) throw new Error("The source is older than the published data (restored backup?); nothing was changed");
      if (!allowShrink && old[0]!.n >= 10 && listings * 2 < old[0]!.n) {
        throw new Error(`Offers would fall from ${old[0]!.n} to ${listings}. If that is right, repeat with --allow-shrink`);
      }
    }

    const changed = new Map<TableName, Row[]>();
    const removed = new Map<TableName, string[]>();
    let outgoing = 0;
    for (const table of TABLES) {
      const { rows: published } = await target.query<{ id: string; digest: string }>(
        `SELECT ${KEY_OF(table)} AS id, md5(j::text) AS digest FROM (SELECT to_jsonb(t) AS j FROM ${table} t) x`);
      const prior = new Map(published.map(r => [r.id, r.digest]));
      const delta = tables.get(table)!.filter(r => prior.get(r.id) !== r.digest);
      for (const r of tables.get(table)!) prior.delete(r.id);
      changed.set(table, delta);
      removed.set(table, [...prior.keys()]);
      result.changed += delta.length;
      result.removed += prior.size;
      outgoing += delta.reduce((n, r) => n + Buffer.byteLength(r.body), 0);
    }
    // Checked before the first write: deleted and replaced rows keep their space until PostgreSQL reuses it.
    const projected = before + Math.ceil(outgoing * writeAmplification);
    if (outgoing && projected > preferredBytes) {
      throw new Error(`Storage: this sync could take the beta to ${projected} bytes, above the ${preferredBytes} byte limit in the policy; nothing was changed`);
    }

    await target.query("SAVEPOINT incremental");
    try {
      // Listings leave first and parents last, so no row ever points at a missing one.
      await removeRows(target, "price_history", removed.get("price_history")!);
      await removeRows(target, "listings", removed.get("listings")!);
      for (const table of TABLES) await writeRows(target, table, changed.get(table)!);
      for (const table of [...TABLES].reverse()) {
        if (table !== "price_history" && table !== "listings") await removeRows(target, table, removed.get(table)!);
      }
    } catch (error) {
      // The same card can come back under a new ID, which collides with its old row. A full reload has no old rows.
      if ((error as { code?: string }).code !== "23505") throw error;
      await target.query("ROLLBACK TO SAVEPOINT incremental");
      result.fullReload = true;
      const everything = [...tables.values()].flat().reduce((n, r) => n + Buffer.byteLength(r.body), 0);
      if (before + everything * writeAmplification > preferredBytes) throw new Error("Storage: a full reload does not fit; nothing was changed");
      await target.query(`TRUNCATE ${[...TABLES, "tcg_item_market_rollups"].join(", ")}, catalog_checkpoint_pages,
        catalog_scan_checkpoints, catalog_subfeed_checkpoints, rate_limit_events, pokemon_card_prints, pokemon_card_variants`);
      for (const table of TABLES) await writeRows(target, table, tables.get(table)!);
    }

    if (await print(target, `${LISTING_PRINT} listings o`) !== from.prints.listings
      || await print(target, `${HISTORY_PRINT} (SELECT to_jsonb(ph) AS j FROM price_history ph) h`) !== from.prints.history) {
      throw new Error("Copied prices or check times differ from the source; rolled back");
    }
    result.bytes = await databaseBytes(target);
    if (result.bytes > maxBytes) throw new Error(`Storage: the beta would hold ${result.bytes} bytes, above ${maxBytes}; rolled back`);
    await target.query(`UPDATE ${MARKER} SET published_at = now(), offers = $1`, [listings]);
    await target.query("COMMIT");
  } catch (error) {
    await target.query("ROLLBACK");
    throw error;
  }
  if (result.changed || result.removed) await target.query("ANALYZE");
  return result;
}

export async function status(target: pg.Client): Promise<{ fresh: number; offers: number }> {
  await assertBetaTarget(target);
  const { rows } = await target.query(`
    SELECT (SELECT published_at FROM ${MARKER}) AS "publishedAt",
      pg_size_pretty(pg_database_size(current_database())) AS size,
      pg_database_size(current_database())::float8 AS bytes,
      count(*)::int AS offers,
      count(*) FILTER (WHERE last_checked_at > now() - interval '24 hours')::int AS fresh,
      count(*) FILTER (WHERE latest_in_stock AND last_checked_at > now() - interval '24 hours')::int AS "freshInStock",
      max(last_checked_at) AS "newestCheck", min(last_checked_at) AS "oldestCheck"
    FROM listings`);
  console.log(JSON.stringify(rows[0], null, 2));
  return rows[0] as { fresh: number; offers: number };
}

async function main(command: string | undefined, flags: string[]): Promise<void> {
  if (existsSync(`${ROOT}.env.beta`)) dotenv.config({ path: `${ROOT}.env.beta`, quiet: true });
  if (!command || !["init", "role", "plan", "publish", "sync", "status"].includes(command)) {
    throw new Error("Usage: npm run beta -- init | role | plan [--mode M] [--min-price DOLLARS] | publish | sync | status  [--allow-shrink]");
  }
  const policy = loadPolicy(POLICY_FILE);
  if (command === "plan") {
    const flag = (name: string) => flags.includes(name) ? flags[flags.indexOf(name) + 1] : undefined;
    const dollars = flag("--min-price");
    const trial = parsePolicy({
      ...policy, mode: flag("--mode") ?? policy.mode,
      ...(dollars === undefined ? {} : { minimumReferencePriceCents: Math.round(Number(dollars) * 100) }),
    });
    const source = await connect(requiredUrl("BETA_SOURCE_DATABASE_URL"), true);
    try {
      console.log(JSON.stringify(await plan(source, eligibleRetailers(trial), trial), null, 2));
      console.log("Dry run: nothing was written.");
    } finally {
      await source.end();
    }
    return;
  }
  const adminUrl = targetUrl();
  const target = await connect(adminUrl);
  try {
    if (command === "init") {
      await init(target);
      await setApiRole(target, adminUrl);
    } else if (command === "role") {
      await setApiRole(target, adminUrl);
    } else if (command === "publish" || command === "sync") {
      const source = await connect(requiredUrl("BETA_SOURCE_DATABASE_URL"), true);
      try {
        console.log("Published", await publish(source, target, eligibleRetailers(policy), { policy, allowShrink: flags.includes("--allow-shrink") }));
      } finally {
        await source.end();
      }
    }
    if ((command === "sync" || command === "status") && (await status(target)).fresh === 0) {
      console.error("No beta price was checked in the last 24 hours. Syncing cannot fix that: the stores must be checked first.");
      process.exitCode = 1;
    }
  } finally {
    await target.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2], process.argv.slice(3)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Beta command failed");
    process.exitCode = 1;
  });
}
