BEGIN;

CREATE OR REPLACE FUNCTION tcg_canonical_set_identity(
    normalized_set_code TEXT,
    normalized_set_name TEXT
) RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE
        WHEN normalized_set_name IN (
            'the list',
            'mystery booster',
            'mystery booster 2',
            'one piece promotion cards',
            'promotion cards',
            'black star promos'
        ) OR normalized_set_code IN ('xy', 'ex', 'dp', 'pl', 'hgss', 'bw', 'sm', 'swsh', 'sv')
            THEN COALESCE(normalized_set_code, '') || '|' || COALESCE(normalized_set_name, '')
        ELSE COALESCE(normalized_set_code, normalized_set_name)
    END;
$$;

DROP INDEX IF EXISTS uq_tcg_items_single_identity;
CREATE UNIQUE INDEX uq_tcg_items_single_identity
    ON tcg_items (
        game,
        tcg_canonical_set_identity(normalized_set_code, normalized_set_name),
        normalized_collector_number,
        normalized_name
    )
    WHERE product_category = 'SINGLE';

COMMIT;
