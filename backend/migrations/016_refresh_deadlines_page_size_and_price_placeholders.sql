-- 016: per-sub-feed refresh deadlines, learned response page-size limits, and source-specific
-- placeholder prices.
--
-- Additive only. No existing listing, price_history, checkpoint or retailer value is modified; the
-- only rows written are the seeded placeholder registry entries below. Every ALTER adds a nullable
-- column (or one with a constant default), which PostgreSQL applies as a catalog-only change, so the
-- statement holds its ACCESS EXCLUSIVE lock only momentarily. lock_timeout makes the migration fail
-- fast instead of queueing behind long ingestion transactions; re-run it if that happens.
--
-- Rollback: migrations/rollback/016_refresh_deadlines_page_size_and_price_placeholders.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- When the current pass of a sub-feed began at page 1. A pass's first pages age from this moment,
-- so the next pass is due one refresh interval after it, not after the pass finally completes.
ALTER TABLE catalog_subfeed_checkpoints
    ADD COLUMN IF NOT EXISTS scan_started_at TIMESTAMPTZ;

-- Largest page size the retailer's catalog endpoint has served within the response size limit.
-- Learned only from BODY_TOO_LARGE responses; NULL means no limit has been observed.
ALTER TABLE retailers
    ADD COLUMN IF NOT EXISTS max_response_page_size SMALLINT
        CHECK (max_response_page_size IS NULL OR max_response_page_size BETWEEN 1 AND 250),
    ADD COLUMN IF NOT EXISTS response_size_unsupported_at TIMESTAMPTZ;

-- Prices a specific retailer publishes as a stand-in ("call for price", unreleased, do-not-sell).
-- An offer at one of these exact values is stored for evidence but is never an active, public price.
-- There is deliberately no global maximum: a legitimately expensive card stays valid everywhere.
CREATE TABLE IF NOT EXISTS retailer_price_placeholders (
    retailer_id  BIGINT      NOT NULL REFERENCES retailers(id) ON DELETE RESTRICT,
    currency     VARCHAR(7)  NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    price_cents  BIGINT      NOT NULL CHECK (price_cents > 0),
    reason       TEXT        NOT NULL CHECK (btrim(reason) <> ''),
    evidence     TEXT        NOT NULL CHECK (btrim(evidence) <> ''),
    confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (retailer_id, currency, price_cents)
);

-- Database-level guarantee: no writer (ingestion, re-match scripts, repositories, manual SQL) can
-- make a listing active at a registered placeholder price. The row is still written with the
-- observed price; only is_active is forced to FALSE, before the AFTER rollup triggers run.
-- Rows already active before 016 are not touched here (separately approved remediation below).
-- The only bypass is the transaction-local setting used by the remediation rollback tool.
CREATE OR REPLACE FUNCTION enforce_listing_price_not_placeholder() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.is_active
       AND coalesce(current_setting('pricelens.allow_placeholder_activation', true), '') <> 'on'
       AND EXISTS (
           SELECT 1 FROM retailer_price_placeholders p
           WHERE p.retailer_id = NEW.retailer_id
             AND p.currency = NEW.latest_currency
             AND p.price_cents = NEW.latest_price_cents) THEN
        NEW.is_active := FALSE;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_listings_placeholder_guard_ins ON listings;
CREATE TRIGGER trg_listings_placeholder_guard_ins
    BEFORE INSERT ON listings
    FOR EACH ROW WHEN (NEW.is_active)
    EXECUTE FUNCTION enforce_listing_price_not_placeholder();

-- Fires only when a row becomes active or its price identity changes, so the routine refresh
-- update (last_checked_at only) pays nothing.
DROP TRIGGER IF EXISTS trg_listings_placeholder_guard_upd ON listings;
CREATE TRIGGER trg_listings_placeholder_guard_upd
    BEFORE UPDATE ON listings
    FOR EACH ROW WHEN (NEW.is_active AND (
        OLD.is_active IS DISTINCT FROM NEW.is_active
        OR OLD.latest_price_cents IS DISTINCT FROM NEW.latest_price_cents
        OR OLD.latest_currency IS DISTINCT FROM NEW.latest_currency
        OR OLD.retailer_id IS DISTINCT FROM NEW.retailer_id))
    EXECUTE FUNCTION enforce_listing_price_not_placeholder();

-- Ledger for the separately approved remediation of listings that were already active at a
-- placeholder price before this migration (src/scripts/remediatePlaceholderListings.ts). Each row
-- records the prior state so a run can be reverted exactly; price_history is never touched.
CREATE TABLE IF NOT EXISTS price_placeholder_remediations (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id            UUID        NOT NULL,
    listing_id        BIGINT      NOT NULL,
    retailer_id       BIGINT      NOT NULL,
    price_cents       BIGINT      NOT NULL,
    currency          VARCHAR(7)  NOT NULL,
    previous_is_active BOOLEAN    NOT NULL,
    remediated_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    rolled_back_at    TIMESTAMPTZ,
    UNIQUE (run_id, listing_id)
);
CREATE INDEX IF NOT EXISTS idx_price_placeholder_remediations_listing
    ON price_placeholder_remediations (listing_id);

-- CardsHQ (confirmed 2026-12-19 from stored listings): each value recurs across unrelated
-- mass-market sealed products and accessories, e.g. single booster packs, blister packs, sleeves
-- and a hobby box titled "(Dont Use)", none of which plausibly sells near these amounts.
INSERT INTO retailer_price_placeholders (retailer_id, currency, price_cents, reason, evidence)
SELECT r.id, 'USD', v.price_cents, 'Storefront placeholder price', v.evidence
FROM retailers r
CROSS JOIN (VALUES
    (999999900::bigint, '$9,999,999.00 on 142 listings incl. booster packs, sleeves and deck boxes (card 34664)'),
    (99999999::bigint,  '$999,999.99 on 126 listings incl. a Pokemon mini tin and blaster packs'),
    (99999900::bigint,  '$999,999.00 on 8 listings incl. single booster and blister packs'),
    (9999999::bigint,   '$99,999.99 on 4 sealed listings incl. one titled "(Dont Use)"')
) AS v(price_cents, evidence)
WHERE r.slug = 'cardshq'
ON CONFLICT (retailer_id, currency, price_cents) DO NOTHING;

COMMIT;
