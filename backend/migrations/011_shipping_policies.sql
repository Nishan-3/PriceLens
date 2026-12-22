BEGIN;

CREATE TABLE IF NOT EXISTS retailer_shipping_policies (
    id BIGSERIAL PRIMARY KEY,
    retailer_id BIGINT NOT NULL REFERENCES retailers(id) ON DELETE CASCADE,
    country_code TEXT NOT NULL DEFAULT 'US',
    currency TEXT NOT NULL DEFAULT 'USD',
    policy_status TEXT NOT NULL CHECK (
        policy_status IN ('EXACT_FLAT', 'CONDITIONAL_FREE', 'ESTIMATED', 'UNKNOWN', 'UNSUPPORTED')
    ),
    flat_rate_cents BIGINT CHECK (
        flat_rate_cents IS NULL OR flat_rate_cents BETWEEN 0 AND 9007199254740991
    ),
    free_shipping_threshold_cents BIGINT CHECK (
        free_shipping_threshold_cents IS NULL OR free_shipping_threshold_cents BETWEEN 0 AND 9007199254740991
    ),
    minimum_order_cents BIGINT CHECK (
        minimum_order_cents IS NULL OR minimum_order_cents BETWEEN 0 AND 9007199254740991
    ),
    shipping_method TEXT,
    exceptions_note TEXT,
    source_url TEXT,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_shipping_policy_country CHECK (country_code ~ '^[A-Z]{2}$'),
    CONSTRAINT chk_shipping_policy_currency CHECK (currency ~ '^[A-Z]{3}$'),
    CONSTRAINT uq_retailer_shipping_policy UNIQUE (retailer_id, country_code, currency)
);

CREATE INDEX IF NOT EXISTS idx_shipping_policies_retailer
    ON retailer_shipping_policies (retailer_id, country_code, currency);

COMMIT;
