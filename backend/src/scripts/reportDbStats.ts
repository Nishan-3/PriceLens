import "dotenv/config";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  const { rows: summary } = await pool.query(`
    SELECT
      (SELECT count(*)::int FROM retailers) AS registered_retailers,
      (SELECT count(DISTINCT retailer_id)::int FROM listings WHERE listing_domain = 'TCG') AS ingested_retailers,
      (SELECT count(*)::int FROM retailers WHERE retailer_lifecycle_status = 'COMPLETED' OR id IN (SELECT retailer_id FROM catalog_scan_checkpoints WHERE scan_status = 'EXHAUSTED')) AS completed_catalogs,
      (SELECT count(*)::int FROM catalog_scan_checkpoints WHERE scan_status = 'CAPPED') AS capped_catalogs,
      (SELECT count(*)::int FROM catalog_scan_checkpoints WHERE scan_status IN ('INTERRUPTED', 'IN_PROGRESS')) AS interrupted_catalogs,
      (SELECT count(*)::int FROM retailers WHERE discovery_status = 'BLOCKED') AS blocked_retailers,
      (SELECT count(*)::int FROM retailers WHERE discovery_status = 'NEEDS_NEW_ADAPTER') AS adapter_required_retailers,
      (SELECT count(*)::int FROM retailers WHERE discovery_status = 'UNREACHABLE_OR_ERROR') AS unreachable_retailers,
      (SELECT count(*)::int FROM products WHERE product_type = 'TCG') AS tcg_product_rows,
      (SELECT count(*)::int FROM tcg_items) AS canonical_items,
      (SELECT count(*)::int FROM tcg_items WHERE product_category = 'SINGLE') AS canonical_singles,
      (SELECT count(*)::int FROM tcg_items WHERE product_category = 'SEALED') AS canonical_sealed,
      (SELECT count(*)::int FROM tcg_item_variants) AS canonical_variants,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG') AS total_listings,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND is_active = TRUE AND latest_in_stock = TRUE) AS available_listings,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND is_active = TRUE AND match_status = 'MATCH') AS matched_listings,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND is_active = TRUE AND match_status = 'PENDING') AS pending_listings,
      (SELECT count(*)::int FROM listings WHERE listing_domain = 'TCG' AND is_active = FALSE) AS excluded_listings,
      (SELECT count(*)::int FROM price_history) AS historical_observations,
      (SELECT count(*)::int FROM scrape_jobs WHERE status = 'SUCCEEDED') AS completed_scrape_jobs,
      (SELECT count(*)::int FROM catalog_scan_checkpoints) AS active_checkpoints,
      (SELECT count(*)::int FROM products p LEFT JOIN tcg_items ti ON ti.product_id = p.id WHERE p.product_type = 'TCG' AND ti.product_id IS NULL) AS unreferenced_products
  `);

  const { rows: byGame } = await pool.query(`
    WITH listing_stats AS (
      SELECT
        COALESCE(l.collectible_domain, 'TCG') AS domain,
        COALESCE(l.game, 'UNKNOWN') AS game,
        l.product_category AS category,
        count(DISTINCT l.retailer_id)::int AS retailers,
        count(*)::int AS listings,
        count(*) FILTER (WHERE l.is_active AND l.latest_in_stock = TRUE)::int AS in_stock,
        count(*) FILTER (WHERE l.is_active AND l.match_status = 'MATCH')::int AS matched,
        count(*) FILTER (WHERE l.is_active AND l.match_status = 'PENDING')::int AS pending
      FROM listings l
      WHERE l.listing_domain = 'TCG'
      GROUP BY 1, 2, 3
    ),
    item_stats AS (
      SELECT
        ti.collectible_domain AS domain,
        ti.game,
        ti.product_category AS category,
        count(DISTINCT ti.product_id)::int AS unique_products,
        count(DISTINCT tv.variant_id)::int AS unique_variants
      FROM tcg_items ti
      LEFT JOIN tcg_item_variants tv ON tv.product_id = ti.product_id
      GROUP BY 1, 2, 3
    ),
    cmp_stats AS (
      SELECT
        grp.domain,
        grp.game,
        grp.category,
        count(*)::int AS cross_retailer_comparisons
      FROM (
        SELECT
          COALESCE(l.collectible_domain, ti.collectible_domain) AS domain,
          COALESCE(l.game, ti.game) AS game,
          COALESCE(l.product_category, ti.product_category) AS category,
          l.variant_id,
          l.is_graded,
          CASE WHEN l.is_graded THEN NULL ELSE l.card_condition END AS eff_condition,
          CASE WHEN l.is_graded THEN l.grading_company ELSE NULL END AS eff_grading_company,
          CASE WHEN l.is_graded THEN lower(COALESCE(l.grade, '')) ELSE NULL END AS eff_grade,
          lower(COALESCE(l.edition, ti.edition, '')) AS eff_edition,
          lower(COALESCE(l.artwork_variant, '')) AS eff_artwork,
          lower(COALESCE(l.series, ti.series, '')) AS eff_series,
          lower(COALESCE(l.rarity, ti.rarity, '')) AS eff_rarity,
          ti.is_promo,
          ti.pack_count,
          ti.cards_per_pack,
          l.latest_currency
        FROM listings l
        JOIN retailers r ON r.id = l.retailer_id
        JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
        JOIN tcg_items ti ON ti.product_id = tv.product_id
        WHERE l.listing_domain = 'TCG'
          AND l.is_active = TRUE
          AND r.is_active = TRUE
          AND l.match_status = 'MATCH'
          AND l.latest_in_stock = TRUE
          AND l.latest_price_cents > 0
          AND COALESCE(l.available_quantity, 1) > 0
          AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()
          AND l.latest_currency <> 'UNKNOWN'
          AND COALESCE(l.language, tv.language) IS NOT NULL
          AND (
            (ti.product_category = 'SINGLE' AND ti.collector_number IS NOT NULL AND COALESCE(l.finish, tv.finish) IS NOT NULL AND (l.is_graded = TRUE OR l.card_condition IN ('NM','LP','MP','HP','DMG')))
            OR (ti.product_category = 'SEALED' AND l.card_condition = 'SEALED')
          )
        GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16
        HAVING count(DISTINCT l.retailer_id) >= 2
      ) grp
      GROUP BY 1, 2, 3
    )
    SELECT
      ls.domain,
      ls.game,
      ls.category,
      ls.retailers,
      COALESCE(its.unique_products, 0) AS unique_products,
      COALESCE(its.unique_variants, 0) AS unique_variants,
      ls.listings,
      ls.in_stock,
      ls.matched,
      ls.pending,
      COALESCE(cs.cross_retailer_comparisons, 0) AS comparisons
    FROM listing_stats ls
    LEFT JOIN item_stats its ON its.domain = ls.domain AND its.game = ls.game AND its.category = ls.category
    LEFT JOIN cmp_stats cs ON cs.domain = ls.domain AND cs.game = ls.game AND cs.category = ls.category
    ORDER BY ls.listings DESC, ls.domain, ls.game, ls.category
  `);

  const { rows: dupCheck } = await pool.query(`
    SELECT count(*)::int AS duplicate_offer_groups
    FROM (
      SELECT retailer_id, offer_key FROM listings GROUP BY retailer_id, offer_key HAVING count(*) > 1
    ) d
  `);

  console.log("=== PERMANENT DATABASE SUMMARY ===");
  console.log({ ...summary[0], duplicate_offer_groups: dupCheck[0]?.duplicate_offer_groups ?? 0 });
  console.log("\n=== COVERAGE BY FRANCHISE AND CATEGORY ===");
  console.table(byGame);
} finally {
  await pool.end();
}
