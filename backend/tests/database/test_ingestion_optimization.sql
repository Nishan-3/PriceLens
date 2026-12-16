BEGIN;

-- Verify discovery metadata and catalog scan checkpoint constraints on disposable DB.
DO $$
DECLARE
    v_retailer_id BIGINT;
    v_listing_id BIGINT;
BEGIN
    INSERT INTO retailers (
        name, slug, base_url, platform, discovery_status,
        discovery_endpoint, discovery_currency, preferred_page_size
    ) VALUES (
        'Checkpoint Test Store',
        'checkpoint-test-store',
        'https://checkpoint.invalid',
        'SHOPIFY',
        'SHOPIFY_INDEXABLE',
        'https://checkpoint.invalid/products.json',
        'USD',
        250
    ) RETURNING id INTO v_retailer_id;

    INSERT INTO catalog_scan_checkpoints (
        retailer_id, catalog_url, page_size, scan_generation,
        scan_status, next_page, pages_fetched, raw_products_seen, unique_offers_seen
    ) VALUES (
        v_retailer_id,
        'https://checkpoint.invalid/products.json',
        250,
        1,
        'IN_PROGRESS',
        2,
        1,
        250,
        410
    );

    INSERT INTO listings (
        retailer_id, listing_domain, game, product_category,
        offer_key, title, is_graded, card_condition, url,
        match_status, is_active, first_seen_at, last_seen_at,
        last_checked_at, catalog_scope, last_scan_id,
        latest_price_cents, latest_shipping_cents, latest_currency, latest_in_stock
    ) VALUES (
        v_retailer_id, 'TCG', 'POKEMON', 'SINGLE',
        'shopify:100:200', 'Pikachu Test', FALSE, 'NM',
        'https://checkpoint.invalid/products/pikachu?variant=200',
        'PENDING', TRUE, NOW(), NOW(),
        NOW(), 'https://checkpoint.invalid/products.json', 1,
        1250, NULL, 'USD', TRUE
    ) RETURNING id INTO v_listing_id;

    -- Invalid preferred_page_size > 250 must fail CHECK constraint.
    BEGIN
        INSERT INTO retailers (name, slug, preferred_page_size)
        VALUES ('Invalid Page Store', 'invalid-page-store', 251);
        RAISE EXCEPTION 'Expected preferred_page_size > 250 to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;

    -- Invalid scan_status must fail CHECK constraint.
    BEGIN
        INSERT INTO catalog_scan_checkpoints (retailer_id, catalog_url, page_size, scan_status)
        VALUES (v_retailer_id, 'https://checkpoint.invalid/products.json', 250, 'UNKNOWN_STATE');
        RAISE EXCEPTION 'Expected invalid scan_status or unique violation to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
END $$;

ROLLBACK;
