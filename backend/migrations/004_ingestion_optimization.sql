BEGIN;

-- 1. Cache verified platform discovery & conditional access metadata per retailer
--    so routine refreshes skip redundant discovery probes.
ALTER TABLE retailers
    ADD COLUMN discovery_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
        CHECK (discovery_status IN (
            'UNVERIFIED', 'SHOPIFY_INDEXABLE', 'BLOCKED', 'NEEDS_NEW_ADAPTER', 'UNREACHABLE_OR_ERROR'
        )),
    ADD COLUMN discovery_endpoint TEXT CHECK (discovery_endpoint ~* '^https?://'),
    ADD COLUMN discovery_currency VARCHAR(3) CHECK (discovery_currency ~ '^[A-Z]{3}$'),
    ADD COLUMN discovery_reason TEXT,
    ADD COLUMN discovery_checked_at TIMESTAMPTZ,
    ADD COLUMN preferred_page_size INTEGER CHECK (preferred_page_size BETWEEN 1 AND 250);

-- 2. Track per-listing freshness and latest observed snapshot separately from
--    price_history so unchanged refreshes update last_checked_at without duplicating
--    price_history rows, and enable scope-safe delisting after complete scans.
ALTER TABLE listings
    ADD COLUMN last_checked_at TIMESTAMPTZ,
    ADD COLUMN catalog_scope TEXT,
    ADD COLUMN last_scan_id BIGINT CHECK (last_scan_id IS NULL OR last_scan_id >= 1),
    ADD COLUMN latest_price_cents BIGINT CHECK (latest_price_cents BETWEEN 0 AND 9007199254740991),
    ADD COLUMN latest_shipping_cents BIGINT CHECK (latest_shipping_cents BETWEEN 0 AND 9007199254740991),
    ADD COLUMN latest_currency VARCHAR(7) CHECK (latest_currency IS NULL OR latest_currency ~ '^([A-Z]{3}|UNKNOWN)$'),
    ADD COLUMN latest_in_stock BOOLEAN;

CREATE INDEX idx_listings_retailer_scope_active
    ON listings (retailer_id, catalog_scope, last_scan_id)
    WHERE listing_domain = 'TCG' AND is_active = TRUE;

-- 3. Persist resumable catalog scan checkpoints atomically alongside offer batches.
CREATE TABLE catalog_scan_checkpoints (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    retailer_id BIGINT NOT NULL REFERENCES retailers(id) ON DELETE RESTRICT,
    catalog_url TEXT NOT NULL CHECK (catalog_url ~* '^https?://'),
    page_size INTEGER NOT NULL CHECK (page_size BETWEEN 1 AND 250),
    scan_generation BIGINT NOT NULL DEFAULT 1 CHECK (scan_generation >= 1),
    scan_status TEXT NOT NULL DEFAULT 'IN_PROGRESS'
        CHECK (scan_status IN ('IN_PROGRESS', 'EXHAUSTED', 'CAPPED', 'INTERRUPTED', 'BLOCKED', 'EMPTY')),
    next_page INTEGER NOT NULL DEFAULT 1 CHECK (next_page >= 1),
    next_cursor TEXT,
    resumed_mid_scan BOOLEAN NOT NULL DEFAULT FALSE,
    resume_start_page INTEGER CHECK (resume_start_page IS NULL OR resume_start_page >= 1),
    pages_fetched INTEGER NOT NULL DEFAULT 0 CHECK (pages_fetched >= 0),
    raw_products_seen INTEGER NOT NULL DEFAULT 0 CHECK (raw_products_seen >= 0),
    unique_offers_seen INTEGER NOT NULL DEFAULT 0 CHECK (unique_offers_seen >= 0),
    page_etags JSONB NOT NULL DEFAULT '{}'::jsonb,
    boundary_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_error TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_catalog_scan_retailer UNIQUE (retailer_id),
    CHECK (updated_at >= started_at)
);

COMMIT;
