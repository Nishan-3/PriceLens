BEGIN;

-- 1. Expand retailers platform & lifecycle status tracking without losing existing values.
ALTER TABLE retailers
    DROP CONSTRAINT retailers_platform_check,
    ADD CONSTRAINT retailers_platform_check CHECK (
        platform IN (
            'SHOPIFY', 'BIGCOMMERCE', 'WOOCOMMERCE', 'CRYSTALCOMMERCE',
            'JSON_LD_SITEMAP', 'NEXTJS_CUSTOM', 'WIX', 'SQUARESPACE', 'CUSTOM', 'UNKNOWN'
        )
    ),
    ADD COLUMN retailer_lifecycle_status TEXT NOT NULL DEFAULT 'UNDISCOVERED'
        CHECK (retailer_lifecycle_status IN (
            'UNDISCOVERED', 'DISCOVERED', 'READY', 'INGESTING', 'PARTIAL',
            'COMPLETED', 'REFRESH_REQUIRED', 'RATE_LIMITED',
            'TEMPORARILY_UNAVAILABLE', 'REQUIRES_ADAPTER',
            'REQUIRES_AUTHORIZED_ACCESS', 'UNSUPPORTED', 'FAILED'
        )),
    ADD COLUMN adapter_family TEXT;

UPDATE retailers
SET retailer_lifecycle_status = CASE
    WHEN discovery_status = 'BLOCKED' THEN 'REQUIRES_AUTHORIZED_ACCESS'
    WHEN discovery_status = 'NEEDS_NEW_ADAPTER' THEN 'REQUIRES_ADAPTER'
    WHEN discovery_status = 'UNREACHABLE_OR_ERROR' THEN 'TEMPORARILY_UNAVAILABLE'
    WHEN discovery_status = 'SHOPIFY_INDEXABLE' THEN 'DISCOVERED'
    ELSE 'UNDISCOVERED'
END
WHERE retailer_lifecycle_status = 'UNDISCOVERED';

-- 2. Broaden tcg_items and listings from fixed 11 TCG names to universal
--    trading cards (all TCGs + Sports Cards + Non-Sports Collectibles).
ALTER TABLE tcg_items
    DROP CONSTRAINT tcg_items_game_check,
    ADD CONSTRAINT tcg_items_game_check CHECK (game ~ '^[A-Z0-9_]+$' AND game <> 'UNKNOWN'),
    ADD COLUMN collectible_domain TEXT NOT NULL DEFAULT 'TCG'
        CHECK (collectible_domain IN ('TCG', 'SPORTS', 'NON_SPORTS')),
    ADD COLUMN series TEXT,
    ADD COLUMN edition TEXT,
    ADD COLUMN artwork_variant TEXT,
    ADD COLUMN is_promo BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN sport TEXT,
    ADD COLUMN league TEXT,
    ADD COLUMN player_name TEXT,
    ADD COLUMN team TEXT,
    ADD COLUMN release_year INTEGER CHECK (release_year IS NULL OR release_year BETWEEN 1850 AND 2100),
    ADD COLUMN parallel_name TEXT,
    ADD COLUMN serial_numbered TEXT,
    ADD COLUMN is_rookie BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN is_autograph BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN is_memorabilia BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN pack_count INTEGER CHECK (pack_count IS NULL OR pack_count > 0),
    ADD COLUMN cards_per_pack INTEGER CHECK (cards_per_pack IS NULL OR cards_per_pack > 0);

ALTER TABLE listings
    DROP CONSTRAINT listings_game_check,
    ADD CONSTRAINT listings_game_check CHECK (
        game IS NULL OR (game ~ '^[A-Z0-9_]+$')
    ),
    ADD COLUMN collectible_domain TEXT
        CHECK (collectible_domain IS NULL OR collectible_domain IN ('TCG', 'SPORTS', 'NON_SPORTS')),
    ADD COLUMN series TEXT,
    ADD COLUMN edition TEXT,
    ADD COLUMN rarity TEXT,
    ADD COLUMN artwork_variant TEXT,
    ADD COLUMN cert_number TEXT,
    ADD COLUMN barcode TEXT,
    ADD COLUMN available_quantity INTEGER CHECK (available_quantity IS NULL OR available_quantity >= 0),
    ADD COLUMN sport TEXT,
    ADD COLUMN league TEXT,
    ADD COLUMN player_name TEXT,
    ADD COLUMN team TEXT,
    ADD COLUMN release_year INTEGER CHECK (release_year IS NULL OR release_year BETWEEN 1850 AND 2100),
    ADD COLUMN parallel_name TEXT,
    ADD COLUMN serial_numbered TEXT,
    ADD COLUMN is_rookie BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN is_autograph BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN is_memorabilia BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE listings
SET collectible_domain = 'TCG'
WHERE listing_domain = 'TCG'
  AND collectible_domain IS NULL;

-- 3. Search-readiness & comparison indexes (safe partial/composite indexes).
CREATE INDEX idx_tcg_items_domain_game_num
    ON tcg_items (collectible_domain, game, normalized_collector_number);

CREATE INDEX idx_tcg_items_player
    ON tcg_items (lower(player_name))
    WHERE player_name IS NOT NULL;

CREATE INDEX idx_listings_search_active_match
    ON listings (game, product_category, variant_id, latest_in_stock, latest_currency, latest_price_cents)
    WHERE listing_domain = 'TCG' AND is_active = TRUE AND match_status = 'MATCH';

CREATE INDEX idx_listings_pending_queue
    ON listings (retailer_id, game, product_category, last_checked_at DESC)
    WHERE listing_domain = 'TCG' AND is_active = TRUE AND match_status = 'PENDING';

COMMIT;
