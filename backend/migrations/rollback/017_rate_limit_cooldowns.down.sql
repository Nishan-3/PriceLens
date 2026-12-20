-- Rollback for 017. Restores the 016 schema exactly. Stop or roll back the 017 application code
-- first: it reads these columns and tables. The rate_limit_events evidence is dropped; export it
-- first if it must be kept:  \copy rate_limit_events TO 'rate_limit_events.csv' CSV HEADER
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS rate_limit_events;
DROP TABLE IF EXISTS platform_rate_limit_cooldowns;
ALTER TABLE retailers
    DROP COLUMN IF EXISTS last_rate_limited_at,
    DROP COLUMN IF EXISTS rate_limit_strikes,
    DROP COLUMN IF EXISTS rate_limited_until;
COMMIT;
