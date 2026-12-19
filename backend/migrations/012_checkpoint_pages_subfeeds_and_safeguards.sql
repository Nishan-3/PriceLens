BEGIN;

-- Phase 7: Normalize per-page checkpoint validators/offer keys out of single-row JSONB blobs
-- to eliminate O(N^2) TOAST rewrite amplification during paginated catalog scans.
CREATE TABLE IF NOT EXISTS catalog_checkpoint_pages (
    retailer_id BIGINT NOT NULL REFERENCES retailers(id) ON DELETE CASCADE,
    catalog_url TEXT NOT NULL CHECK (catalog_url ~* '^https?://'),
    page_key TEXT NOT NULL CHECK (btrim(page_key) <> ''),
    etag TEXT,
    last_modified TEXT,
    is_last_page BOOLEAN NOT NULL DEFAULT FALSE,
    next_cursor TEXT,
    offer_keys TEXT[] NOT NULL DEFAULT '{}'::text[],
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (retailer_id, catalog_url, page_key)
);

-- Backfill existing checkpoint page_etags into catalog_checkpoint_pages.
INSERT INTO catalog_checkpoint_pages (
    retailer_id,
    catalog_url,
    page_key,
    etag,
    last_modified,
    is_last_page,
    next_cursor,
    offer_keys,
    updated_at
)
SELECT
    c.retailer_id,
    c.catalog_url,
    e.key AS page_key,
    NULLIF(e.value->>'etag', ''),
    NULLIF(e.value->>'lastModified', ''),
    COALESCE((e.value->>'isLastPage')::boolean, FALSE),
    NULLIF(e.value->>'nextCursor', ''),
    COALESCE(
        ARRAY(SELECT jsonb_array_elements_text(e.value->'offerKeys')),
        '{}'::text[]
    ),
    c.updated_at
FROM catalog_scan_checkpoints c
CROSS JOIN LATERAL jsonb_each(c.page_etags) AS e(key, value)
WHERE jsonb_typeof(c.page_etags) = 'object'
  AND c.page_etags <> '{}'::jsonb
ON CONFLICT (retailer_id, catalog_url, page_key) DO UPDATE SET
    etag = EXCLUDED.etag,
    last_modified = EXCLUDED.last_modified,
    is_last_page = EXCLUDED.is_last_page,
    next_cursor = EXCLUDED.next_cursor,
    offer_keys = EXCLUDED.offer_keys,
    updated_at = GREATEST(catalog_checkpoint_pages.updated_at, EXCLUDED.updated_at);

-- Compact page_etags JSONB on catalog_scan_checkpoints once safely migrated.
UPDATE catalog_scan_checkpoints
SET page_etags = '{}'::jsonb
WHERE page_etags <> '{}'::jsonb;

-- Phase 5: Independent discovery checkpoints for Shopify collection sub-feeds and multi-feed catalogs.
CREATE TABLE IF NOT EXISTS catalog_subfeed_checkpoints (
    id BIGSERIAL PRIMARY KEY,
    retailer_id BIGINT NOT NULL REFERENCES retailers(id) ON DELETE CASCADE,
    endpoint_url TEXT NOT NULL CHECK (endpoint_url ~* '^https?://'),
    collection_handle TEXT,
    collection_title TEXT,
    reported_products_count INTEGER CHECK (reported_products_count IS NULL OR reported_products_count >= 0),
    fits_under_25k_limit BOOLEAN NOT NULL DEFAULT TRUE,
    scan_generation BIGINT NOT NULL DEFAULT 1 CHECK (scan_generation >= 1),
    scan_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
        scan_status IN ('PENDING', 'IN_PROGRESS', 'EXHAUSTED', 'CAPPED', 'INTERRUPTED', 'BLOCKED', 'EMPTY')
    ),
    next_page INTEGER NOT NULL DEFAULT 1 CHECK (next_page >= 1),
    page_size INTEGER NOT NULL DEFAULT 250 CHECK (page_size BETWEEN 1 AND 250),
    next_cursor TEXT,
    pages_fetched INTEGER NOT NULL DEFAULT 0 CHECK (pages_fetched >= 0),
    raw_products_seen INTEGER NOT NULL DEFAULT 0 CHECK (raw_products_seen >= 0),
    unique_offers_seen INTEGER NOT NULL DEFAULT 0 CHECK (unique_offers_seen >= 0),
    boundary_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_error TEXT,
    last_synced_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_catalog_subfeed_retailer_endpoint UNIQUE (retailer_id, endpoint_url)
);

CREATE INDEX IF NOT EXISTS idx_catalog_subfeed_due
    ON catalog_subfeed_checkpoints (retailer_id, scan_status, last_synced_at ASC NULLS FIRST, id ASC);

-- Phase 10: Prevent duplicate retailer registration across www/non-www and http/https variants.
CREATE UNIQUE INDEX IF NOT EXISTS uq_retailers_normalized_domain
    ON retailers (regexp_replace(lower(base_url), '^https?://(www\.)?([^/]+).*$', '\2'))
    WHERE base_url IS NOT NULL;

-- Phase 9: Pre-aggregated per-product US market rollup maintained via statement-level triggers
-- so search, stats, and suggestions avoid repeated 2.6M-row scans while preserving live transactional accuracy.
CREATE TABLE IF NOT EXISTS tcg_item_market_rollups (
    product_id BIGINT PRIMARY KEY REFERENCES tcg_items(product_id) ON DELETE CASCADE,
    us_variant_count INTEGER NOT NULL DEFAULT 0,
    us_active_offer_count INTEGER NOT NULL DEFAULT 0,
    us_latest_in_stock_checked_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tcg_item_market_rollups_fresh
    ON tcg_item_market_rollups (us_latest_in_stock_checked_at DESC NULLS LAST, product_id);

INSERT INTO tcg_item_market_rollups (
    product_id,
    us_variant_count,
    us_active_offer_count,
    us_latest_in_stock_checked_at,
    updated_at
)
SELECT
    tv.product_id,
    count(DISTINCT tv.variant_id)::int AS us_variant_count,
    count(l.id)::int AS us_active_offer_count,
    max(l.last_checked_at) FILTER (
        WHERE l.latest_in_stock = TRUE
          AND l.latest_price_cents > 0
          AND COALESCE(l.available_quantity, 1) > 0
          AND l.last_checked_at IS NOT NULL
    ) AS us_latest_in_stock_checked_at,
    now()
FROM tcg_item_variants tv
JOIN listings l ON l.variant_id = tv.variant_id
JOIN retailers r ON r.id = l.retailer_id
WHERE l.listing_domain = 'TCG'
  AND l.is_active = TRUE
  AND l.match_status = 'MATCH'
  AND l.latest_currency = 'USD'
  AND r.is_active = TRUE
  AND r.country_code = 'US'
GROUP BY tv.product_id
ON CONFLICT (product_id) DO UPDATE SET
    us_variant_count = EXCLUDED.us_variant_count,
    us_active_offer_count = EXCLUDED.us_active_offer_count,
    us_latest_in_stock_checked_at = EXCLUDED.us_latest_in_stock_checked_at,
    updated_at = EXCLUDED.updated_at;

CREATE OR REPLACE FUNCTION refresh_tcg_item_market_rollups_for_products(p_product_ids BIGINT[])
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    IF p_product_ids IS NULL OR cardinality(p_product_ids) = 0 THEN
        RETURN;
    END IF;

    WITH target_products AS (
        SELECT DISTINCT pid AS product_id
        FROM unnest(p_product_ids) AS pid
        WHERE pid IS NOT NULL
    ),
    recomputed AS (
        SELECT
            tp.product_id,
            count(DISTINCT tv.variant_id) FILTER (WHERE l.id IS NOT NULL)::int AS us_variant_count,
            count(l.id)::int AS us_active_offer_count,
            max(l.last_checked_at) FILTER (
                WHERE l.latest_in_stock = TRUE
                  AND l.latest_price_cents > 0
                  AND COALESCE(l.available_quantity, 1) > 0
                  AND l.last_checked_at IS NOT NULL
            ) AS us_latest_in_stock_checked_at
        FROM target_products tp
        LEFT JOIN tcg_item_variants tv ON tv.product_id = tp.product_id
        LEFT JOIN (
            listings l
            JOIN retailers r
              ON r.id = l.retailer_id
             AND r.is_active = TRUE
             AND r.country_code = 'US'
        ) ON l.variant_id = tv.variant_id
         AND l.listing_domain = 'TCG'
         AND l.is_active = TRUE
         AND l.match_status = 'MATCH'
         AND l.latest_currency = 'USD'
        GROUP BY tp.product_id
    ),
    upserted AS (
        INSERT INTO tcg_item_market_rollups (
            product_id, us_variant_count, us_active_offer_count, us_latest_in_stock_checked_at, updated_at
        )
        SELECT product_id, us_variant_count, us_active_offer_count, us_latest_in_stock_checked_at, clock_timestamp()
        FROM recomputed
        WHERE us_active_offer_count > 0
        ON CONFLICT (product_id) DO UPDATE SET
            us_variant_count = EXCLUDED.us_variant_count,
            us_active_offer_count = EXCLUDED.us_active_offer_count,
            us_latest_in_stock_checked_at = EXCLUDED.us_latest_in_stock_checked_at,
            updated_at = EXCLUDED.updated_at
    )
    DELETE FROM tcg_item_market_rollups m
    USING recomputed rec
    WHERE m.product_id = rec.product_id
      AND rec.us_active_offer_count = 0;
END;
$$;

CREATE OR REPLACE FUNCTION trg_listings_rollup_ins() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE v_pids BIGINT[];
BEGIN
    SELECT array_agg(DISTINCT tv.product_id) INTO v_pids
    FROM new_rows nr
    JOIN tcg_item_variants tv ON tv.variant_id = nr.variant_id
    WHERE nr.variant_id IS NOT NULL;
    PERFORM refresh_tcg_item_market_rollups_for_products(v_pids);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION trg_listings_rollup_upd() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE v_pids BIGINT[];
BEGIN
    SELECT array_agg(DISTINCT tv.product_id) INTO v_pids
    FROM (
        SELECT variant_id FROM new_rows WHERE variant_id IS NOT NULL
        UNION
        SELECT variant_id FROM old_rows WHERE variant_id IS NOT NULL
    ) v
    JOIN tcg_item_variants tv ON tv.variant_id = v.variant_id;
    PERFORM refresh_tcg_item_market_rollups_for_products(v_pids);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION trg_listings_rollup_del() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE v_pids BIGINT[];
BEGIN
    SELECT array_agg(DISTINCT tv.product_id) INTO v_pids
    FROM old_rows o
    JOIN tcg_item_variants tv ON tv.variant_id = o.variant_id
    WHERE o.variant_id IS NOT NULL;
    PERFORM refresh_tcg_item_market_rollups_for_products(v_pids);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION trg_retailers_rollup_upd() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE v_pids BIGINT[];
BEGIN
    SELECT array_agg(DISTINCT tv.product_id) INTO v_pids
    FROM (
        SELECT nr.id FROM new_rows nr
        JOIN old_rows o ON o.id = nr.id
        WHERE nr.is_active IS DISTINCT FROM o.is_active
           OR nr.country_code IS DISTINCT FROM o.country_code
    ) chg
    JOIN listings l ON l.retailer_id = chg.id AND l.variant_id IS NOT NULL
    JOIN tcg_item_variants tv ON tv.variant_id = l.variant_id;
    PERFORM refresh_tcg_item_market_rollups_for_products(v_pids);
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_listings_rollup_after_ins ON listings;
CREATE TRIGGER trg_listings_rollup_after_ins
    AFTER INSERT ON listings
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION trg_listings_rollup_ins();

DROP TRIGGER IF EXISTS trg_listings_rollup_after_upd ON listings;
CREATE TRIGGER trg_listings_rollup_after_upd
    AFTER UPDATE ON listings
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION trg_listings_rollup_upd();

DROP TRIGGER IF EXISTS trg_listings_rollup_after_del ON listings;
CREATE TRIGGER trg_listings_rollup_after_del
    AFTER DELETE ON listings
    REFERENCING OLD TABLE AS old_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION trg_listings_rollup_del();

DROP TRIGGER IF EXISTS trg_retailers_rollup_after_upd ON retailers;
CREATE TRIGGER trg_retailers_rollup_after_upd
    AFTER UPDATE ON retailers
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION trg_retailers_rollup_upd();

-- Covering partial index for US matched listings (fast stats & rollup refreshes).
CREATE INDEX IF NOT EXISTS idx_listings_us_usd_active_match
    ON listings (retailer_id, variant_id)
    INCLUDE (latest_in_stock, latest_price_cents, available_quantity, last_checked_at)
    WHERE listing_domain = 'TCG'
      AND is_active = TRUE
      AND match_status = 'MATCH'
      AND latest_currency = 'USD';

-- Compact partial covering index ordered by freshness for in-stock search sorts & stats.
CREATE INDEX IF NOT EXISTS idx_listings_us_usd_in_stock_checked
    ON listings (last_checked_at DESC, variant_id, retailer_id, latest_price_cents)
    WHERE listing_domain = 'TCG'
      AND is_active = TRUE
      AND match_status = 'MATCH'
      AND latest_currency = 'USD'
      AND latest_in_stock = TRUE
      AND latest_price_cents > 0
      AND COALESCE(available_quantity, 1) > 0
      AND last_checked_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tcg_items_lower_name_sort
    ON tcg_items (lower(name) ASC, name ASC, product_id ASC);

COMMIT;
