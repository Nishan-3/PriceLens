-- 018: reversible collection coverage scheduling (P1, disabled unless the refresh worker is started
-- with --collection-coverage).
--
-- Stores the latest coverage decision per Shopify collection sub-feed. These columns are scheduling
-- metadata only: no listing, price history or checkpoint page is changed, and a NULL decision (the
-- default) means the P0 behaviour. A deferred collection is fetched again when
-- coverage_deferred_until passes, and every plan is recomputed from current evidence.
--
-- Additive only: nullable columns without defaults are catalog-only changes, so the ACCESS EXCLUSIVE
-- lock is held only momentarily. lock_timeout fails fast instead of queueing behind ingestion.
--
-- Rollback: migrations/rollback/018_collection_coverage_plan.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE catalog_subfeed_checkpoints
    ADD COLUMN IF NOT EXISTS coverage_decision TEXT
        CHECK (coverage_decision IS NULL OR coverage_decision IN ('REFRESH', 'DEFER_REDUNDANT', 'RECONCILE', 'REFRESH_IN_STOCK')),
    ADD COLUMN IF NOT EXISTS coverage_deferred_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS coverage_planned_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS coverage_reason TEXT;

COMMENT ON COLUMN catalog_subfeed_checkpoints.coverage_decision IS
    'P1 coverage plan decision; NULL = refresh on the normal interval (P0 behaviour).';
COMMENT ON COLUMN catalog_subfeed_checkpoints.coverage_deferred_until IS
    'Honoured only with --collection-coverage: not fetched before this time (revalidation or reconciliation).';

COMMIT;
