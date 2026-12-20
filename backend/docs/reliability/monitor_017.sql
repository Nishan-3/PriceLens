-- Read-only rollout monitor for the capped-collection, HTTP 429 and fair-scheduling fixes (017).
-- Run every 15-30 minutes during the rollout:  psql -X -f docs/reliability/monitor_017.sql
-- Requires migration 017. Writes nothing.
\pset footer off

\echo '== Freshness (the unchanged official definition) =='
SELECT count(*) AS active_us_usd,
       count(*) FILTER (WHERE l.last_checked_at BETWEEN now() - interval '24 hours' AND now()) AS fresh_24h,
       round(100.0 * count(*) FILTER (WHERE l.last_checked_at BETWEEN now() - interval '24 hours' AND now())
             / nullif(count(*), 0), 2) AS fresh_pct
FROM listings l JOIN retailers r ON r.id = l.retailer_id
WHERE l.is_active AND r.is_active AND r.country_code = 'US' AND l.latest_currency = 'USD';

\echo '== Depth-limit collections: pre-fix rows (INTERRUPTED HTTP 400) and completed capped passes =='
SELECT CASE
         WHEN sf.scan_status = 'INTERRUPTED' AND sf.last_error LIKE 'HTTP 400%' THEN 'legacy_http400'
         WHEN sf.last_error LIKE 'DEPTH_LIMIT_REACHED%' THEN 'capped_pass_completed'
         WHEN sf.fits_under_25k_limit = FALSE THEN 'over25k_in_pass'
       END AS state,
       count(*) AS feeds, count(DISTINCT sf.retailer_id) AS retailers,
       min(sf.scan_started_at) AS oldest_pass_start, max(sf.last_synced_at) AS latest_completion
FROM catalog_subfeed_checkpoints sf
WHERE (sf.scan_status = 'INTERRUPTED' AND sf.last_error LIKE 'HTTP 400%')
   OR sf.last_error LIKE 'DEPTH_LIMIT_REACHED%'
   OR sf.fits_under_25k_limit = FALSE
GROUP BY 1 ORDER BY 1;

\echo '== HTTP 429 evidence, last 2 hours, per 10 minutes =='
SELECT date_bin('10 minutes', observed_at, timestamptz '2000-01-01') AS bucket,
       count(*) AS events, count(DISTINCT retailer_id) AS retailers,
       max(rate_limit_strike) AS max_strike, max(applied_pause_seconds) AS max_pause_s,
       count(*) FILTER (WHERE retry_after_seconds IS NOT NULL) AS with_retry_after,
       bool_or(platform_cooldown_triggered) AS cooldown_triggered
FROM rate_limit_events
WHERE observed_at > now() - interval '2 hours'
GROUP BY 1 ORDER BY 1;

\echo '== Platform cooldowns =='
SELECT platform, cooldown_until, cooldown_until > now() AS active, strikes, distinct_retailers, triggered_at, reason
FROM platform_rate_limit_cooldowns ORDER BY platform;

\echo '== Retailers paused for HTTP 429 =='
SELECT count(*) FILTER (WHERE rate_limited_until > now()) AS paused_now,
       count(*) FILTER (WHERE rate_limit_strikes > 0) AS with_strikes,
       max(rate_limit_strikes) AS max_strikes,
       max(rate_limited_until) AS latest_pause_end
FROM retailers WHERE is_active;

\echo '== Page jobs per hour (successful and 429), last 6 hours =='
SELECT date_trunc('hour', coalesce(finished_at, updated_at)) AS hour,
       count(*) FILTER (WHERE status = 'SUCCEEDED') AS succeeded,
       count(*) FILTER (WHERE error_message LIKE 'HTTP 429%') AS rate_limited,
       count(DISTINCT retailer_id) FILTER (WHERE status = 'SUCCEEDED') AS retailers_ok
FROM scrape_jobs
WHERE coalesce(finished_at, updated_at) > now() - interval '6 hours'
GROUP BY 1 ORDER BY 1;

\echo '== Safety: listing totals (compare with the pre-rollout integrity snapshot) =='
SELECT count(*) AS listings, count(*) FILTER (WHERE is_active) AS active,
       (SELECT count(*) FROM price_history) AS price_history
FROM listings;
