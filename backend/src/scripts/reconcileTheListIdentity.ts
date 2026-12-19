import "dotenv/config";
import pg from "pg";

const args = process.argv.slice(2);
if (args.includes("--execute")) throw new Error("The List reconciliation only reports candidates");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: "-c default_transaction_read_only=on" });

try {
  const { rows: anomalySummary } = await pool.query<{
    code_kind: string;
    item_count: number;
    collides_with_plst: number;
    items_with_active_listings: number;
  }>(`
    SELECT
      CASE
        WHEN ti.normalized_set_code IN ('list', 'plist') THEN ti.normalized_set_code
        ELSE 'original_set_code'
      END AS code_kind,
      COUNT(*)::int AS item_count,
      COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM tcg_items other
        WHERE other.product_category = 'SINGLE'
          AND other.game = ti.game
          AND other.normalized_set_code = 'plst'
          AND other.normalized_collector_number = ti.normalized_collector_number
          AND other.normalized_name = ti.normalized_name
          AND other.product_id <> ti.product_id
      ))::int AS collides_with_plst,
      COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM tcg_item_variants tv
        JOIN listings l ON l.variant_id = tv.variant_id
        WHERE tv.product_id = ti.product_id AND l.is_active = TRUE
      ))::int AS items_with_active_listings
    FROM tcg_items ti
    WHERE ti.normalized_set_name = 'the list'
      AND COALESCE(ti.normalized_set_code, '') <> 'plst'
    GROUP BY 1
    ORDER BY 1
  `);

  const { rows: crossSetMismatches } = await pool.query<{
    direction: string;
    listing_count: number;
  }>(`
    SELECT
      CASE
        WHEN lower(l.set_name) = 'the list' THEN 'list_listing_on_original_item'
        ELSE 'original_listing_on_list_item'
      END AS direction,
      COUNT(*)::int AS listing_count
    FROM listings l
    JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id
    JOIN tcg_items ti ON ti.product_id = tv.product_id
    WHERE l.listing_domain = 'TCG'
      AND l.is_active = TRUE
      AND l.match_status = 'MATCH'
      AND l.set_name IS NOT NULL
      AND ti.set_name IS NOT NULL
      AND lower(l.set_name) <> lower(ti.set_name)
      AND (lower(l.set_name) = 'the list' OR lower(ti.set_name) = 'the list')
    GROUP BY 1
    ORDER BY 1
  `);

  console.log(JSON.stringify({ dryRun: true, anomalySummary, crossSetMismatches }, null, 2));
} finally {
  await pool.end();
}
