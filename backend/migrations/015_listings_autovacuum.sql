-- 015: Vacuum listings proportionally to its refresh churn.
--
-- The refresh daemon rewrites roughly 430k listing rows per hour (last_checked_at is indexed,
-- so these are never HOT updates). With the default 20% scale factor autovacuum waits for
-- ~650k dead tuples, the visibility map goes stale and index-only scans used by search fall
-- back to the heap (measured: 63,279 heap fetches, 717 ms -> 396 ms after a manual VACUUM).
--
-- Storage parameters only: no data, index or query semantics change. ALTER TABLE ... SET takes
-- a SHARE UPDATE EXCLUSIVE lock, which does not block reads or writes.
-- Rollback: migrations/rollback/015_listings_autovacuum.down.sql

BEGIN;

ALTER TABLE listings SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_vacuum_threshold = 10000,
    autovacuum_vacuum_insert_scale_factor = 0.05,
    autovacuum_analyze_scale_factor = 0.02
);

COMMIT;
