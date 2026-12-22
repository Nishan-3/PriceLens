-- 020: Catalog traversal generation (FRESH-FIX-1221).
--
-- A sitemap (JSON-LD) catalog traversal now spans several budgeted passes; each pass increments
-- catalog_scan_checkpoints.scan_generation. Completion-time delisting must compare listings with the
-- generation at which the traversal began, not the final pass, or every product observed in an
-- earlier pass would be deactivated.
--
-- Additive and nullable: no rewrite, no backfill. NULL means "traversal start unknown"; the runner
-- then skips multi-pass delisting until the next traversal starts and records its generation.
-- Code without this column keeps working (the runner probes for it).
ALTER TABLE catalog_scan_checkpoints
  ADD COLUMN IF NOT EXISTS traversal_generation BIGINT;

COMMENT ON COLUMN catalog_scan_checkpoints.traversal_generation IS
  'scan_generation at which the current full catalog traversal began; kept across resumed passes';
