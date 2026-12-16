BEGIN;

-- Verify universal TCG, Sports, Non-Sports, and extended game codes on disposable DB.
DO $$
DECLARE
    v_retailer_id BIGINT;
    v_product_digimon BIGINT;
    v_var_digimon BIGINT;
    v_product_sports BIGINT;
    v_var_sports BIGINT;
BEGIN
    INSERT INTO retailers (
        name, slug, base_url, platform, discovery_status, retailer_lifecycle_status
    ) VALUES (
        'Universal Card Shop', 'universal-card-shop', 'https://universal.invalid',
        'WOOCOMMERCE', 'SHOPIFY_INDEXABLE', 'READY'
    ) RETURNING id INTO v_retailer_id;

    -- 1. Extended TCG franchise: DIGIMON
    INSERT INTO products (product_type, name) VALUES ('TCG', 'Omnimon') RETURNING id INTO v_product_digimon;
    INSERT INTO tcg_items (
        product_id, collectible_domain, game, product_category, name, normalized_name,
        set_code, normalized_set_code, collector_number, normalized_collector_number
    ) VALUES (
        v_product_digimon, 'TCG', 'DIGIMON', 'SINGLE', 'Omnimon', 'omnimon',
        'BT01', 'bt01', 'BT1-084', 'bt1-084'
    );
    INSERT INTO product_variants (product_id, product_type) VALUES (v_product_digimon, 'TCG') RETURNING id INTO v_var_digimon;
    INSERT INTO tcg_item_variants (variant_id, product_id, language, normalized_language, finish, normalized_finish)
    VALUES (v_var_digimon, v_product_digimon, 'English', 'english', 'Alternate Art Foil', 'alternate art foil');

    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, collectible_domain, game, product_category,
        offer_key, title, card_name, set_code, collector_number, language, finish,
        is_graded, card_condition, url, match_status, is_active, first_seen_at, last_seen_at
    ) VALUES (
        v_retailer_id, v_var_digimon, 'TCG', 'TCG', 'DIGIMON', 'SINGLE',
        'wc:101', 'Omnimon BT1-084', 'Omnimon', 'BT01', 'BT1-084', 'English', 'Alternate Art Foil',
        FALSE, 'NM', 'https://universal.invalid/p/omnimon', 'MATCH', TRUE, NOW(), NOW()
    );

    -- 2. Sports Card: BASKETBALL with player/parallel/serial/graded attributes
    INSERT INTO products (product_type, name) VALUES ('TCG', 'Victor Wembanyama') RETURNING id INTO v_product_sports;
    INSERT INTO tcg_items (
        product_id, collectible_domain, game, product_category, name, normalized_name,
        set_name, normalized_set_name, collector_number, normalized_collector_number,
        sport, league, player_name, team, release_year, parallel_name, serial_numbered, is_rookie
    ) VALUES (
        v_product_sports, 'SPORTS', 'BASKETBALL', 'SINGLE', 'Victor Wembanyama', 'victor wembanyama',
        '2023-24 Panini Prizm', '2023-24 panini prizm', '136', '136',
        'Basketball', 'NBA', 'Victor Wembanyama', 'San Antonio Spurs', 2023, 'Silver Prizm', '/99', TRUE
    );
    INSERT INTO product_variants (product_id, product_type) VALUES (v_product_sports, 'TCG') RETURNING id INTO v_var_sports;
    INSERT INTO tcg_item_variants (variant_id, product_id, language, normalized_language, finish, normalized_finish)
    VALUES (v_var_sports, v_product_sports, 'English', 'english', 'Silver Prizm', 'silver prizm');

    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, collectible_domain, game, product_category,
        offer_key, title, card_name, set_name, collector_number, language, finish,
        is_graded, grading_company, grade, cert_number, sport, player_name, release_year, parallel_name,
        is_rookie, url, match_status, is_active, first_seen_at, last_seen_at
    ) VALUES (
        v_retailer_id, v_var_sports, 'TCG', 'SPORTS', 'BASKETBALL', 'SINGLE',
        'jsonld:202', '2023-24 Panini Prizm Silver Victor Wembanyama #136 RC PSA 10',
        'Victor Wembanyama', '2023-24 Panini Prizm', '136', 'English', 'Silver Prizm',
        TRUE, 'PSA', '10', '88776655', 'Basketball', 'Victor Wembanyama', 2023, 'Silver Prizm',
        TRUE, 'https://universal.invalid/p/wemby', 'MATCH', TRUE, NOW(), NOW()
    );
END $$;

ROLLBACK;
