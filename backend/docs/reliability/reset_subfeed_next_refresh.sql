-- One-time scheduling reset after migration 016 (approval required on production).
--
-- Before 016, a sub-feed retailer's next_refresh_at was set to "last sub-feed completion + interval",
-- which can sit hours past its earliest due sub-feed. New code recomputes it correctly at the next
-- completion; this script only brings that next run forward. It changes nothing but
-- retailers.next_refresh_at and touches no listing, history or checkpoint row.
--
-- Usage (psql):
--   1. Preview (read-only):
--        psql -v ON_ERROR_STOP=1 -v mode=preview -f reset_subfeed_next_refresh.sql
--   2. Save the prior values off-database (the rollback input):
--        psql -c "\copy (SELECT id, next_refresh_at FROM retailers r WHERE EXISTS (SELECT 1 FROM catalog_subfeed_checkpoints s WHERE s.retailer_id=r.id) AND r.next_refresh_at > now() AND r.refresh_paused_until IS NULL) TO 'next_refresh_before_<UTC>.csv' CSV HEADER"
--   3. Apply with the previewed count (refuses on any mismatch):
--        psql -v ON_ERROR_STOP=1 -v mode=apply -v expected=<N> -f reset_subfeed_next_refresh.sql
--   Rollback:
--        CREATE TEMP TABLE prior (id bigint, next_refresh_at timestamptz);
--        \copy prior FROM 'next_refresh_before_<UTC>.csv' CSV HEADER
--        UPDATE retailers r SET next_refresh_at = p.next_refresh_at, updated_at = clock_timestamp()
--        FROM prior p WHERE p.id = r.id;
\set ON_ERROR_STOP on
\if :{?mode}
\else
  \set mode preview
\endif

SELECT r.id, r.slug, r.next_refresh_at, r.refresh_interval_hours,
       (SELECT min(coalesce(s.scan_started_at, s.last_synced_at)) FROM catalog_subfeed_checkpoints s
        WHERE s.retailer_id = r.id AND s.scan_status IN ('EXHAUSTED', 'EMPTY')) AS oldest_completed_pass
FROM retailers r
WHERE EXISTS (SELECT 1 FROM catalog_subfeed_checkpoints s WHERE s.retailer_id = r.id)
  AND r.next_refresh_at > now() AND r.refresh_paused_until IS NULL
ORDER BY r.slug;

SELECT :'mode' = 'apply' AS do_apply \gset
\if :do_apply
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE reset_rows ON COMMIT DROP AS
  SELECT r.id FROM retailers r
  WHERE EXISTS (SELECT 1 FROM catalog_subfeed_checkpoints s WHERE s.retailer_id = r.id)
    AND r.next_refresh_at > now() AND r.refresh_paused_until IS NULL
  FOR UPDATE OF r;
SELECT count(*) = :expected AS count_ok FROM reset_rows \gset
\if :count_ok
  UPDATE retailers r SET next_refresh_at = now(), updated_at = clock_timestamp()
  FROM reset_rows x WHERE x.id = r.id;
  COMMIT;
\else
  ROLLBACK;
  DO $$ BEGIN RAISE EXCEPTION 'Row count differs from -v expected; nothing changed'; END $$;
\endif
\endif
