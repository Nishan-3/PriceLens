import "dotenv/config";
import pg from "pg";

const limitArg = process.argv.indexOf("--limit");
const limit = limitArg !== -1 ? Math.min(100, Math.max(1, Number(process.argv[limitArg + 1] ?? 50))) : 50;
const requireSpread = process.argv.includes("--spread-only");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  const { rows } = await pool.query<{
    domain: string;
    game: string;
    product_category: string;
    product_id: string;
    card_name: string;
    set_label: string | null;
    collector_number: string | null;
    variant_id: string;
    language: string | null;
    finish: string | null;
    is_graded: boolean;
    card_condition: string | null;
    grading_company: string | null;
    grade: string | null;
    currency: string;
    retailer_count: number;
    min_price: number;
    max_price: number;
    offers: Array<{
      retailer: string;
      price_cents: number;
      shipping_cents: number | null;
      in_stock: boolean;
      url: string;
      observed_at: string;
    }>;
  }>(
    `WITH copies AS (
       SELECT l.*, jsonb_build_array(
         lower(COALESCE(l.edition, ti_ref.edition)), lower(l.artwork_variant),
         lower(COALESCE(l.series, ti_ref.series)), lower(COALESCE(l.rarity, ti_ref.rarity)),
         COALESCE(l.sport, ti_ref.sport), COALESCE(l.league, ti_ref.league),
         COALESCE(l.player_name, ti_ref.player_name), COALESCE(l.team, ti_ref.team),
         COALESCE(l.release_year, ti_ref.release_year), COALESCE(l.parallel_name, ti_ref.parallel_name),
         COALESCE(l.serial_numbered, ti_ref.serial_numbered),
         (l.is_rookie OR ti_ref.is_rookie), (l.is_autograph OR ti_ref.is_autograph),
         (l.is_memorabilia OR ti_ref.is_memorabilia)
       ) AS copy_key
       FROM listings l
       JOIN tcg_item_variants tv_ref ON tv_ref.variant_id = l.variant_id
       JOIN tcg_items ti_ref ON ti_ref.product_id = tv_ref.product_id
     ), eligible AS (
       SELECT
         COALESCE(l.collectible_domain, ti.collectible_domain) AS domain,
         l.copy_key || jsonb_build_array(ti.is_promo, ti.pack_count, ti.cards_per_pack) AS full_copy_key,
         ti.game,
         ti.product_category,
         ti.product_id,
         ti.name AS card_name,
         COALESCE(ti.set_name, ti.set_code) AS set_label,
         ti.collector_number,
         tv.variant_id,
         tv.language,
         tv.finish,
         l.is_graded,
         l.card_condition,
         l.grading_company,
         l.grade,
         l.latest_currency AS currency,
         r.name AS retailer_name,
         l.retailer_id,
         l.latest_price_cents AS price_cents,
         l.latest_shipping_cents AS shipping_cents,
         l.latest_in_stock AS in_stock,
         l.url,
         COALESCE(l.last_checked_at, l.last_seen_at) AS observed_at,
         ROW_NUMBER() OVER (
           PARTITION BY l.retailer_id, l.copy_key, ti.is_promo, ti.pack_count, ti.cards_per_pack, l.variant_id, l.is_graded, l.card_condition, l.grading_company, l.grade, l.latest_currency
           ORDER BY l.latest_price_cents ASC, l.id
         ) AS rn
       FROM copies l
       JOIN retailers r ON r.id = l.retailer_id
       JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
       JOIN tcg_items ti ON ti.product_id = tv.product_id
       WHERE l.listing_domain = 'TCG'
         AND l.is_active AND r.is_active
         AND l.latest_price_cents > 0 AND COALESCE(l.available_quantity, 1) > 0
         AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
         AND l.game = ti.game AND l.product_category = ti.product_category
         AND l.collectible_domain = ti.collectible_domain
         AND l.match_status = 'MATCH'
         AND l.latest_in_stock = TRUE
         AND l.latest_currency <> 'UNKNOWN'
         AND tv.language IS NOT NULL
         AND (
           (ti.product_category = 'SINGLE' AND ti.collector_number IS NOT NULL AND tv.finish IS NOT NULL AND (l.is_graded = TRUE OR l.card_condition IN ('NM','LP','MP','HP','DMG')))
           OR
           (ti.product_category = 'SEALED' AND l.card_condition = 'SEALED')
         )
     ),
     dedup AS (
       SELECT * FROM eligible WHERE rn = 1
     ),
     ranked_groups AS (
       SELECT
         domain, game, product_category, product_id, card_name, set_label, collector_number,
         variant_id, language, finish, is_graded, card_condition, grading_company, grade, currency,
         count(DISTINCT retailer_id)::int AS retailer_count,
         min(price_cents)::float8 AS min_price,
         max(price_cents)::float8 AS max_price,
         ROW_NUMBER() OVER (
           PARTITION BY game
           ORDER BY count(DISTINCT retailer_id) DESC, (max(price_cents) - min(price_cents)) DESC, min(price_cents) ASC
         ) AS game_rank,
         json_agg(
           json_build_object(
             'retailer', retailer_name,
             'price_cents', price_cents,
             'shipping_cents', shipping_cents,
             'in_stock', in_stock,
             'url', url,
             'observed_at', observed_at
           )
           ORDER BY price_cents ASC, retailer_name ASC
         ) AS offers
       FROM dedup
       GROUP BY full_copy_key, domain, game, product_category, product_id, card_name, set_label, collector_number,
                variant_id, language, finish, is_graded, card_condition, grading_company, grade, currency
       HAVING count(DISTINCT retailer_id) >= 2${requireSpread ? " AND max(price_cents) > min(price_cents)" : ""}
     )
     SELECT
       domain, game, product_category, product_id, card_name, set_label, collector_number,
       variant_id, language, finish, is_graded, card_condition, grading_company, grade, currency,
       retailer_count, min_price, max_price, offers
     FROM ranked_groups
     ORDER BY game_rank ASC, retailer_count DESC, (max_price - min_price) DESC
     LIMIT $1::int`,
    [limit],
  );

  console.log(`=== PERSISTENT CROSS-RETAILER COMPARISONS (${rows.length} VERIFIED) ===`);
  for (let i = 0; i < rows.length; i++) {
    const g = rows[i]!;
    const spread = g.max_price - g.min_price;
    const pctSavings = Number(((spread / g.max_price) * 100).toFixed(1));
    const copyDesc = g.is_graded ? `${g.grading_company} ${g.grade}` : g.card_condition;
    const printDesc = g.collector_number ? `#${g.collector_number}` : "SEALED";
    console.log(
      `\n[${i + 1}] ${g.game} (${g.domain}) | ${g.card_name} | ${g.set_label ?? "Unknown Set"} | ${printDesc} | ${g.language ?? "?"} | ${g.finish ?? "N/A"} | ${copyDesc} | Retailers=${g.retailer_count} | ItemSpread=$${(spread / 100).toFixed(2)} (${pctSavings}% vs highest item price)`,
    );
    for (const o of g.offers) {
      const ship = o.shipping_cents === null ? "Unknown" : `$${(o.shipping_cents / 100).toFixed(2)}`;
      console.log(
        `    - ${o.retailer}: $${(o.price_cents / 100).toFixed(2)} ${g.currency} | shipping=${ship} | inStock=${o.in_stock} | observed=${o.observed_at} | ${o.url}`,
      );
    }
  }
} finally {
  await pool.end();
}
