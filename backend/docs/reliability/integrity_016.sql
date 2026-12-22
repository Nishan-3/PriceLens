-- Integrity snapshot for the 016 rollout. Read-only. Run before and after every live step and diff
-- the output (psql -X -At -F= -f docs/reliability/integrity_016.sql). Requires migration 016.
\pset footer off
SELECT 'listings' k, count(*)::text v FROM listings
UNION ALL SELECT 'listings_active', count(*) FILTER (WHERE is_active)::text FROM listings
UNION ALL SELECT 'price_history', count(*)::text FROM price_history
UNION ALL SELECT 'price_history_sum', sum(price_cents)::text FROM price_history
UNION ALL SELECT 'dup_offer_keys', count(*)::text FROM (SELECT 1 FROM listings GROUP BY retailer_id, offer_key HAVING count(*)>1) d
UNION ALL SELECT 'orphan_history', count(*)::text FROM price_history ph WHERE NOT EXISTS (SELECT 1 FROM listings l WHERE l.id=ph.listing_id)
UNION ALL SELECT 'active_invalid_price', count(*)::text FROM listings WHERE is_active AND (latest_price_cents IS NULL OR latest_price_cents <= 0)
UNION ALL SELECT 'active_registered_placeholder', count(*)::text FROM listings l WHERE l.is_active AND EXISTS (SELECT 1 FROM retailer_price_placeholders p WHERE p.retailer_id=l.retailer_id AND p.currency=l.latest_currency AND p.price_cents=l.latest_price_cents)
UNION ALL SELECT 'rollup_drift', count(*)::text FROM (
  SELECT t.product_id, coalesce(m.us_active_offer_count,0) a, coalesce(x.n,0) e
  FROM tcg_items t LEFT JOIN tcg_item_market_rollups m ON m.product_id=t.product_id
  LEFT JOIN (SELECT v.product_id, count(*)::int n FROM listings l JOIN retailers r ON r.id=l.retailer_id
             JOIN tcg_item_variants v ON v.variant_id=l.variant_id
             WHERE r.country_code='US' AND r.is_active AND l.is_active AND l.match_status='MATCH'
               AND l.latest_currency='USD' AND l.listing_domain='TCG' GROUP BY v.product_id) x ON x.product_id=t.product_id
  WHERE coalesce(m.us_active_offer_count,0) <> coalesce(x.n,0)) d;
