/**
 * Publishes a reduced, read-only copy of the catalog to the hosted beta database.
 *
 *   npm run beta -- init      create the schema in an EMPTY database, plus the read-only API role
 *   npm run beta -- role      set a new API password (writes .env.beta.api)
 *   npm run beta -- publish   replace the beta data with the current eligible offers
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

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const API_ROLE = "pricelens_api";
const MARKER = "beta_snapshot_meta";
const MAX_ROWS = 200_000;
const LOCK_KEY = 20261222;

interface EligibleRetailer { slug: string; baseUrl: string }

/** Child tables last. Rollups are rebuilt by the listings trigger, so they are cleared but not copied. */
const TABLES = [
  "retailers", "retailer_price_placeholders", "retailer_shipping_policies", "products", "product_variants",
  "tcg_items", "tcg_item_variants", "scrape_jobs", "listings", "price_history",
] as const;
type TableName = (typeof TABLES)[number];

/** $1 is the array of eligible retailer IDs. Internal operating details are blanked before leaving this machine. */
const OFFERS = `SELECT l.* FROM listings l
  WHERE l.retailer_id = ANY($1::bigint[]) AND l.is_active AND l.match_status = 'MATCH'
    AND l.listing_domain = 'TCG' AND l.latest_currency = 'USD'`;
const VARIANTS = `SELECT o.variant_id FROM (${OFFERS}) o`;
const PRODUCTS = `SELECT tv.product_id FROM tcg_item_variants tv WHERE tv.variant_id IN (${VARIANTS})`;
const SELECTS: Record<TableName, string> = {
  retailers: `SELECT to_jsonb(r) || jsonb_build_object(
      'discovery_reason', NULL, 'last_refresh_error', NULL, 'consecutive_failures', 0, 'refresh_paused_until', NULL,
      'rate_limited_until', NULL, 'rate_limit_strikes', 0, 'last_rate_limited_at', NULL,
      'response_size_unsupported_at', NULL, 'country_verification_source', NULL) AS j
    FROM retailers r WHERE r.id = ANY($1::bigint[])`,
  retailer_price_placeholders: `SELECT to_jsonb(p) || jsonb_build_object('evidence', p.reason) AS j
    FROM retailer_price_placeholders p WHERE p.retailer_id = ANY($1::bigint[])`,
  retailer_shipping_policies: `SELECT to_jsonb(s) AS j FROM retailer_shipping_policies s WHERE s.retailer_id = ANY($1::bigint[])`,
  products: `SELECT to_jsonb(p) AS j FROM products p WHERE p.id IN (${PRODUCTS})`,
  // A canonical image may come from a store that is not eligible: keep it only if an eligible offer uses it too.
  product_variants: `SELECT to_jsonb(v) || jsonb_build_object('image_url',
      CASE WHEN EXISTS (SELECT 1 FROM (${OFFERS}) o WHERE o.variant_id = v.id AND o.image_url = v.image_url) THEN v.image_url END) AS j
    FROM product_variants v WHERE v.id IN (${VARIANTS})`,
  tcg_items: `SELECT to_jsonb(t) AS j FROM tcg_items t WHERE t.product_id IN (${PRODUCTS})`,
  tcg_item_variants: `SELECT to_jsonb(t) AS j FROM tcg_item_variants t WHERE t.variant_id IN (${VARIANTS})`,
  scrape_jobs: `SELECT to_jsonb(s) || '{"error_message": null}'::jsonb AS j FROM scrape_jobs s
    WHERE s.id IN (SELECT ph.scrape_job_id FROM price_history ph WHERE ph.listing_id IN (SELECT o.id FROM (${OFFERS}) o))
      AND s.status <> 'RUNNING'`,
  listings: `SELECT to_jsonb(o) || '{"last_scan_id": null, "catalog_scope": null, "reference_listing_id": null}'::jsonb AS j FROM (${OFFERS}) o`,
  // An unfinished job's rows wait for the next publish; its worker details are never copied.
  price_history: `SELECT to_jsonb(ph) AS j FROM price_history ph JOIN scrape_jobs s ON s.id = ph.scrape_job_id
    WHERE ph.listing_id IN (SELECT o.id FROM (${OFFERS}) o) AND s.status <> 'RUNNING'`,
};

/** Everything a shopper reads as a claim about a price: if one value differs, the sync is rolled back. */
const LISTING_PRINT = `SELECT md5(COALESCE(string_agg(concat_ws('|', o.id, o.latest_price_cents, o.latest_currency,
  o.latest_in_stock, extract(epoch FROM o.last_checked_at), extract(epoch FROM o.last_seen_at)), ',' ORDER BY o.id), '')) AS print FROM`;
const HISTORY_PRINT = `SELECT md5(COALESCE(string_agg(concat_ws('|', j->>'id', j->>'price_cents', j->>'in_stock',
  extract(epoch FROM (j->>'observed_at')::timestamptz)), ',' ORDER BY (j->>'id')::bigint), '')) AS print FROM`;

async function print(db: pg.Client, sql: string, params: unknown[] = []): Promise<string> {
  return (await db.query<{ print: string }>(sql, params)).rows[0]!.print;
}

export function eligibleRetailers(path = `${ROOT}config/beta-retailers.json`): EligibleRetailer[] {
  const list = (JSON.parse(readFileSync(path, "utf8")) as { retailers: EligibleRetailer[] }).retailers;
  if (!list.length) throw new Error("config/beta-retailers.json lists no retailers");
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
  await target.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${API_ROLE}`);
  const url = new URL(adminUrl.href);
  url.username = API_ROLE;
  url.password = password;
  writeFileSync(outFile, `DATABASE_URL=${url.href}\n`, { mode: 0o600 });
  chmodSync(outFile, 0o600);
  console.log(`API role ready. Its connection string is in ${outFile}`);
}

export async function publish(
  source: pg.Client, target: pg.Client, eligible: EligibleRetailer[], options: { allowShrink?: boolean } = {},
): Promise<Record<string, number>> {
  await assertBetaTarget(target);
  const { rows: lock } = await target.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS ok`);
  if (!lock[0]!.ok) throw new Error("Another sync is running; nothing was changed");
  try {
    return await replaceSnapshot(source, target, eligible, options.allowShrink ?? false);
  } finally {
    await target.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`);
  }
}

async function replaceSnapshot(
  source: pg.Client, target: pg.Client, eligible: EligibleRetailer[], allowShrink: boolean,
): Promise<Record<string, number>> {
  const data = new Map<TableName, string>();
  const counts: Record<string, number> = {};
  let prints = { listings: "", history: "" };
  let newestCheck: string | null = null;
  let withdrawn = false;
  const ids: string[] = [];

  await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const { rows } = await source.query<{ id: string; slug: string; base_url: string | null; ok: boolean }>(
      `SELECT id::text, slug, base_url,
              is_active AND country_code = 'US' AND retailer_lifecycle_status <> 'REQUIRES_AUTHORIZED_ACCESS' AS ok
       FROM retailers WHERE slug = ANY($1::text[])`, [eligible.map(e => e.slug)]);
    for (const e of eligible) {
      const row = rows.find(r => r.slug === e.slug);
      // Suspending or rolling back a store locally removes it from the beta on the next publish.
      if (!row || !row.ok) console.warn(`Left out ${e.slug}: ${row ? "inactive or access suspended" : "not registered"}`);
      else if (row.base_url !== e.baseUrl) throw new Error(`${e.slug}: base URL differs from the reviewed one`);
      else ids.push(row.id);
    }
    // Every reviewed store is registered but on hold: remove its offers. A missing store means a wrong source.
    withdrawn = ids.length === 0 && rows.length === eligible.length;
    const { rows: age } = await source.query<{ newest: string | null; future: boolean | null }>(
      `SELECT max(o.last_checked_at)::text AS newest, bool_or(o.last_checked_at > now() + interval '1 minute') AS future FROM (${OFFERS}) o`, [ids]);
    if (age[0]!.future) throw new Error("The source has a check time in the future; nothing was changed");
    newestCheck = age[0]!.newest;
    prints = {
      listings: await print(source, `${LISTING_PRINT} (${OFFERS}) o`, [ids]),
      history: await print(source, `${HISTORY_PRINT} (${SELECTS.price_history}) h`, [ids]),
    };
    for (const table of TABLES) {
      const { rows: out } = await source.query<{ n: number; body: string }>(
        `WITH picked AS MATERIALIZED (${SELECTS[table]} LIMIT ${MAX_ROWS + 1})
         SELECT count(*)::int AS n, COALESCE(jsonb_agg(j), '[]')::text AS body FROM picked`, [ids]);
      if (out[0]!.n > MAX_ROWS) throw new Error(`${table}: more than ${MAX_ROWS} rows; too large for the free database`);
      counts[table] = out[0]!.n;
      data.set(table, out[0]!.body);
    }
  } finally {
    await source.query("ROLLBACK");
  }
  if (!counts.listings && !withdrawn) throw new Error("No eligible offers found; the beta keeps its current data");

  // One transaction: visitors see the old snapshot or the new one, and a failure changes nothing.
  await target.query("BEGIN");
  try {
    await target.query("SET LOCAL lock_timeout = '10s'");
    if (!withdrawn) {
      const { rows: old } = await target.query<{ n: number; newer: boolean | null }>(
        `SELECT count(*)::int AS n, max(last_checked_at) > $2::timestamptz AS newer FROM listings WHERE retailer_id = ANY($1::bigint[])`,
        [ids, newestCheck]);
      if (old[0]!.newer) throw new Error("The source is older than the published data (restored backup?); nothing was changed");
      if (!allowShrink && old[0]!.n >= 10 && counts.listings! * 2 < old[0]!.n) {
        throw new Error(`Offers would fall from ${old[0]!.n} to ${counts.listings}. If that is right, repeat with --allow-shrink`);
      }
    }
    await target.query(`TRUNCATE ${[...TABLES, "tcg_item_market_rollups"].join(", ")}, catalog_checkpoint_pages,
      catalog_scan_checkpoints, catalog_subfeed_checkpoints, rate_limit_events, pokemon_card_prints, pokemon_card_variants`);
    for (const table of TABLES) {
      const { rows: identity } = await target.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_identity = 'YES'`, [table]);
      const inserted = await target.query(
        `INSERT INTO ${table} ${identity.length ? "OVERRIDING SYSTEM VALUE" : ""}
         SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`, [data.get(table)!]);
      if (inserted.rowCount !== counts[table]) throw new Error(`${table}: expected ${counts[table]} rows, wrote ${inserted.rowCount}`);
    }
    if (await print(target, `${LISTING_PRINT} listings o`) !== prints.listings
      || await print(target, `${HISTORY_PRINT} (SELECT to_jsonb(ph) AS j FROM price_history ph) h`) !== prints.history) {
      throw new Error("Copied prices or check times differ from the source; rolled back");
    }
    await target.query(`UPDATE ${MARKER} SET published_at = now(), offers = $1`, [counts.listings]);
    await target.query("COMMIT");
  } catch (error) {
    await target.query("ROLLBACK");
    throw error;
  }
  await target.query("ANALYZE");
  return counts;
}

export async function status(target: pg.Client): Promise<{ fresh: number; offers: number }> {
  await assertBetaTarget(target);
  const { rows } = await target.query(`
    SELECT (SELECT published_at FROM ${MARKER}) AS "publishedAt",
      pg_size_pretty(pg_database_size(current_database())) AS size,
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
  if (!command || !["init", "role", "publish", "sync", "status"].includes(command)) {
    throw new Error("Usage: npm run beta -- init | role | publish | sync | status  [--allow-shrink]");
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
        console.log("Published", await publish(source, target, eligibleRetailers(), { allowShrink: flags.includes("--allow-shrink") }));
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
