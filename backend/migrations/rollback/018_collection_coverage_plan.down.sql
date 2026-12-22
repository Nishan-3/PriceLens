-- Rollback for 018. Restores the 017 schema exactly. The dropped columns hold scheduling decisions
-- only; no catalog, listing or history data is lost. Disabling --collection-coverage is enough to
-- stop honouring them without this rollback.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE catalog_subfeed_checkpoints
    DROP COLUMN IF EXISTS coverage_reason,
    DROP COLUMN IF EXISTS coverage_planned_at,
    DROP COLUMN IF EXISTS coverage_deferred_until,
    DROP COLUMN IF EXISTS coverage_decision;
COMMIT;
