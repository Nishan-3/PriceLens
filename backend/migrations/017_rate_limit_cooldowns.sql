-- 017: persisted HTTP 429 state: per-retailer rate-limit pauses, platform-wide cooldowns and an
-- evidence log of throttling responses (status, Retry-After and allow-listed headers).
--
-- Additive only. No existing row is modified. Every ALTER adds a nullable column or one with a
-- constant default, which PostgreSQL applies as a catalog-only change, so the ACCESS EXCLUSIVE lock
-- is held only momentarily. lock_timeout makes the migration fail fast instead of queueing behind
-- long ingestion transactions; re-run it if that happens.
--
-- The capped-collection refresh fix needs no schema change: existing INTERRUPTED depth-limit
-- checkpoints are reinterpreted by the application as completed capped passes, unchanged on disk.
--
-- Rollback: migrations/rollback/017_rate_limit_cooldowns.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Per-retailer throttling: requests stop until rate_limited_until. Strikes grow the next pause
-- (bounded exponential backoff with jitter) and reset after a successful refresh. Kept apart from
-- refresh_paused_until, which records access denials and has different semantics.
ALTER TABLE retailers
    ADD COLUMN IF NOT EXISTS rate_limited_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS rate_limit_strikes INTEGER NOT NULL DEFAULT 0
        CHECK (rate_limit_strikes >= 0),
    ADD COLUMN IF NOT EXISTS last_rate_limited_at TIMESTAMPTZ;

-- One row per platform (e.g. SHOPIFY). While cooldown_until is in the future no retailer on that
-- platform is requested. Survives worker restarts.
CREATE TABLE IF NOT EXISTS platform_rate_limit_cooldowns (
    platform            TEXT        PRIMARY KEY,
    cooldown_until      TIMESTAMPTZ NOT NULL,
    strikes             INTEGER     NOT NULL DEFAULT 1 CHECK (strikes >= 1),
    triggered_at        TIMESTAMPTZ NOT NULL,
    distinct_retailers  INTEGER     NOT NULL CHECK (distinct_retailers >= 1),
    reason              TEXT        NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- Evidence for every throttling response the scheduler acted on. Pruned after 30 days by the
-- scheduler itself. No foreign key to scrape_jobs: jobs may be archived independently.
CREATE TABLE IF NOT EXISTS rate_limit_events (
    id                           BIGSERIAL   PRIMARY KEY,
    retailer_id                  BIGINT      NOT NULL REFERENCES retailers(id) ON DELETE CASCADE,
    platform                     TEXT        NOT NULL,
    host                         TEXT        NOT NULL,
    observed_at                  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    http_status                  SMALLINT    NOT NULL,
    request_url                  TEXT,
    retry_after_raw              TEXT,
    retry_after_seconds          INTEGER,
    response_headers             JSONB       NOT NULL DEFAULT '{}'::jsonb,
    rate_limit_strike            INTEGER     NOT NULL,
    applied_pause_seconds        INTEGER     NOT NULL,
    platform_cooldown_triggered  BOOLEAN     NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_events_platform_time ON rate_limit_events (platform, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_rate_limit_events_retailer_time ON rate_limit_events (retailer_id, observed_at DESC);

COMMIT;
