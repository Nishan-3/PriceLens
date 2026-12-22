-- 019: remove index overhead that no query needs (P2 storage audit, backend/docs/DATABASE_STORAGE_AUDIT.md).
--
-- 1. idx_listings_retailer_url (retailer_id, url): no query filters listings by url, and no
--    constraint depends on it. Retailer-prefix scans use uq_listings_retailer_offer (retailer_id,
--    offer_key), which is half the size. Production size 1,552 MB (1,049 MB freshly built). Every
--    listing refresh is a non-HOT update, so this index also took one insert per refresh.
-- 2. idx_listings_reference (reference_listing_id): the column is NULL on every production row. The
--    index exists for the self-referencing foreign key (ON DELETE RESTRICT checks) and equality
--    lookups; both imply NOT NULL, so a partial index serves them. 63 MB -> a few pages.
--
-- Measured on a restored production copy (305,597-row refresh sample): WAL per refreshed listing
-- 2,024 -> 1,686 bytes (-17%); read plans of the retailer-scoped queries unchanged.
--
-- CONCURRENTLY: no long lock on listings while ingestion runs; it cannot run inside a transaction,
-- so this file has no BEGIN/COMMIT. Every statement is idempotent: re-running after an interruption
-- finishes the job. An interrupted CONCURRENTLY build leaves an INVALID index: drop it by name and
-- re-run (see the rollout notes in P2_IMPLEMENTATION_REPORT.md).
--
-- Rollback: migrations/rollback/019_listing_index_reduction.down.sql (rebuilds both indexes).
SET lock_timeout = '5s';

-- Step 1
DROP INDEX CONCURRENTLY IF EXISTS idx_listings_retailer_url;

-- Step 2: build the partial index first, then drop the full one, so the foreign-key check is never
-- without an index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_listings_reference_not_null
    ON listings (reference_listing_id) WHERE reference_listing_id IS NOT NULL;
DROP INDEX CONCURRENTLY IF EXISTS idx_listings_reference;

RESET lock_timeout;
