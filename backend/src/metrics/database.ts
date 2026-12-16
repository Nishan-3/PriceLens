import type { PoolClient } from "pg";
import { createHash } from "node:crypto";
import { pool } from "../config/database.js";
import { percent, round } from "./math.js";

type Counts = Record<string, number>;

async function counts(db: PoolClient, sql: string): Promise<Counts> {
  const { rows: [row] } = await db.query(sql);
  return Object.fromEntries(Object.entries(row).map(([key, value]) => {
    const count = Number(value);
    if (value == null || !Number.isSafeInteger(count) || count < 0) throw new Error("Unsafe aggregate");
    return [key, count];
  }));
}

const inventory = `SELECT
  count(*) listings, count(distinct retailer_id) stocked_retailers,
  count(*) filter(where is_active) active, count(*) filter(where not is_active) inactive,
  count(*) filter(where latest_in_stock) in_stock,
  count(*) filter(where not latest_in_stock) out_of_stock,
  count(*) filter(where latest_in_stock is null) unknown_stock,
  count(*) filter(where is_active and latest_in_stock) available,
  count(*) filter(where is_active and latest_in_stock and match_status='MATCH') available_matched,
  count(*) filter(where is_active and latest_in_stock and match_status='PENDING') available_pending,
  count(*) filter(where match_status='MATCH') matched,
  count(*) filter(where match_status='PENDING') pending,
  count(*) filter(where match_status='NO_MATCH') rejected,
  count(*) filter(where match_status='UNCERTAIN') uncertain,
  count(*) filter(where product_category in ('UNKNOWN','ACCESSORY')) excluded,
  count(*) filter(where game is null or game='UNKNOWN') missing_game,
  count(*) filter(where product_category is null or product_category='UNKNOWN') missing_category,
  count(*) filter(where product_category='SINGLE' and card_name is null) missing_card_name,
  count(*) filter(where product_category='SINGLE' and coalesce(set_code,set_name) is null) missing_set,
  count(*) filter(where product_category='SINGLE' and collector_number is null) missing_number,
  count(*) filter(where product_category='SINGLE' and finish is null) missing_finish,
  count(*) filter(where product_category='SINGLE' and not is_graded and coalesce(card_condition,'UNKNOWN')='UNKNOWN') missing_condition,
  count(*) filter(where is_graded and (grade is null or grading_company is null)) missing_grade,
  count(*) filter(where language is null) missing_language,
  count(*) filter(where coalesce(latest_currency,'UNKNOWN')='UNKNOWN') missing_currency,
  count(*) filter(where latest_shipping_cents is null) unknown_shipping,
  count(*) filter(where is_graded) graded_listings,
  count(*) filter(where is_active and latest_in_stock and
    (last_checked_at is null or last_checked_at not between now()-interval '24 hours' and now())) stale_available
  FROM listings WHERE listing_domain='TCG'`;

const scale = `SELECT
  (select count(*) from retailers) retailers,
  (select count(*) from products) products,
  (select count(*) from tcg_items) items,
  (select count(*) from tcg_item_variants) variants,
  (select count(*) from tcg_items where is_promo) promo_items,
  (select count(*) from listings) all_listings,
  (select count(*) from price_history) observations,
  (select count(*) from scrape_jobs where status='SUCCEEDED') succeeded,
  (select count(*) from scrape_jobs where status='FAILED') failed,
  (select count(*) from scrape_jobs where status='CANCELLED') cancelled,
  (select count(*) from scrape_jobs) jobs,
  (select count(*) from products p where product_type='TCG' and not exists
    (select from tcg_items i where i.product_id=p.id)) unlinked_tcg_products,
  (select count(*) from product_variants v where product_type='TCG' and not exists
    (select from tcg_item_variants t where t.variant_id=v.id)) unlinked_tcg_variants,
  (select count(*) from (select retailer_id,offer_key from listings group by 1,2 having count(*)>1) d) duplicate_offers,
  (select count(*) from (select listing_id,scrape_job_id from price_history group by 1,2 having count(*)>1) d) duplicate_observations,
  (select count(*) from (select game,product_category,normalized_name,
    coalesce(normalized_set_code,normalized_set_name),normalized_collector_number
    from tcg_items group by 1,2,3,4,5 having count(*)>1) d) duplicate_items,
  (select count(*) from (select product_id,normalized_language,normalized_finish
    from tcg_item_variants group by 1,2,3 having count(*)>1) d) duplicate_variants,
  (select count(*) from price_history h
    left join listings l on (l.id,l.retailer_id)=(h.listing_id,h.retailer_id)
    left join scrape_jobs j on (j.id,j.retailer_id)=(h.scrape_job_id,h.retailer_id)
    where l.id is null or j.id is null) orphan_observations,
  (select count(*) from listings l left join retailers r on r.id=l.retailer_id
    left join product_variants v on v.id=l.variant_id
    where r.id is null or (l.variant_id is not null and v.id is null)) orphan_listings,
  (select count(*) from scrape_jobs j left join retailers r on r.id=j.retailer_id where r.id is null) orphan_jobs,
  (select count(*) from product_variants v left join products p on p.id=v.product_id where p.id is null) orphan_variants,
  pg_database_size(current_database()) database_bytes`;

const events = `WITH changes AS (
  SELECT price_cents, in_stock, currency, lag(currency) over w prior_currency,
    lag(price_cents) over w prior_price, lag(in_stock) over w prior_stock
  FROM price_history WINDOW w AS (PARTITION BY listing_id ORDER BY observed_at,id)
) SELECT count(*) filter(where currency=prior_currency and currency <> 'UNKNOWN' and price_cents<>prior_price) price_changes,
  count(*) filter(where currency=prior_currency and currency <> 'UNKNOWN' and price_cents<prior_price) price_drops,
  count(*) filter(where in_stock and prior_stock=false) restocks FROM changes`;

// Games and categories come from both sides. Retain unresolved listings and catalog-only rows.
const categories = `WITH offers AS (
 SELECT coalesce(collectible_domain,'UNKNOWN') domain, coalesce(game,'UNKNOWN') game,
   coalesce(product_category,'UNKNOWN') category, count(*)::int listings,
   count(distinct retailer_id)::int retailers,
   count(*) filter(where is_active and latest_in_stock)::int available,
   count(*) filter(where match_status='MATCH')::int matched,
   count(*) filter(where match_status='PENDING')::int pending,
   count(*) filter(where is_graded)::int graded,
   count(distinct variant_id) filter(where is_graded)::int graded_variants,
   count(distinct retailer_id) filter(where is_graded)::int graded_retailers
 FROM listings WHERE listing_domain='TCG' GROUP BY 1,2,3
), catalog AS (
 SELECT i.collectible_domain domain,i.game,i.product_category category,
   count(distinct i.product_id)::int items, count(v.variant_id)::int variants,
   count(distinct i.product_id) filter(where i.is_promo)::int promo
 FROM tcg_items i LEFT JOIN tcg_item_variants v USING(product_id) GROUP BY 1,2,3
) SELECT domain,game,category,coalesce(items,0) items,coalesce(variants,0) variants,
  coalesce(retailers,0) retailers,coalesce(listings,0) listings,coalesce(available,0) available,
  coalesce(matched,0) matched,coalesce(pending,0) pending,coalesce(graded,0) graded,coalesce(promo,0) promo,
  coalesce(graded_variants,0) graded_variants,coalesce(graded_retailers,0) graded_retailers
 FROM offers FULL JOIN catalog USING(domain,game,category) ORDER BY 1,2,3`;

const catalogs = `WITH statuses AS (
 SELECT r.platform, r.id,
   (r.retailer_lifecycle_status='COMPLETED' OR coalesce(c.scan_status='EXHAUSTED',false)) done,
   (r.retailer_lifecycle_status='PARTIAL' OR coalesce(c.scan_status in ('CAPPED','IN_PROGRESS','INTERRUPTED'),false)) partial,
   EXISTS (SELECT FROM listings l WHERE l.retailer_id=r.id AND listing_domain='TCG') inventory
 FROM retailers r LEFT JOIN catalog_scan_checkpoints c ON c.retailer_id=r.id
) SELECT platform,count(*)::int registered,count(*) filter(where inventory)::int inventory,
 count(*) filter(where done)::int completed,count(*) filter(where not done and partial)::int partial
 FROM statuses GROUP BY platform ORDER BY platform`;

// Compare per-store minima first. No titles, URLs, seller names or IDs leave the collector.
const compatible = `WITH eligible AS (
  SELECT i.product_id, i.collectible_domain domain,i.game,i.product_category category,
    i.is_promo,l.is_graded,l.retailer_id,l.latest_currency currency,
    jsonb_build_array(l.variant_id,l.card_condition,l.is_graded,l.grading_company,l.grade,
      lower(l.edition),lower(l.series),lower(l.rarity),lower(l.artwork_variant),l.barcode,
      l.sport,l.league,l.player_name,l.team,l.release_year,l.parallel_name,l.serial_numbered,
      l.is_rookie,l.is_autograph,l.is_memorabilia,lower(l.set_name),lower(l.set_code)) identity_key,
    l.latest_price_cents item, l.latest_price_cents+l.latest_shipping_cents delivered
  FROM listings l JOIN retailers r ON r.id=l.retailer_id
  JOIN tcg_item_variants v ON v.variant_id=l.variant_id JOIN tcg_items i ON i.product_id=v.product_id
  WHERE l.listing_domain='TCG' AND l.match_status='MATCH' AND l.is_active AND r.is_active AND l.latest_in_stock
    AND l.last_checked_at BETWEEN now()-interval '24 hours' AND now()
    AND l.latest_price_cents > 0 AND l.latest_currency ~ '^[A-Z]{3}$'
    AND coalesce(l.available_quantity,1)>0 AND l.game=i.game AND l.product_category=i.product_category
    AND l.collectible_domain=i.collectible_domain AND i.game NOT IN ('UNKNOWN','OTHER')
    AND lower(trim(l.language))=v.normalized_language AND v.normalized_language NOT IN ('','unknown')
    AND (i.product_category='SEALED' AND l.card_condition='SEALED' AND lower(trim(l.title))=i.normalized_name
      OR i.product_category='SINGLE' AND lower(trim(l.card_name))=i.normalized_name
        AND lower(trim(coalesce(l.set_code,l.set_name)))=coalesce(i.normalized_set_code,i.normalized_set_name)
        AND lower(ltrim(trim(l.collector_number),'#'))=i.normalized_collector_number
        AND lower(trim(l.finish))=v.normalized_finish AND v.normalized_finish NOT IN ('','unknown')
        AND (l.is_graded AND l.grading_company IS NOT NULL AND l.grade IS NOT NULL
          OR NOT l.is_graded AND l.card_condition IN ('NM','LP','MP','HP','DMG')))
), per_store AS (
  SELECT product_id,domain,game,category,is_promo,is_graded,currency,identity_key,retailer_id,
    min(item) item,min(delivered) delivered
  FROM eligible GROUP BY 1,2,3,4,5,6,7,8,9
), ranked AS (
  SELECT *, min(item) over w low, max(item) over w high, count(*) over w stores,
    min(delivered) over w low_d, max(delivered) over w high_d, count(delivered) over w stores_d
  FROM per_store WINDOW w AS (PARTITION BY identity_key,currency)
)
SELECT product_id,domain,game,category,is_promo,is_graded,currency,retailer_id,
  item,low,high,stores::int,low_d,high_d,stores_d::int,
  row_number() over (partition by identity_key,currency order by retailer_id)::int ordinal
FROM ranked WHERE stores >= 2 ORDER BY currency,product_id,retailer_id`;

interface Offer {
  product_id: string; domain: string; game: string; category: string; currency: string;
  is_promo: boolean; is_graded: boolean; retailer_id: string; item: string;
  low: string; high: string; stores: number; low_d: string | null; high_d: string | null;
  stores_d: number; ordinal: number;
}

function spreads(rows: Offer[], delivered: boolean) {
  const values: number[] = [];
  const rates: number[] = [];
  const significant = new Set<string>();
  for (const row of rows) {
    if (delivered && row.stores_d < 2) continue;
    const low = Number(delivered ? row.low_d : row.low);
    const high = Number(delivered ? row.high_d : row.high);
    if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high) || low <= 0 || high < low) continue;
    values.push(high - low);
    const rate = 100 * (high - low) / high;
    rates.push(rate);
    if (rate >= 10) significant.add(row.product_id);
  }
  const average = (a: number[]) => a.length ? round(a.reduce((n,v) => n+v,0)/a.length) : null;
  values.sort((a,b) => a-b);
  const m = Math.floor(values.length / 2);
  return { groups: values.length, meanCents: average(values),
    medianCents: values.length ? (values[m]! + values[Math.floor((values.length-1)/2)]!) / 2 : null,
    maxCents: values.at(-1) ?? null, meanPotentialPct: average(rates), significantProducts: significant.size };
}

export function summarizeOffers(rows: Offer[]) {
  const groups = rows.filter(r => r.ordinal === 1);
  const products = (a: Offer[]) => new Set(a.map(r => r.product_id)).size;
  const singles = groups.filter(r => r.category === "SINGLE");
  const currencies = [...new Set(rows.map(r => r.currency))].sort().map(currency => {
    const a = groups.filter(r => r.currency === currency);
    const stores = new Map<string, { comparisons: number; cheapest: number }>();
    for (const row of rows) {
      if (row.currency !== currency) continue;
      const score = stores.get(row.retailer_id) ?? { comparisons: 0, cheapest: 0 };
      score.comparisons++;
      if (row.item === row.low) score.cheapest++;
      stores.set(row.retailer_id, score);
    }
    return { currency, item: spreads(a,false), delivered: spreads(a,true),
      competitiveness: [...stores.values()].map(s => ({ ...s, lowestPct: percent(s.cheapest,s.comparisons) }))
        .sort((a,b) => b.comparisons-a.comparisons || b.cheapest-a.cheapest) };
  });
  return { groups: groups.length, competingProducts: products(groups),
    cards2: products(singles), cards3: products(singles.filter(r => r.stores >= 3)),
    cards5: products(singles.filter(r => r.stores >= 5)),
    maxStores: singles.reduce((n,r) => Math.max(n,r.stores),0), currencies };
}

type Category = { domain: string; game: string; category: string; items: number; variants: number;
  listings: number; retailers: number; available: number; matched: number; pending: number;
  graded: number; promo: number; graded_variants: number; graded_retailers: number };

export async function measure(db: PoolClient) {
  const meta = (await db.query(`SELECT current_setting('transaction_read_only') ro,
    current_setting('server_version_num') version, current_database() db, oid, now() measured
    FROM pg_database WHERE datname=current_database()`)).rows[0];
  if (meta?.ro !== "on") throw new Error("Read-only transaction required");
  const source = createHash("sha256").update(JSON.stringify([meta.db,meta.oid,
    new URL(process.env.DATABASE_URL!).hostname, new URL(process.env.DATABASE_URL!).port])).digest("hex").slice(0,16);
  const tables = (await db.query<{ name: string; bytes: number; indexes: number }>(
    `SELECT relname name, pg_table_size(relid)::float8 bytes, pg_indexes_size(relid)::float8 indexes
    FROM pg_stat_user_tables WHERE schemaname='public' ORDER BY relname`)).rows;
  const indexes = (await db.query<{ name: string; bytes: number; scans: number }>(
    `SELECT indexrelname name, pg_relation_size(indexrelid)::float8 bytes, idx_scan::float8 scans
    FROM pg_stat_user_indexes WHERE schemaname='public' ORDER BY indexrelname`)).rows;
  const metrics = { ...await counts(db,scale), ...await counts(db,inventory), ...await counts(db,events) };
  const platforms = (await db.query<{ platform: string; registered: number; inventory: number;
    completed: number; partial: number }>(catalogs)).rows;
  const offers = (await db.query<Offer>(compatible)).rows;
  const coverage = (await db.query<Category>(categories)).rows.map(c => {
    const groups = offers.filter(r => r.ordinal===1 && r.domain===c.domain && r.game===c.game && r.category===c.category);
    return { ...c, comparisons: groups.length, gradedGroups: groups.filter(r=>r.is_graded).length,
      promoGroups: groups.filter(r=>r.is_promo).length };
  });
  const segments = (await db.query<Pick<Category,'domain'|'game'|'category'|'items'|'variants'|'listings'|'retailers'|'available'|'matched'|'pending'>>(`SELECT
    coalesce(l.collectible_domain,'UNKNOWN') domain,coalesce(l.game,'UNKNOWN') game, tag category,
    count(distinct v.product_id)::int items,count(distinct v.variant_id)::int variants,
    count(*)::int listings,count(distinct l.retailer_id)::int retailers,
    count(*) filter(where l.is_active and l.latest_in_stock)::int available,
    count(*) filter(where l.match_status='MATCH')::int matched,
    count(*) filter(where l.match_status='PENDING')::int pending
    FROM listings l LEFT JOIN tcg_item_variants v ON v.variant_id=l.variant_id
    LEFT JOIN tcg_items i ON i.product_id=v.product_id
    CROSS JOIN (values ('GRADED'),('PROMO')) tags(tag)
    WHERE l.listing_domain='TCG' AND (tag='GRADED' AND l.is_graded OR tag='PROMO' AND i.is_promo)
    GROUP BY 1,2,3 ORDER BY 1,2,3`)).rows.map(c=>({...c, comparisons: offers.filter(r=>
      r.ordinal===1 && r.domain===c.domain && r.game===c.game &&
      (c.category==='GRADED'?r.is_graded:r.is_promo)).length}));
  const completed = platforms.reduce((n,p)=>n+p.completed,0);
  const partial = platforms.reduce((n,p)=>n+p.partial,0);
  return { source, measured: (meta.measured as Date).toISOString(), version: meta.version as string,
    metrics, completed, partial, platforms, segments, coverage, comparisons: summarizeOffers(offers), tables, indexes };
}

export async function collectDatabase() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL search_path = pg_catalog, public");
    await client.query("SET LOCAL statement_timeout = '90s'");
    return await measure(client);
  } finally {
    try { await client.query("ROLLBACK"); } finally { client.release(true); }
  }
}
