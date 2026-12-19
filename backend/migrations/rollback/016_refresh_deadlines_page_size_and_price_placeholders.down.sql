-- Rollback for 016. Restores the 015 schema exactly. Run only after the 016 application code has
-- been stopped or rolled back: that code reads these columns and the placeholder registry.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Refuse to discard remediation evidence: revert any applied run first (its ledger rows then carry
-- rolled_back_at), and archive the ledger if it must be kept.
DO $$
BEGIN
    IF to_regclass('price_placeholder_remediations') IS NOT NULL
       AND EXISTS (SELECT 1 FROM price_placeholder_remediations WHERE rolled_back_at IS NULL) THEN
        RAISE EXCEPTION 'price_placeholder_remediations has unreverted runs; roll them back before downgrading 016';
    END IF;
END $$;
DROP TABLE IF EXISTS price_placeholder_remediations;
DROP TRIGGER IF EXISTS trg_listings_placeholder_guard_upd ON listings;
DROP TRIGGER IF EXISTS trg_listings_placeholder_guard_ins ON listings;
DROP FUNCTION IF EXISTS enforce_listing_price_not_placeholder();
DROP TABLE IF EXISTS retailer_price_placeholders;
ALTER TABLE retailers
    DROP COLUMN IF EXISTS response_size_unsupported_at,
    DROP COLUMN IF EXISTS max_response_page_size;
ALTER TABLE catalog_subfeed_checkpoints
    DROP COLUMN IF EXISTS scan_started_at;
COMMIT;
