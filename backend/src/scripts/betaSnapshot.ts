/**
 * Publishes a reduced, read-only copy of the catalog to the hosted beta database.
 *
 *   npm run beta -- init      create the schema in an EMPTY database, plus the read-only API role
 *   npm run beta -- role      set a new API password (writes .env.beta.api)
 *   npm run beta -- publish   reconcile the beta data with the current eligible offers
 *   npm run beta -- status    counts, size and age; exits 1 when no price is under 24 hours old
 *
 * Data flows one way. This machine opens both connections; nothing connects back to it. The source
 * session is a read-only transaction, and a target is only written if `init` marked it as a beta database.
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

interface EligibleRetailer { slug: string; baseUrl: string }

/** Child tables last. Rollups are rebuilt by the listings trigger, so they are cleared but not copied. */
const TABLES = [
  "retailers", "retailer_shipping_policies", "products", "product_variants",
  "tcg_items", "tcg_item_variants", "scrape_jobs", "listings", "price_history",
] as const;
type TableName = (typeof TABLES)[number];

/** $1 is the array of eligible retailer IDs. Internal operating details are blanked before leaving this machine. */
const OFFERS = `SELECT l.* FROM listings l
  WHERE l.retailer_id = ANY($1::bigint[]) AND l.is_active AND l.match_status = 'MATCH'
    AND l.listing_domain = 'TCG' AND l.latest_currency = 'USD' AND l.latest_price_cents > 0
    AND (l.url !~ '[?#]' OR l.url ~ '^[^?#]+[?](attribute_[a-zA-Z0-9_-]+=[a-zA-Z0-9%_.+-]+&)*attribute_[a-zA-Z0-9_-]+=[a-zA-Z0-9%_.+-]+$')
    AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
    AND NOT EXISTS (SELECT FROM retailer_price_placeholders p WHERE p.retailer_id=l.retailer_id
      AND p.currency=l.latest_currency AND p.price_cents=l.latest_price_cents)
    -- Review hold for a single whose title was parsed as sealed packaging.
    AND NOT (l.product_category='SEALED' AND l.title ILIKE '%Her Lips are Sealed%' AND l.title ~* 'BP02-C39')
    AND EXISTS (SELECT FROM retailers r WHERE r.id=l.retailer_id AND starts_with(l.url, rtrim(r.base_url,'/') || '/'))`;
const VARIANTS = `SELECT o.variant_id FROM (${OFFERS}) o`;
const PRODUCTS = `SELECT tv.product_id FROM tcg_item_variants tv WHERE tv.variant_id IN (${VARIANTS})`;
const SELECTS: Record<TableName, string> = {
  retailers: `SELECT to_jsonb(r) || jsonb_build_object(
      'catalog_url', NULL, 'feed_url', NULL, 'exact_product_url', NULL, 'discovery_endpoint', NULL,
      'discovery_reason', NULL, 'last_refresh_error', NULL, 'consecutive_failures', 0, 'refresh_paused_until', NULL,
      'rate_limited_until', NULL, 'rate_limit_strikes', 0, 'last_rate_limited_at', NULL,
      'response_size_unsupported_at', NULL, 'country_verification_source', NULL) AS j
    FROM retailers r WHERE r.id = ANY($1::bigint[])`,
  retailer_shipping_policies: `SELECT to_jsonb(s) || '{"exceptions_note":null,"source_url":null}'::jsonb AS j FROM retailer_shipping_policies s WHERE s.retailer_id = ANY($1::bigint[])`,
  products: `SELECT to_jsonb(p) AS j FROM products p WHERE p.id IN (${PRODUCTS})`,
  product_variants: `SELECT to_jsonb(v) || '{"image_url":null}'::jsonb AS j
    FROM product_variants v WHERE v.id IN (${VARIANTS})`,
  tcg_items: `SELECT to_jsonb(t) AS j FROM tcg_items t WHERE t.product_id IN (${PRODUCTS})`,
  tcg_item_variants: `SELECT to_jsonb(t) AS j FROM tcg_item_variants t WHERE t.variant_id IN (${VARIANTS})`,
  scrape_jobs: `SELECT to_jsonb(s) || '{"error_message":null,"worker_id":null,"target_url":"https://example.invalid/"}'::jsonb AS j FROM scrape_jobs s
    WHERE s.id IN (SELECT ph.scrape_job_id FROM price_history ph WHERE NOT EXISTS (SELECT FROM retailer_price_placeholders pp WHERE pp.retailer_id=ph.retailer_id AND pp.currency=ph.currency AND pp.price_cents=ph.price_cents) AND ph.listing_id IN (SELECT o.id FROM (${OFFERS}) o))
      AND s.status = 'SUCCEEDED'`,
  listings: `SELECT to_jsonb(o) || '{"image_url":null, "last_scan_id": null, "catalog_scope": null, "reference_listing_id": null}'::jsonb AS j FROM (${OFFERS}) o`,
  // An unfinished job's rows wait for the next publish; its worker details are never copied.
  price_history: `SELECT to_jsonb(ph) AS j FROM price_history ph JOIN scrape_jobs s ON s.id = ph.scrape_job_id
    WHERE NOT EXISTS (SELECT FROM retailer_price_placeholders pp WHERE pp.retailer_id=ph.retailer_id AND pp.currency=ph.currency AND pp.price_cents=ph.price_cents) AND ph.listing_id IN (SELECT o.id FROM (${OFFERS}) o) AND s.status = 'SUCCEEDED'`,
};

export function eligibleRetailers(path = `${ROOT}config/beta-retailers.json`): EligibleRetailer[] {
  const list = (JSON.parse(readFileSync(path, "utf8")) as { retailers: EligibleRetailer[] }).retailers;
  for (const store of list) {
    const origin = new URL(store.baseUrl);
    if (origin.protocol !== "https:" || origin.origin !== store.baseUrl) throw new Error("Invalid reviewed origin");
  }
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
    if (process.env.BETA_ALLOW_LOCAL_TARGET !== "1" || !url.port || url.port === "5432" || !url.pathname.startsWith("/beta")) throw new Error("The beta target is a local database; refusing");
  } else if (url.searchParams.get("sslmode") !== "verify-full") {
    throw new Error("The beta target must use sslmode=verify-full");
  }
  if (!isLocal(url) && [...url.searchParams.keys()].some(k => k !== "sslmode" && k !== "channel_binding")) {
    throw new Error("Unexpected connection parameters");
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
  await target.query(`GRANT SELECT ON retailer_price_placeholders, retailers, retailer_shipping_policies, products, product_variants, tcg_items, tcg_item_variants, listings, price_history, tcg_item_market_rollups, beta_snapshot_meta TO ${API_ROLE}`);
  const url = new URL(adminUrl.href);
  url.username = API_ROLE;
  url.password = password;
  writeFileSync(outFile, `DATABASE_URL=${url.href}\n`, { mode: 0o600 });
  chmodSync(outFile, 0o600);
  console.log(`API role ready. Its connection string is in ${outFile}`);
}

function keyOf(table:TableName) {
  return table === "tcg_items" ? "product_id" : table === "tcg_item_variants" ? "variant_id" : "id";
}

async function size(db:pg.Client):Promise<number> {
  return Number((await db.query("SELECT pg_database_size(current_database()) AS bytes")).rows[0].bytes);
}

export async function publish(source: pg.Client, target: pg.Client, eligible: EligibleRetailer[]): Promise<Record<string, number>> {
  await assertBetaTarget(target);
  const counts: Record<string, number> = {};
  const data = new Map<TableName, {id:string; body:string; digest:string}[]>();
  // Serialize before reading so an older snapshot cannot overwrite a newer one.
  await target.query("BEGIN");
  try {
    await target.query("SET LOCAL lock_timeout = '3s'");
    await target.query("SET LOCAL TIME ZONE 'UTC'");
    const lock = await target.query("SELECT * FROM beta_snapshot_meta FOR UPDATE NOWAIT");
    if (lock.rowCount !== 1) throw new Error("Missing serving marker");


    await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      await source.query("SET LOCAL TIME ZONE 'UTC'");
      await source.query("SET LOCAL statement_timeout='12s'");
      const { rows } = await source.query<{ id: string; slug: string; base_url: string | null; ok: boolean }>(
        `SELECT id::text, slug, base_url,
                is_active AND country_code = 'US' AND retailer_lifecycle_status IN ('COMPLETED','PARTIAL') AS ok
         FROM retailers WHERE slug = ANY($1::text[])`, [eligible.map(e => e.slug)]);
      const ids: string[] = [];
      for (const e of eligible) {
        const row = rows.find(r => r.slug === e.slug);
        // Suspending or rolling back a store locally removes it from the beta on the next publish.
        if (!row || !row.ok) console.warn(`Left out ${e.slug}: ${row ? "inactive or access suspended" : "not registered"}`);
        else if (row.base_url !== e.baseUrl) console.warn('Excluded changed origin');
        else ids.push(row.id);
      }
      for (const table of TABLES) {
        const key = keyOf(table);
        const { rows: out } = await source.query<{ id:string; body:string; digest:string }>(
          `SELECT j->>'${key}' AS id, j::text AS body, md5(j::text) AS digest
           FROM (${SELECTS[table]}) picked LIMIT ${MAX_ROWS+1}`, [ids]);
        if (out.length > MAX_ROWS) throw new Error("Snapshot exceeds memory budget");
        counts[table] = out.length;
        data.set(table, out);
      }
    } finally {
      await source.query("ROLLBACK");
    }

    // Reconcile by primary key. JSON stays text to preserve bigint IDs and microseconds.
    const removed = new Map<TableName,string[]>();
    counts.changed = counts.removed = 0;
    const before = await size(target);
    let inbound = 0;
    for (const table of TABLES) {
      const key = keyOf(table);
      const existing = await target.query<{id:string; digest:string}>(
        `SELECT ${key}::text AS id, md5(to_jsonb(t)::text) AS digest FROM ${table} t`);
      const prior = new Map(existing.rows.map(r => [r.id,r.digest]));
      const delta = data.get(table)!.filter(r => {
        const same = prior.get(r.id) === r.digest;
        prior.delete(r.id);
        return !same;
      });
      removed.set(table,[...prior.keys()]);
      if (!delta.length) continue;
      const columns = await target.query<{name:string}>(
        `SELECT quote_ident(column_name) AS name FROM information_schema.columns
         WHERE table_schema='public' AND table_name=$1 AND column_name<>$2 AND is_identity='NO'`,[table,key]);
      const assignments = columns.rows.map(c => `${c.name}=excluded.${c.name}`).join(",");
      for (let i=0; i<delta.length; i+=500) {
        const body = "[" + delta.slice(i,i+500).map(r=>r.body).join(",") + "]";
        inbound += Buffer.byteLength(body);
        if (before + inbound * 3 > 750_000_000) throw new Error("Serving storage budget exceeded");
        const result = await target.query(
          `INSERT INTO ${table} OVERRIDING SYSTEM VALUE
           SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)
           ON CONFLICT (${key}) DO UPDATE SET ${assignments}`, [body]);
        counts.changed += result.rowCount ?? 0;
      }
    }
    // Reverse dependency order, including the last withdrawal from an empty catalog.
    for (const table of [...TABLES].reverse()) {
      const ids = removed.get(table)!;
      if (!ids.length) continue;
      const result = await target.query(`DELETE FROM ${table} WHERE ${keyOf(table)}=ANY($1::bigint[])`,[ids]);
      counts.removed += result.rowCount ?? 0;
    }
    counts.bytes = await size(target);
    if (counts.bytes >= 750_000_000 && counts.changed) throw new Error("Serving storage budget exceeded");
    if (counts.bytes >= 800_000_000) throw new Error("Hard storage limit reached");
    await target.query(`UPDATE ${MARKER} SET published_at = now(), offers = $1`, [counts.listings]);
    await target.query("COMMIT");
  } catch (error) {
    await target.query("ROLLBACK");
    throw error;
  }

  return counts;
}

export async function status(target: pg.Client): Promise<{ fresh: number; offers: number }> {
  await assertBetaTarget(target);
  const { rows } = await target.query(`
    SELECT (SELECT published_at FROM ${MARKER}) AS "publishedAt",
      pg_size_pretty(pg_database_size(current_database())) AS size,
      count(*)::int AS offers,
      count(*) FILTER (WHERE last_checked_at BETWEEN now() - interval '24 hours' AND now())::int AS fresh,
      count(*) FILTER (WHERE latest_in_stock AND coalesce(available_quantity,1)>0 AND last_checked_at BETWEEN now() - interval '24 hours' AND now())::int AS "freshInStock",
      max(last_checked_at) AS "newestCheck", min(last_checked_at) AS "oldestCheck"
    FROM listings`);
  console.log(JSON.stringify(rows[0], null, 2));
  return rows[0] as { fresh: number; offers: number };
}

async function main(command: string | undefined): Promise<void> {
  if (existsSync(`${ROOT}.env.beta`)) dotenv.config({ path: `${ROOT}.env.beta`, quiet: true });
  if (!command || !["init", "role", "publish", "status"].includes(command)) {
    throw new Error("Usage: npm run beta -- init | role | publish | status");
  }
  const adminUrl = targetUrl();
  const target = await connect(adminUrl);
  try {
    if (command === "init") {
      await init(target);
      await setApiRole(target, adminUrl);
    } else if (command === "role") {
      await setApiRole(target, adminUrl);
    } else if (command === "publish") {
      const sourceUrl = requiredUrl("BETA_SOURCE_DATABASE_URL");
      if (!isLocal(sourceUrl) || (sourceUrl.searchParams.has("host") && !sourceUrl.searchParams.get("host")?.startsWith("/")) || sourceUrl.href === adminUrl.href) throw new Error("Require separate local source");
      const source = await connect(sourceUrl, true);
      try {
        console.log("Published", await publish(source, target, eligibleRetailers()));
      } finally {
        await source.end();
      }
    } else if ((await status(target)).fresh === 0) {
      console.error("No beta price is under 24 hours old. Run: npm run beta -- publish");
      process.exitCode = 1;
    }
  } finally {
    await target.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch((error: unknown) => {
    console.error("Beta command failed. Check target, access reviews, schema and capacity.");
    process.exitCode = 1;
  });
}
