-- Reverts migration 014 by restoring the migration 003 single-identity index.
-- Not applied automatically. Run only with approval, after a backup.
--
-- Safety: CREATE UNIQUE INDEX fails, and the whole transaction rolls back, if tcg_items now
-- holds distinct canonical items (e.g. an original printing and its The List reprint) that
-- collide under the older, coarser identity. Resolve those rows first; nothing is deleted here.
-- The tcg_canonical_set_identity() function is left in place; no index depends on it afterwards.
BEGIN;

DROP INDEX IF EXISTS uq_tcg_items_single_identity;
CREATE UNIQUE INDEX uq_tcg_items_single_identity
    ON tcg_items (
        game,
        COALESCE(normalized_set_code, normalized_set_name),
        normalized_collector_number,
        normalized_name
    )
    WHERE product_category = 'SINGLE';

COMMIT;
