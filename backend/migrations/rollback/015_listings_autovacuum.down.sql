-- Reverts 015: restore server-default autovacuum thresholds on listings.
BEGIN;

ALTER TABLE listings RESET (
    autovacuum_vacuum_scale_factor,
    autovacuum_vacuum_threshold,
    autovacuum_vacuum_insert_scale_factor,
    autovacuum_analyze_scale_factor
);

COMMIT;
