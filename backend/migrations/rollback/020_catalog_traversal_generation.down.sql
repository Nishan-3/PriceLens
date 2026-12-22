-- Rollback for 020. Safe at any time: the runner treats a missing column as unknown traversal start.
ALTER TABLE catalog_scan_checkpoints DROP COLUMN IF EXISTS traversal_generation;
