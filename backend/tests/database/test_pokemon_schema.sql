\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = public, pg_catalog;

DO $tests$
DECLARE
    tag text := 'pokemon-test-' || txid_current();
    t timestamptz := transaction_timestamp();
    sony_product bigint;
    sony_variant bigint;
    sony_retailer bigint;
    sony_listing bigint;
    sony_job bigint;
    sony_price bigint;
    card_product bigint;
    card_variant_en_holo bigint;
    card_variant_jp_holo bigint;
    card_variant_en_rev bigint;
    shop_a bigint;
    shop_b bigint;
    raw_nm_listing bigint;
    raw_lp_listing bigint;
    graded_psa10_listing bigint;
    pending_listing bigint;
    shop_a_job bigint;
    shared_page_url text := 'https://cardshop.invalid/' || tag || '/products/charizard-ex-199';
    actual_constraint text;
    passed integer := 0;
BEGIN
    -- 1. Existing electronics schema behavior remains valid alongside Pokémon support.
    INSERT INTO products (name, brand, model, normalized_brand, normalized_model)
    VALUES ('Sony WH-1000XM5', 'Sony', 'WH1000XM5/B', 'sony', 'wh1000xm5/b-' || tag)
    RETURNING id INTO STRICT sony_product;

    IF NOT EXISTS (
        SELECT 1 FROM products
        WHERE id = sony_product AND product_type = 'ELECTRONICS'
    ) THEN
        RAISE EXCEPTION 'Expected electronics default product_type';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Electronics product preserved with ELECTRONICS type', passed;

    BEGIN
        INSERT INTO products (name, brand, model, normalized_brand, normalized_model)
        VALUES ('Duplicate Sony', 'SONY', 'WH-1000XM5/B', 'sony', 'wh1000xm5/b-' || tag);
        RAISE EXCEPTION 'Expected duplicate electronics identity error (uq_products_electronics_identity)';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_products_electronics_identity' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Duplicate electronics identity still blocked', passed;

    INSERT INTO product_variants (product_id, color, normalized_color)
    VALUES (sony_product, 'Black', 'black')
    RETURNING id INTO STRICT sony_variant;

    INSERT INTO retailers (name, slug, base_url)
    VALUES ('Audio Archive', tag || '-audio', 'https://audio.invalid')
    RETURNING id INTO STRICT sony_retailer;

    INSERT INTO listings (
        retailer_id, variant_id, offer_key, title, brand, model, color, condition,
        url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        sony_retailer, sony_variant, 'sony-xm5-black', 'Sony WH-1000XM5',
        'Sony', 'WH1000XM5/B', 'Black', 'NEW',
        'https://audio.invalid/' || tag || '/xm5', 'MATCH', t, t
    ) RETURNING id INTO STRICT sony_listing;

    INSERT INTO scrape_jobs (retailer_id, target_url, scheduled_at, next_attempt_at)
    VALUES (sony_retailer, 'https://audio.invalid/' || tag || '/xm5', t, t)
    RETURNING id INTO STRICT sony_job;

    INSERT INTO price_history (
        retailer_id, listing_id, scrape_job_id, price_cents, shipping_cents, currency, in_stock, observed_at
    ) VALUES (
        sony_retailer, sony_listing, sony_job, 29900, 0, 'USD', TRUE, t
    ) RETURNING id INTO STRICT sony_price;

    IF NOT EXISTS (
        SELECT 1 FROM price_history WHERE id = sony_price AND listing_id = sony_listing AND price_cents = 29900
    ) THEN
        RAISE EXCEPTION 'Electronics price history missing';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Electronics variant, listing, and price history continue to work', passed;

    -- 2. Card print identity (set + collector number) and domain isolation.
    BEGIN
        INSERT INTO products (product_type, name, brand, model, normalized_brand, normalized_model)
        VALUES ('POKEMON_CARD', 'Charizard ex', 'Pokemon', '199/165', 'pokemon', '199/165');
        RAISE EXCEPTION 'Expected chk_products_domain_fields for POKEMON_CARD with brand/model';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_products_domain_fields' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: POKEMON_CARD product rejects electronics brand/model', passed;

    INSERT INTO products (product_type, name)
    VALUES ('POKEMON_CARD', 'Charizard ex')
    RETURNING id INTO STRICT card_product;

    BEGIN
        INSERT INTO pokemon_card_prints (
            product_id, card_name, normalized_card_name, set_code, normalized_set_code,
            set_name, collector_number, normalized_collector_number, rarity
        ) VALUES (
            sony_product, 'Not A Card', 'not a card', 'sv3pt5-' || tag, 'sv3pt5-' || tag,
            '151', '199/165', '199/165', 'Special Illustration Rare'
        );
        RAISE EXCEPTION 'Expected fk_pokemon_card_prints_product for electronics product_id';
    EXCEPTION WHEN SQLSTATE '23503' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'fk_pokemon_card_prints_product' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Card print cannot attach to electronics product', passed;

    INSERT INTO pokemon_card_prints (
        product_id, card_name, normalized_card_name, set_code, normalized_set_code,
        set_name, collector_number, normalized_collector_number, rarity
    ) VALUES (
        card_product, 'Charizard ex', 'charizard ex', 'SV3PT5-' || tag, 'sv3pt5-' || tag,
        'Scarlet & Violet—151', '199/165', '199/165', 'Special Illustration Rare'
    );

    BEGIN
        INSERT INTO products (product_type, name) VALUES ('POKEMON_CARD', 'Charizard ex Duplicate');
        INSERT INTO pokemon_card_prints (
            product_id, card_name, normalized_card_name, set_code, normalized_set_code,
            set_name, collector_number, normalized_collector_number
        ) VALUES (
            currval(pg_get_serial_sequence('products', 'id')),
            'Charizard ex', 'charizard ex', 'sv3pt5-' || tag, 'sv3pt5-' || tag,
            'Scarlet & Violet—151', '199/165', '199/165'
        );
        RAISE EXCEPTION 'Expected uq_pokemon_card_prints_identity';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_pokemon_card_prints_identity' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Duplicate set + collector number card print blocked', passed;

    -- 3. Card variants by language and finish.
    INSERT INTO product_variants (product_id, product_type, image_url)
    VALUES (card_product, 'POKEMON_CARD', 'https://img.invalid/charizard-en-holo.jpg')
    RETURNING id INTO STRICT card_variant_en_holo;
    INSERT INTO pokemon_card_variants (
        variant_id, product_id, language, normalized_language, finish, normalized_finish
    ) VALUES (card_variant_en_holo, card_product, 'English', 'en', 'Holofoil', 'holofoil');

    INSERT INTO product_variants (product_id, product_type)
    VALUES (card_product, 'POKEMON_CARD')
    RETURNING id INTO STRICT card_variant_jp_holo;
    INSERT INTO pokemon_card_variants (
        variant_id, product_id, language, normalized_language, finish, normalized_finish
    ) VALUES (card_variant_jp_holo, card_product, 'Japanese', 'ja', 'Holofoil', 'holofoil');

    INSERT INTO product_variants (product_id, product_type)
    VALUES (card_product, 'POKEMON_CARD')
    RETURNING id INTO STRICT card_variant_en_rev;
    INSERT INTO pokemon_card_variants (
        variant_id, product_id, language, normalized_language, finish, normalized_finish
    ) VALUES (card_variant_en_rev, card_product, 'English', 'en', 'Reverse Holo', 'reverse_holo');

    BEGIN
        INSERT INTO pokemon_card_variants (
            variant_id, product_id, language, normalized_language, finish, normalized_finish
        ) VALUES (sony_variant, card_product, 'English', 'en', 'Normal', 'normal');
        RAISE EXCEPTION 'Expected fk_pokemon_card_variants_variant for electronics variant';
    EXCEPTION WHEN SQLSTATE '23503' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'fk_pokemon_card_variants_variant' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Card variants created by language + finish and reject electronics variant', passed;

    BEGIN
        INSERT INTO product_variants (product_id, product_type)
        VALUES (card_product, 'POKEMON_CARD');
        INSERT INTO pokemon_card_variants (
            variant_id, product_id, language, normalized_language, finish, normalized_finish
        ) VALUES (
            currval(pg_get_serial_sequence('product_variants', 'id')),
            card_product, 'EN', 'en', 'Holo', 'holofoil'
        );
        RAISE EXCEPTION 'Expected uq_pokemon_card_variants_identity';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_pokemon_card_variants_identity' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Duplicate normalized language + finish variant blocked', passed;

    -- 4. Multiple offers on one product page (same URL, distinct retailer-scoped identity, independent prices).
    INSERT INTO retailers (name, slug, base_url)
    VALUES ('Card Shop Alpha', tag || '-alpha', 'https://cardshop.invalid')
    RETURNING id INTO STRICT shop_a;

    INSERT INTO retailers (name, slug, base_url)
    VALUES ('Card Shop Beta', tag || '-beta', 'https://othercardshop.invalid')
    RETURNING id INTO STRICT shop_b;

    -- Offer 1 on shared_page_url: Raw NM
    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, offer_key, external_offer_id, title,
        card_name, set_name, collector_number, language, finish,
        is_graded, card_condition, url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        shop_a, card_variant_en_holo, 'POKEMON_CARD', 'charizard-199#en-holo-nm', 'var-nm-101',
        'Charizard ex 199/165 - Scarlet & Violet 151 [Near Mint]',
        'Charizard ex', 'Scarlet & Violet—151', '199/165', 'English', 'Holofoil',
        FALSE, 'NM', shared_page_url, 'MATCH', t, t
    ) RETURNING id INTO STRICT raw_nm_listing;

    -- Offer 2 on the exact same shared_page_url: Raw LP
    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, offer_key, external_offer_id, title,
        card_name, set_name, collector_number, language, finish,
        is_graded, card_condition, url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        shop_a, card_variant_en_holo, 'POKEMON_CARD', 'charizard-199#en-holo-lp', 'var-lp-102',
        'Charizard ex 199/165 - Scarlet & Violet 151 [Lightly Played]',
        'Charizard ex', 'Scarlet & Violet—151', '199/165', 'English', 'Holofoil',
        FALSE, 'LP', shared_page_url, 'MATCH', t, t
    ) RETURNING id INTO STRICT raw_lp_listing;

    -- Offer 3 on the exact same shared_page_url: Graded PSA 10
    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, offer_key, external_offer_id, title,
        card_name, set_name, collector_number, language, finish,
        is_graded, grading_company, grade, url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        shop_a, card_variant_en_holo, 'POKEMON_CARD', 'charizard-199#en-holo-psa10', 'var-psa10-103',
        'Charizard ex 199/165 - Scarlet & Violet 151 [PSA 10]',
        'Charizard ex', 'Scarlet & Violet—151', '199/165', 'English', 'Holofoil',
        TRUE, 'PSA', '10', shared_page_url, 'MATCH', t, t
    ) RETURNING id INTO STRICT graded_psa10_listing;

    IF (SELECT count(*) FROM listings WHERE retailer_id = shop_a AND url = shared_page_url) <> 3 THEN
        RAISE EXCEPTION 'Expected 3 distinct offers sharing one product page URL';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Three distinct offers share one direct product URL', passed;

    -- Same offer_key at same retailer is rejected, but allowed at a different retailer.
    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, is_graded, card_condition,
            url, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, 'POKEMON_CARD', 'charizard-199#en-holo-nm', 'Duplicate Offer Key',
            FALSE, 'NM', shared_page_url, t, t
        );
        RAISE EXCEPTION 'Expected uq_listings_retailer_offer';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_listings_retailer_offer' THEN
            RAISE;
        END IF;
    END;

    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, offer_key, title,
        card_name, set_name, collector_number, language, finish,
        is_graded, card_condition, url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        shop_b, card_variant_en_holo, 'POKEMON_CARD', 'charizard-199#en-holo-nm',
        'Charizard ex 199/165 NM (Beta Shop)',
        'Charizard ex', 'Scarlet & Violet—151', '199/165', 'English', 'Holofoil',
        FALSE, 'NM', 'https://othercardshop.invalid/' || tag || '/charizard', 'MATCH', t, t
    );
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Offer keys are unique per retailer and isolated across retailers', passed;

    -- One scrape job on shared_page_url can record distinct price_history observations for all 3 offers.
    INSERT INTO scrape_jobs (retailer_id, target_url, scheduled_at, next_attempt_at)
    VALUES (shop_a, shared_page_url, t, t)
    RETURNING id INTO STRICT shop_a_job;

    INSERT INTO price_history (
        retailer_id, listing_id, scrape_job_id, price_cents, shipping_cents, currency, in_stock, observed_at
    ) VALUES
        (shop_a, raw_nm_listing, shop_a_job, 19900, 499, 'USD', TRUE, t),
        (shop_a, raw_lp_listing, shop_a_job, 15500, 499, 'USD', TRUE, t),
        (shop_a, graded_psa10_listing, shop_a_job, 52000, 0, 'USD', TRUE, t);

    IF (SELECT count(*) FROM price_history WHERE scrape_job_id = shop_a_job) <> 3 THEN
        RAISE EXCEPTION 'Expected 3 independent price observations from one page job';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Single page scrape job records separate prices for NM, LP, and PSA 10 offers', passed;

    -- 5. Pending raw card with UNKNOWN condition is allowed, but MATCH requires known copy state & identity.
    INSERT INTO listings (
        retailer_id, listing_domain, offer_key, title, is_graded, card_condition,
        url, first_seen_at, last_seen_at
    ) VALUES (
        shop_a, 'POKEMON_CARD', 'pending-card', 'Charizard ex 151',
        FALSE, 'UNKNOWN', shared_page_url || '?variant=pending', t, t
    ) RETURNING id INTO STRICT pending_listing;

    BEGIN
        UPDATE listings
        SET match_status = 'MATCH', variant_id = card_variant_en_holo,
            card_name = 'Charizard ex', set_name = '151', collector_number = '199/165',
            language = 'English', finish = 'Holofoil'
        WHERE id = pending_listing;
        RAISE EXCEPTION 'Expected chk_listings_match_identity for UNKNOWN raw card condition';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_listings_match_identity' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: PENDING raw UNKNOWN allowed, MATCH with UNKNOWN rejected', passed;

    -- 6. Reject all invalid copy states and cross-domain mismatches.
    -- 6a: Raw card missing card_condition
    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, is_graded, card_condition,
            url, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, 'POKEMON_CARD', 'bad-raw-null', 'Bad Raw', FALSE, NULL,
            shared_page_url, t, t
        );
        RAISE EXCEPTION 'Expected chk_listings_domain_fields';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_listings_domain_fields' THEN
            RAISE;
        END IF;
    END;

    -- 6b: Raw card with grading_company/grade set
    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, is_graded, card_condition,
            grading_company, grade, url, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, 'POKEMON_CARD', 'bad-raw-graded', 'Bad Raw Graded', FALSE, 'NM',
            'PSA', '10', shared_page_url, t, t
        );
        RAISE EXCEPTION 'Expected chk_listings_domain_fields';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_listings_domain_fields' THEN
            RAISE;
        END IF;
    END;

    -- 6c: Graded card missing grading_company
    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, is_graded,
            grade, url, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, 'POKEMON_CARD', 'bad-graded-nocompany', 'Bad Graded', TRUE,
            '10', shared_page_url, t, t
        );
        RAISE EXCEPTION 'Expected chk_listings_domain_fields';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_listings_domain_fields' THEN
            RAISE;
        END IF;
    END;

    -- 6d: Graded card missing grade
    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, is_graded,
            grading_company, url, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, 'POKEMON_CARD', 'bad-graded-nograde', 'Bad Graded', TRUE,
            'PSA', shared_page_url, t, t
        );
        RAISE EXCEPTION 'Expected chk_listings_domain_fields';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_listings_domain_fields' THEN
            RAISE;
        END IF;
    END;

    -- 6e: Graded card with raw card_condition also populated
    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, is_graded, card_condition,
            grading_company, grade, url, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, 'POKEMON_CARD', 'bad-graded-with-raw', 'Bad Graded + Raw', TRUE, 'NM',
            'PSA', '10', shared_page_url, t, t
        );
        RAISE EXCEPTION 'Expected chk_listings_domain_fields';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_listings_domain_fields' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Invalid raw/graded copy-state combinations rejected', passed;

    -- 6f: Invalid card_condition enum value and invalid grading_company enum value
    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, is_graded, card_condition,
            url, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, 'POKEMON_CARD', 'bad-cond-enum', 'Bad Cond', FALSE, 'MINT',
            shared_page_url, t, t
        );
        RAISE EXCEPTION 'Expected listings_card_condition_check';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'listings_card_condition_check' THEN
            RAISE;
        END IF;
    END;

    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, is_graded, grading_company, grade,
            url, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, 'POKEMON_CARD', 'bad-grader-enum', 'Bad Grader', TRUE, 'FAKE', '10',
            shared_page_url, t, t
        );
        RAISE EXCEPTION 'Expected listings_grading_company_check';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'listings_grading_company_check' THEN
            RAISE;
        END IF;
    END;

    -- 6g: Cross-domain variant match rejected
    BEGIN
        INSERT INTO listings (
            retailer_id, variant_id, listing_domain, offer_key, title,
            card_name, set_name, collector_number, language, finish,
            is_graded, card_condition, url, match_status, first_seen_at, last_seen_at
        ) VALUES (
            shop_a, sony_variant, 'POKEMON_CARD', 'cross-domain-match', 'Wrong Variant Domain',
            'Charizard ex', '151', '199/165', 'English', 'Holofoil',
            FALSE, 'NM', shared_page_url, 'MATCH', t, t
        );
        RAISE EXCEPTION 'Expected fk_listings_variant_domain';
    EXCEPTION WHEN SQLSTATE '23503' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'fk_listings_variant_domain' THEN
            RAISE;
        END IF;
    END;

    -- 6h: Electronics listing cannot set card copy-state fields
    BEGIN
        INSERT INTO listings (
            retailer_id, listing_domain, offer_key, title, brand, model, color, condition,
            is_graded, grading_company, grade, url, first_seen_at, last_seen_at
        ) VALUES (
            sony_retailer, 'ELECTRONICS', 'sony-graded', 'Graded Headphones',
            'Sony', 'WH1000XM5/B', 'Black', 'NEW',
            TRUE, 'PSA', '10', 'https://audio.invalid/' || tag || '/xm5-bad', t, t
        );
        RAISE EXCEPTION 'Expected chk_listings_domain_fields';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_listings_domain_fields' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Invalid enums, cross-domain matches, and electronics card-field pollution rejected', passed;

    IF passed <> 14 THEN
        RAISE EXCEPTION 'Only % tests completed', passed;
    END IF;
    RAISE NOTICE 'Summary: %/14 passed, 0 failed', passed;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'FAIL at case % or its setup: [%] %', passed + 1, SQLSTATE, SQLERRM;
    RAISE NOTICE 'Summary: % passed, 1 failed, % remaining', passed, 13 - passed;
    RAISE;
END;
$tests$;

ROLLBACK;
