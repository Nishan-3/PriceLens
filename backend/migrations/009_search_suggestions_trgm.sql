BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;

CREATE INDEX IF NOT EXISTS idx_tcg_items_normalized_name_prefix
    ON tcg_items (normalized_name text_pattern_ops);

CREATE INDEX IF NOT EXISTS idx_tcg_items_normalized_name_trgm
    ON tcg_items USING gin (normalized_name gin_trgm_ops);

COMMIT;
