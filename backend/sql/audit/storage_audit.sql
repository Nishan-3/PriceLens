-- P2 storage audit (read-only). Run in a read-only session, e.g.
--   PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=300000' psql "$DATABASE_URL" -f sql/audit/storage_audit.sql
-- Every statement is a SELECT. Results are point-in-time measurements.

-- 1. Database sizes on the cluster (temporary/restore copies included)
SELECT datname, pg_size_pretty(pg_database_size(datname)) AS size, pg_database_size(datname) AS bytes
FROM pg_database ORDER BY bytes DESC;

-- 2. Heap, TOAST, index and total size per table, with live/dead tuple estimates
SELECT c.relname, c.reltuples::bigint AS est_rows,
       pg_size_pretty(pg_relation_size(c.oid)) AS heap,
       pg_size_pretty(coalesce(pg_total_relation_size(c.reltoastrelid), 0)) AS toast,
       pg_size_pretty(pg_indexes_size(c.oid)) AS indexes,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS total,
       s.n_live_tup, s.n_dead_tup, s.last_autovacuum, s.last_autoanalyze
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY pg_total_relation_size(c.oid) DESC;

-- 3. Index size and usage (idx_scan counts since the last statistics reset)
SELECT s.relname AS table_name, s.indexrelname AS index_name,
       pg_size_pretty(pg_relation_size(s.indexrelid)) AS size, s.idx_scan, s.last_idx_scan,
       i.indisunique, pg_get_indexdef(s.indexrelid) AS definition
FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
ORDER BY pg_relation_size(s.indexrelid) DESC;

-- 4. Write pattern: HOT ratio and updates that moved to a new page
SELECT relname, n_tup_ins, n_tup_upd, n_tup_hot_upd,
       round(100.0 * n_tup_hot_upd / nullif(n_tup_upd, 0), 1) AS hot_pct, n_tup_newpage_upd, n_tup_del
FROM pg_stat_user_tables ORDER BY n_tup_upd DESC LIMIT 15;

-- 5. WAL: cumulative generation since stats reset, and current pg_wal size
SELECT wal_records, wal_fpi, pg_size_pretty(wal_bytes) AS wal_bytes, stats_reset FROM pg_stat_wal;
SELECT pg_size_pretty(sum(size)) AS pg_wal_dir, count(*) AS files FROM pg_ls_waldir();

-- 6. Average stored width per listings column (from planner statistics; an estimate)
SELECT attname, avg_width, null_frac, n_distinct FROM pg_stats
WHERE schemaname = 'public' AND tablename = 'listings' ORDER BY avg_width DESC;

-- 7. Price-history growth per day (last 14 days) and observation type
SELECT date_trunc('day', observed_at)::date AS day, count(*) AS rows, count(DISTINCT listing_id) AS listings
FROM price_history WHERE observed_at > now() - interval '14 days' GROUP BY 1 ORDER BY 1;

WITH x AS (
  SELECT price_cents, currency, in_stock,
         lag(price_cents) OVER w AS pp, lag(in_stock) OVER w AS ps, lag(currency) OVER w AS pc
  FROM price_history WINDOW w AS (PARTITION BY listing_id ORDER BY observed_at, id))
SELECT count(*) AS total, count(*) FILTER (WHERE pp IS NULL) AS first_observation,
       count(*) FILTER (WHERE pp = price_cents AND ps IS NOT DISTINCT FROM in_stock AND pc = currency) AS unchanged_repeat,
       count(*) FILTER (WHERE pp IS NOT NULL AND (pp <> price_cents OR ps IS DISTINCT FROM in_stock OR pc <> currency)) AS changed
FROM x;

-- 8. Per-retailer storage share (listings and price-history rows; bytes estimated from average row size)
SELECT r.slug, count(l.*) AS listings, round(count(l.*) * (pg_relation_size('listings')::numeric / greatest(1, (SELECT reltuples FROM pg_class WHERE relname = 'listings'))) / 1048576) AS est_heap_mb,
       (SELECT count(*) FROM price_history ph WHERE ph.retailer_id = r.id) AS price_history_rows
FROM retailers r LEFT JOIN listings l ON l.retailer_id = r.id GROUP BY r.id, r.slug ORDER BY listings DESC;

-- 9. Checkpoint storage (offer-key arrays live in TOAST)
SELECT count(*) AS pages, pg_size_pretty(pg_total_relation_size('catalog_checkpoint_pages')) AS total,
       sum(cardinality(offer_keys)) AS stored_keys FROM catalog_checkpoint_pages;
