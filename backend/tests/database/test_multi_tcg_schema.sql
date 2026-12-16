\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = public, pg_catalog;

DO $tests$
DECLARE
    tag text := 'multi-tcg-' || txid_current();
    t timestamptz := transaction_timestamp();
    shop bigint;
    job_id bigint;
    mtg_product bigint;
    mtg_variant bigint;
    lor_product bigint;
    lor_variant bigint;
    sealed_product bigint;
    sealed_variant bigint;
    l_raw bigint;
    l_graded bigint;
    l_sealed bigint;
    l_accessory bigint;
    l_unknown_curr bigint;
    actual_constraint text;
    passed integer := 0;
BEGIN
    INSERT INTO retailers (name, slug, base_url, catalog_url, platform)
    VALUES ('Multi TCG Store', tag || '-store', 'https://multitcg.invalid', 'https://multitcg.invalid/collections/all', 'SHOPIFY')
    RETURNING id INTO STRICT shop;

    INSERT INTO scrape_jobs (retailer_id, target_url, scheduled_at, next_attempt_at)
    VALUES (shop, 'https://multitcg.invalid/products.json', t, t)
    RETURNING id INTO STRICT job_id;

    -- 1. Multi-TCG single (MTG) + graded copy state on the same canonical SINGLE catalog item.
    INSERT INTO products (product_type, name) VALUES ('TCG', 'Mana Crypt') RETURNING id INTO STRICT mtg_product;
    INSERT INTO tcg_items (
        product_id, game, product_category, name, normalized_name,
        set_code, normalized_set_code, set_name, normalized_set_name,
        collector_number, normalized_collector_number
    ) VALUES (
        mtg_product, 'MTG', 'SINGLE', 'Mana Crypt', 'mana crypt',
        'EMA-' || tag, 'ema-' || tag, 'Eternal Masters', 'eternal masters',
        '225', '225'
    );
    INSERT INTO product_variants (product_id, product_type) VALUES (mtg_product, 'TCG') RETURNING id INTO STRICT mtg_variant;
    INSERT INTO tcg_item_variants (variant_id, product_id, language, normalized_language, finish, normalized_finish)
    VALUES (mtg_variant, mtg_product, 'English', 'en', 'Non-Foil', 'non-foil');

    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, game, product_category, offer_key, title,
        card_name, set_code, set_name, collector_number, language, finish,
        is_graded, card_condition, condition, url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        shop, mtg_variant, 'TCG', 'MTG', 'SINGLE', 'mtg-raw', 'Mana Crypt (EMA) NM',
        'Mana Crypt', 'EMA-' || tag, 'Eternal Masters', '225', 'English', 'Non-Foil',
        FALSE, 'NM', 'UNKNOWN', 'https://multitcg.invalid/mana-crypt', 'MATCH', t, t
    ) RETURNING id INTO STRICT l_raw;

    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, game, product_category, offer_key, title,
        card_name, set_code, set_name, collector_number, language, finish,
        is_graded, grading_company, grade, condition, url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        shop, mtg_variant, 'TCG', 'MTG', 'SINGLE', 'mtg-psa10', 'Mana Crypt (EMA) PSA 10',
        'Mana Crypt', 'EMA-' || tag, 'Eternal Masters', '225', 'English', 'Non-Foil',
        TRUE, 'PSA', '10', 'UNKNOWN', 'https://multitcg.invalid/mana-crypt-psa10', 'MATCH', t, t
    ) RETURNING id INTO STRICT l_graded;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: MTG single supports raw and graded copy states on one canonical SINGLE variant', passed;

    -- 2. Lorcana single + Sealed product.
    INSERT INTO products (product_type, name) VALUES ('TCG', 'Buzz Lightyear - On the Way') RETURNING id INTO STRICT lor_product;
    INSERT INTO tcg_items (
        product_id, game, product_category, name, normalized_name,
        set_name, normalized_set_name, collector_number, normalized_collector_number
    ) VALUES (
        lor_product, 'LORCANA', 'SINGLE', 'Buzz Lightyear - On the Way', 'buzz lightyear - on the way',
        'Promo Cards-' || tag, 'promo cards-' || tag, '56', '56'
    );
    INSERT INTO product_variants (product_id, product_type) VALUES (lor_product, 'TCG') RETURNING id INTO STRICT lor_variant;
    INSERT INTO tcg_item_variants (variant_id, product_id, language, normalized_language, finish, normalized_finish)
    VALUES (lor_variant, lor_product, 'English', 'en', 'Holofoil', 'holofoil');

    INSERT INTO products (product_type, name) VALUES ('TCG', 'OP-05 Booster Box') RETURNING id INTO STRICT sealed_product;
    INSERT INTO tcg_items (
        product_id, game, product_category, name, normalized_name, set_code, normalized_set_code
    ) VALUES (
        sealed_product, 'ONE_PIECE', 'SEALED', 'OP-05 Booster Box ' || tag, 'op-05 booster box ' || tag, 'OP05', 'op05'
    );
    INSERT INTO product_variants (product_id, product_type) VALUES (sealed_product, 'TCG') RETURNING id INTO STRICT sealed_variant;
    INSERT INTO tcg_item_variants (variant_id, product_id, language, normalized_language, finish, normalized_finish)
    VALUES (sealed_variant, sealed_product, 'English', 'en', NULL, '');

    INSERT INTO listings (
        retailer_id, variant_id, listing_domain, game, product_category, offer_key, title,
        set_code, language, is_graded, card_condition, condition, url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        shop, sealed_variant, 'TCG', 'ONE_PIECE', 'SEALED', 'op05-box', 'OP-05 Booster Box English',
        'OP05', 'English', FALSE, 'SEALED', 'UNKNOWN', 'https://multitcg.invalid/op05-box', 'MATCH', t, t
    ) RETURNING id INTO STRICT l_sealed;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Lorcana single and One Piece sealed product saved', passed;

    -- 3. Accessory saved as PENDING/excluded and rejected from MATCH.
    INSERT INTO listings (
        retailer_id, listing_domain, game, product_category, offer_key, title,
        is_graded, condition, url, match_status, is_active, first_seen_at, last_seen_at
    ) VALUES (
        shop, 'TCG', 'OTHER', 'ACCESSORY', 'katana-sleeves', 'Katana Sleeves 100ct',
        FALSE, 'UNKNOWN', 'https://multitcg.invalid/katana', 'PENDING', FALSE, t, t
    ) RETURNING id INTO STRICT l_accessory;

    BEGIN
        UPDATE listings SET match_status = 'MATCH', variant_id = mtg_variant WHERE id = l_accessory;
        RAISE EXCEPTION 'Expected chk_listings_match_identity for ACCESSORY MATCH';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'chk_listings_match_identity' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Accessory listing saved as non-matched and blocked from MATCH', passed;

    -- 4. Retain offer with UNKNOWN currency in price_history while rejecting lowercase invalid currency.
    INSERT INTO listings (
        retailer_id, listing_domain, game, product_category, offer_key, title,
        is_graded, card_condition, condition, url, match_status, first_seen_at, last_seen_at
    ) VALUES (
        shop, 'TCG', 'POKEMON', 'SINGLE', 'unknown-curr', 'Pikachu Promo',
        FALSE, 'UNKNOWN', 'UNKNOWN', 'https://multitcg.invalid/pikachu', 'PENDING', t, t
    ) RETURNING id INTO STRICT l_unknown_curr;

    INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents, shipping_cents, currency, in_stock, observed_at)
    VALUES
        (shop, l_raw, job_id, 9500, NULL, 'USD', TRUE, t),
        (shop, l_graded, job_id, 25000, NULL, 'USD', TRUE, t),
        (shop, l_sealed, job_id, 13999, NULL, 'USD', TRUE, t),
        (shop, l_accessory, job_id, 1199, NULL, 'USD', TRUE, t),
        (shop, l_unknown_curr, job_id, 1250, NULL, 'UNKNOWN', NULL, t);

    IF NOT EXISTS (SELECT 1 FROM price_history WHERE listing_id = l_unknown_curr AND currency = 'UNKNOWN') THEN
        RAISE EXCEPTION 'Expected UNKNOWN currency observation to be retained';
    END IF;

    BEGIN
        INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents, currency, observed_at)
        VALUES (shop, l_raw, job_id, 100, 'usd', t);
        RAISE EXCEPTION 'Expected price_history_currency_check for lowercase usd';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'price_history_currency_check' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: UNKNOWN currency retained for review while invalid currencies remain rejected', passed;

    IF passed <> 4 THEN
        RAISE EXCEPTION 'Only % tests completed', passed;
    END IF;
    RAISE NOTICE 'Summary: %/4 passed, 0 failed', passed;
END;
$tests$;

ROLLBACK;
