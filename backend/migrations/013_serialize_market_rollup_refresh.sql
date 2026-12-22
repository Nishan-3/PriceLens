BEGIN;

-- Keep the 012 aggregation and acquire product locks before its read snapshot.
ALTER FUNCTION refresh_tcg_item_market_rollups_for_products(bigint[])
    RENAME TO recompute_tcg_item_market_rollups_for_products;

CREATE FUNCTION refresh_tcg_item_market_rollups_for_products(p_product_ids bigint[])
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM product_id
    FROM tcg_items
    WHERE product_id = ANY(p_product_ids)
    ORDER BY product_id
    FOR NO KEY UPDATE;

    PERFORM recompute_tcg_item_market_rollups_for_products(p_product_ids);
END;
$$;

COMMIT;
