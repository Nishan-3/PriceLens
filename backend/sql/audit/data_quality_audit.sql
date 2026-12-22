-- P2 data-quality audit (read-only; every statement is a SELECT).

-- 1. Listing validity summary
SELECT count(*) AS total, count(*) FILTER (WHERE is_active) AS active,
       count(*) FILTER (WHERE is_active AND latest_currency = 'USD') AS active_usd,
       count(*) FILTER (WHERE match_status <> 'MATCH') AS unmatched,
       count(*) FILTER (WHERE latest_price_cents IS NULL OR latest_price_cents <= 0) AS non_positive_price,
       count(*) FILTER (WHERE (latest_price_cents IS NULL OR latest_price_cents <= 0) AND is_active) AS non_positive_price_active,
       count(*) FILTER (WHERE url !~ '^https?://[^/\s]+') AS invalid_url,
       count(*) FILTER (WHERE last_checked_at > now() + interval '5 minutes' OR first_seen_at > last_seen_at) AS invalid_timestamps
FROM listings;

-- 2. Match status by category
SELECT match_status, product_category, count(*) FROM listings GROUP BY 1, 2 ORDER BY 3 DESC;

-- 3. Implausible prices: active USD offers >= $10,000 compared with the median of other stores' prices for the same variant
WITH hi AS (
  SELECT l.id, l.variant_id, l.latest_price_cents AS p, l.latest_in_stock AS s
  FROM listings l JOIN retailers r ON r.id = l.retailer_id
  WHERE l.is_active AND l.latest_currency = 'USD' AND r.country_code = 'US' AND l.latest_price_cents >= 1000000 AND l.variant_id IS NOT NULL),
med AS (
  SELECT h.id, h.p, h.s,
         (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY l2.latest_price_cents) FROM listings l2
          WHERE l2.variant_id = h.variant_id AND l2.id <> h.id AND l2.is_active AND l2.latest_currency = 'USD' AND l2.latest_price_cents > 0) AS m
  FROM hi h)
SELECT count(*) AS matched_ge_10k, count(*) FILTER (WHERE s) AS in_stock, count(m) AS with_peer_price,
       count(*) FILTER (WHERE m IS NOT NULL AND p > 50 * m) AS over_50x_peer_median,
       count(*) FILTER (WHERE m IS NOT NULL AND p <= 5 * m) AS within_5x_peer_median
FROM med;

-- 4. Duplicates and orphans
SELECT 'duplicate retailer domains' AS check_name, count(*) FROM (
  SELECT regexp_replace(lower(base_url), '^https?://(www\.)?|/.*$', '', 'g') FROM retailers GROUP BY 1 HAVING count(*) > 1) x
UNION ALL SELECT 'duplicate retailer names', count(*) FROM (SELECT lower(name) FROM retailers GROUP BY 1 HAVING count(*) > 1) x
UNION ALL SELECT 'retailer+external_offer_id with >1 offer_key', count(*) FROM (
  SELECT retailer_id, external_offer_id FROM listings WHERE external_offer_id IS NOT NULL GROUP BY 1, 2 HAVING count(DISTINCT offer_key) > 1) x
UNION ALL SELECT 'price_history rows without listing', count(*) FROM price_history ph WHERE NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = ph.listing_id)
UNION ALL SELECT 'listings with missing variant', count(*) FROM listings l WHERE l.variant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.id = l.variant_id)
UNION ALL SELECT 'MATCH listings without variant', count(*) FROM listings WHERE match_status = 'MATCH' AND variant_id IS NULL
UNION ALL SELECT 'tcg_items without any listing', count(*) FROM tcg_items t WHERE NOT EXISTS (
  SELECT 1 FROM tcg_item_variants v JOIN listings l ON l.variant_id = v.variant_id WHERE v.product_id = t.product_id)
UNION ALL SELECT 'TCG products without tcg_items row', count(*) FROM products p WHERE p.product_type = 'TCG' AND NOT EXISTS (SELECT 1 FROM tcg_items t WHERE t.product_id = p.id);

-- 5. Exact identification of orphan canonical products (cleanup candidates; needs approval to act on)
SELECT p.id, p.name, p.created_at,
       (SELECT count(*) FROM product_variants v WHERE v.product_id = p.id) AS variants
FROM products p
WHERE p.product_type = 'TCG' AND NOT EXISTS (SELECT 1 FROM tcg_items t WHERE t.product_id = p.id)
ORDER BY p.id;
