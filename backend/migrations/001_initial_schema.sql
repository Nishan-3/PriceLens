BEGIN;

CREATE TABLE products (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    brand TEXT NOT NULL CHECK (btrim(brand) <> ''),
    model TEXT NOT NULL CHECK (btrim(model) <> ''),
    normalized_brand TEXT NOT NULL CHECK (btrim(normalized_brand) <> ''),
    normalized_model TEXT NOT NULL CHECK (btrim(normalized_model) <> ''),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_products_identity UNIQUE (normalized_brand, normalized_model),
    CHECK (updated_at >= created_at)
);

CREATE INDEX idx_products_model ON products (normalized_model);

CREATE TABLE product_variants (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    color TEXT NOT NULL CHECK (btrim(color) <> ''),
    normalized_color TEXT NOT NULL CHECK (btrim(normalized_color) <> ''),
    image_url TEXT CHECK (image_url ~* '^https?://'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_product_variants_identity UNIQUE (product_id, normalized_color),
    CHECK (updated_at >= created_at)
);

CREATE TABLE retailers (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    base_url TEXT CHECK (base_url ~* '^https?://'),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_retailers_slug UNIQUE (slug),
    CHECK (updated_at >= created_at)
);

CREATE TABLE listings (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    retailer_id BIGINT NOT NULL REFERENCES retailers(id) ON DELETE RESTRICT,
    variant_id BIGINT REFERENCES product_variants(id) ON DELETE RESTRICT,
    offer_key TEXT NOT NULL CHECK (btrim(offer_key) <> ''),
    title TEXT NOT NULL CHECK (btrim(title) <> ''),
    brand TEXT CHECK (btrim(brand) <> ''),
    model TEXT CHECK (btrim(model) <> ''),
    color TEXT CHECK (btrim(color) <> ''),
    condition TEXT NOT NULL DEFAULT 'UNKNOWN'
        CHECK (condition IN ('NEW', 'USED', 'REFURBISHED', 'UNKNOWN')),
    url TEXT NOT NULL CHECK (url ~* '^https?://'),
    image_url TEXT CHECK (image_url ~* '^https?://'),
    match_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (match_status IN ('PENDING', 'MATCH', 'NO_MATCH', 'UNCERTAIN')),
    reference_listing_id BIGINT REFERENCES listings(id) ON DELETE RESTRICT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    first_seen_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_listings_retailer_offer UNIQUE (retailer_id, offer_key),
    CONSTRAINT uq_listings_id_retailer UNIQUE (id, retailer_id),
    CHECK (reference_listing_id <> id),
    CHECK ((match_status = 'MATCH') = (variant_id IS NOT NULL)),
    CHECK (match_status <> 'PENDING' OR reference_listing_id IS NULL),
    CHECK (match_status NOT IN ('NO_MATCH', 'UNCERTAIN') OR reference_listing_id IS NOT NULL),
    CHECK (match_status <> 'MATCH' OR (
        brand IS NOT NULL AND model IS NOT NULL AND color IS NOT NULL
        AND condition <> 'UNKNOWN'
    )),
    CHECK (last_seen_at >= first_seen_at),
    CHECK (updated_at >= created_at)
);

CREATE INDEX idx_listings_variant ON listings (variant_id);
CREATE INDEX idx_listings_reference ON listings (reference_listing_id);
CREATE INDEX idx_listings_active_matched ON listings (variant_id, condition)
    WHERE is_active AND match_status = 'MATCH';
CREATE INDEX idx_listings_pending_review ON listings (last_seen_at DESC)
    WHERE match_status IN ('PENDING', 'UNCERTAIN');

CREATE TABLE scrape_jobs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    retailer_id BIGINT NOT NULL REFERENCES retailers(id) ON DELETE RESTRICT,
    target_url TEXT NOT NULL CHECK (target_url ~* '^https?://'),
    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
    scheduled_at TIMESTAMPTZ NOT NULL,
    next_attempt_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    lease_expires_at TIMESTAMPTZ,
    worker_id TEXT CHECK (btrim(worker_id) <> ''),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_scrape_jobs_schedule UNIQUE (retailer_id, target_url, scheduled_at),
    CONSTRAINT uq_scrape_jobs_id_retailer UNIQUE (id, retailer_id),
    CHECK (attempt_count <= max_attempts),
    CHECK (next_attempt_at >= scheduled_at),
    CHECK (finished_at >= started_at),
    CHECK (status <> 'RUNNING' OR (
        started_at IS NOT NULL AND worker_id IS NOT NULL
        AND lease_expires_at IS NOT NULL AND lease_expires_at > started_at
        AND finished_at IS NULL
    )),
    CHECK (status = 'RUNNING' OR (worker_id IS NULL AND lease_expires_at IS NULL)),
    CHECK ((status IN ('SUCCEEDED', 'FAILED', 'CANCELLED')) = (finished_at IS NOT NULL)),
    CHECK (status NOT IN ('SUCCEEDED', 'FAILED') OR started_at IS NOT NULL),
    CHECK (updated_at >= created_at)
);

CREATE INDEX idx_scrape_jobs_pending ON scrape_jobs (next_attempt_at, id)
    WHERE status = 'PENDING';
CREATE INDEX idx_scrape_jobs_running ON scrape_jobs (lease_expires_at)
    WHERE status = 'RUNNING';
CREATE INDEX idx_scrape_jobs_retailer ON scrape_jobs (retailer_id, scheduled_at DESC);

CREATE TABLE price_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    retailer_id BIGINT NOT NULL,
    listing_id BIGINT NOT NULL,
    scrape_job_id BIGINT NOT NULL,
    price_cents BIGINT NOT NULL CHECK (price_cents BETWEEN 0 AND 9007199254740991),
    shipping_cents BIGINT CHECK (shipping_cents BETWEEN 0 AND 9007199254740991),
    currency VARCHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    in_stock BOOLEAN,
    observed_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_price_history_listing_retailer
        FOREIGN KEY (listing_id, retailer_id)
        REFERENCES listings(id, retailer_id) ON DELETE RESTRICT,
    CONSTRAINT fk_price_history_job_retailer
        FOREIGN KEY (scrape_job_id, retailer_id)
        REFERENCES scrape_jobs(id, retailer_id) ON DELETE RESTRICT,
    CONSTRAINT uq_price_history_listing_job UNIQUE (listing_id, scrape_job_id)
);

CREATE INDEX idx_price_history_latest ON price_history (listing_id, observed_at DESC, id DESC);
CREATE INDEX idx_price_history_job_retailer ON price_history (scrape_job_id, retailer_id);

COMMIT;
