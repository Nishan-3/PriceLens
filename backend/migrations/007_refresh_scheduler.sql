BEGIN;

ALTER TABLE retailers
    ADD COLUMN IF NOT EXISTS refresh_interval_hours INTEGER NOT NULL DEFAULT 24
        CHECK (refresh_interval_hours BETWEEN 1 AND 720),
    ADD COLUMN IF NOT EXISTS last_refreshed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS next_refresh_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS refresh_paused_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0
        CHECK (consecutive_failures >= 0),
    ADD COLUMN IF NOT EXISTS last_refresh_error TEXT,
    ADD COLUMN IF NOT EXISTS refresh_max_requests INTEGER
        CHECK (refresh_max_requests IS NULL OR refresh_max_requests >= 1),
    ADD COLUMN IF NOT EXISTS refresh_max_concurrency INTEGER NOT NULL DEFAULT 1
        CHECK (refresh_max_concurrency BETWEEN 1 AND 4);

CREATE INDEX IF NOT EXISTS idx_retailers_refresh_due
    ON retailers (next_refresh_at ASC NULLS FIRST, id ASC)
    WHERE is_active = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_scrape_jobs_active_retailer_target
    ON scrape_jobs (retailer_id, target_url)
    WHERE status IN ('PENDING', 'RUNNING');

COMMIT;
