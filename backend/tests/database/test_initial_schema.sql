\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = public, pg_catalog;

DO $tests$
DECLARE
    tag text := 'schema-test-' || txid_current();
    title_text text := 'Sony WH-1000XM5';
    model_key text := 'wh1000xm5/b-' || tag;
    page text := 'https://example.invalid/' || tag;
    t timestamptz := transaction_timestamp();
    p bigint;
    v bigint;
    a bigint;
    b bigint;
    offer bigint;
    j1 bigint;
    j2 bigint;
    j3 bigint;
    other_job bigint;
    first_price bigint;
    second_price bigint;
    latest bigint;
    older_price bigint;
    actual_constraint text;
    passed integer := 0;
BEGIN
    INSERT INTO products (name, brand, model, normalized_brand, normalized_model)
    VALUES (title_text, 'Sony', 'WH1000XM5/B', 'sony', model_key)
    RETURNING id INTO STRICT p;
    IF NOT EXISTS (SELECT FROM products WHERE id = p AND name = title_text) THEN
        RAISE EXCEPTION 'Product missing';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Valid product', passed;

    BEGIN
        INSERT INTO products (name, brand, model, normalized_brand, normalized_model)
        VALUES ('Sony XM5', 'SONY', 'WH-1000XM5/B', 'sony', model_key);
        RAISE EXCEPTION 'Duplicate normalized product: expected 23505 (uq_products_identity)';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_products_identity' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Duplicate normalized product', passed;

    INSERT INTO product_variants (product_id, color, normalized_color)
    VALUES (p, 'Black', 'black') RETURNING id INTO STRICT v;

    BEGIN
        INSERT INTO product_variants (product_id, color, normalized_color)
        VALUES (p, 'BLACK', 'black');
        RAISE EXCEPTION 'Duplicate variant: expected 23505 (uq_product_variants_identity)';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_product_variants_identity' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Duplicate variant', passed;

    INSERT INTO retailers (name, slug) VALUES ('Test Aspen', tag || '-a') RETURNING id INTO STRICT a;
    INSERT INTO retailers (name, slug) VALUES ('Test Cedar', tag || '-b') RETURNING id INTO STRICT b;

    BEGIN
        INSERT INTO retailers (name, slug) VALUES ('Test Driftwave', tag || '-a');
        RAISE EXCEPTION 'Duplicate retailer slug: expected 23505 (uq_retailers_slug)';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_retailers_slug' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Duplicate retailer slug', passed;

    INSERT INTO listings (retailer_id, offer_key, title, brand, model, color, condition,
                          url, first_seen_at, last_seen_at)
    VALUES (a, 'xm5-black', title_text, 'Sony', 'WH1000XM5/B', 'Black', 'NEW', page, t, t)
    RETURNING id INTO STRICT offer;

    BEGIN
        INSERT INTO listings (retailer_id, offer_key, title, url, first_seen_at, last_seen_at)
        VALUES (a, 'xm5-black', title_text, page, t, t);
        RAISE EXCEPTION 'Duplicate retailer offer: expected 23505 (uq_listings_retailer_offer)';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_listings_retailer_offer' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Duplicate retailer offer', passed;

    BEGIN
        UPDATE listings SET match_status = 'MATCH' WHERE id = offer;
        RAISE EXCEPTION 'MATCH without variant: expected 23514 (listings_check1)';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'listings_check1' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: MATCH without variant', passed;

    UPDATE listings SET match_status = 'MATCH', variant_id = v WHERE id = offer;
    IF NOT EXISTS (SELECT FROM listings WHERE id = offer AND match_status = 'MATCH'
                   AND variant_id = v AND reference_listing_id IS NULL) THEN
        RAISE EXCEPTION 'Independent match missing';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Independent MATCH', passed;

    BEGIN
        UPDATE listings SET reference_listing_id = id WHERE id = offer;
        RAISE EXCEPTION 'Self-reference: expected 23514 (listings_check)';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'listings_check' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Self-reference', passed;

    BEGIN
        UPDATE listings SET condition = 'BROKEN' WHERE id = offer;
        RAISE EXCEPTION 'Invalid condition: expected 23514 (listings_condition_check)';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'listings_condition_check' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Invalid condition', passed;

    BEGIN
        UPDATE listings SET match_status = 'INVALID', variant_id = NULL WHERE id = offer;
        RAISE EXCEPTION 'Invalid match status: expected 23514 (listings_match_status_check)';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'listings_match_status_check' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Invalid match status', passed;

    INSERT INTO scrape_jobs (retailer_id, target_url, scheduled_at, next_attempt_at)
    VALUES (a, page, t - interval '0 hours', t) RETURNING id INTO STRICT j1;
    INSERT INTO scrape_jobs (retailer_id, target_url, scheduled_at, next_attempt_at)
    VALUES (a, page, t - interval '1 hours', t) RETURNING id INTO STRICT j2;
    INSERT INTO scrape_jobs (retailer_id, target_url, scheduled_at, next_attempt_at)
    VALUES (a, page, t - interval '2 hours', t) RETURNING id INTO STRICT j3;
    INSERT INTO scrape_jobs (retailer_id, target_url, scheduled_at, next_attempt_at)
    VALUES (b, page, t - interval '3 hours', t) RETURNING id INTO STRICT other_job;

    BEGIN
        INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                                   shipping_cents, currency, in_stock, observed_at)
        VALUES (a, offer, j1, -1, 0, 'USD', TRUE, t);
        RAISE EXCEPTION 'Negative price: expected 23514 (price_history_price_cents_check)';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'price_history_price_cents_check' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Negative price', passed;

    BEGIN
        INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                                   shipping_cents, currency, in_stock, observed_at)
        VALUES (a, offer, j1, 29000, -1, 'USD', TRUE, t);
        RAISE EXCEPTION 'Negative shipping: expected 23514 (price_history_shipping_cents_check)';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'price_history_shipping_cents_check' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Negative shipping', passed;

    INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                               shipping_cents, currency, in_stock, observed_at)
    VALUES (a, offer, j1, 29000, NULL, 'USD', TRUE, t)
    RETURNING id INTO STRICT first_price;
    IF NOT EXISTS (SELECT FROM price_history WHERE id = first_price AND shipping_cents IS NULL) THEN
        RAISE EXCEPTION 'Expected NULL shipping';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Nullable shipping', passed;

    INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                               shipping_cents, currency, in_stock, observed_at)
    VALUES (a, offer, j2, 30500, 0, 'USD', NULL, t)
    RETURNING id INTO STRICT second_price;
    IF NOT EXISTS (SELECT FROM price_history WHERE id = second_price AND in_stock IS NULL) THEN
        RAISE EXCEPTION 'Expected NULL stock';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Nullable stock', passed;

    BEGIN
        INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                                   shipping_cents, currency, in_stock, observed_at)
        VALUES (a, offer, j3, 29000, 500, 'usd', TRUE, t);
        RAISE EXCEPTION 'Invalid currency: expected 23514 (price_history_currency_check)';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'price_history_currency_check' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Invalid currency', passed;

    BEGIN
        INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                                   shipping_cents, currency, in_stock, observed_at)
        VALUES (a, offer, other_job, 29000, 500, 'USD', TRUE, t);
        RAISE EXCEPTION 'Cross-retailer observation: expected 23503 (fk_price_history_job_retailer)';
    EXCEPTION WHEN SQLSTATE '23503' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'fk_price_history_job_retailer' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Cross-retailer observation', passed;

    BEGIN
        INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                                   shipping_cents, currency, in_stock, observed_at)
        VALUES (a, offer, j1, 29500, 500, 'USD', TRUE, t + interval '1 minute');
        RAISE EXCEPTION 'Duplicate observation: expected 23505 (uq_price_history_listing_job)';
    EXCEPTION WHEN SQLSTATE '23505' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'uq_price_history_listing_job' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Duplicate observation', passed;

    INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                               shipping_cents, currency, in_stock, observed_at)
    VALUES (a, offer, j1, 29500, 500, 'USD', TRUE, t + interval '1 minute')
    ON CONFLICT (listing_id, scrape_job_id) DO NOTHING;
    IF FOUND OR NOT EXISTS (SELECT FROM price_history WHERE id = first_price
                            AND price_cents = 29000 AND shipping_cents IS NULL AND observed_at = t) THEN
        RAISE EXCEPTION 'Retry changed history';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Retry-safe ON CONFLICT', passed;

    IF (SELECT count(DISTINCT scrape_job_id) FROM price_history
        WHERE listing_id = offer AND observed_at = t) <> 2 THEN
        RAISE EXCEPTION 'Expected two jobs at the same timestamp';
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Shared timestamp across jobs', passed;

    BEGIN
        UPDATE scrape_jobs SET status = 'RUNNING' WHERE id = j3;
        RAISE EXCEPTION 'Invalid running job: expected 23514 (scrape_jobs_check3)';
    EXCEPTION WHEN SQLSTATE '23514' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'scrape_jobs_check3' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Invalid running job', passed;

    BEGIN
        INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                                   shipping_cents, currency, in_stock, observed_at)
        VALUES (b, offer, other_job, 29000, 500, 'USD', TRUE, t);
        RAISE EXCEPTION 'Listing foreign key integrity: expected 23503 (fk_price_history_listing_retailer)';
    EXCEPTION WHEN SQLSTATE '23503' THEN
        GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
        IF actual_constraint IS DISTINCT FROM 'fk_price_history_listing_retailer' THEN
            RAISE;
        END IF;
    END;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Listing foreign key integrity', passed;

    INSERT INTO price_history (retailer_id, listing_id, scrape_job_id, price_cents,
                               shipping_cents, currency, in_stock, observed_at)
    VALUES (a, offer, j3, 31000, 0, 'USD', TRUE, t - interval '1 hour')
    RETURNING id INTO STRICT older_price;
    SELECT id INTO STRICT latest FROM price_history
    WHERE listing_id = offer ORDER BY observed_at DESC, id DESC LIMIT 1;
    IF latest IS DISTINCT FROM second_price THEN
        RAISE EXCEPTION 'Expected latest observation %, got %', second_price, latest;
    END IF;
    passed := passed + 1;
    RAISE NOTICE 'PASS %: Latest price with timestamp tie and late arrival', passed;

    IF passed <> 22 THEN
        RAISE EXCEPTION 'Only % tests completed', passed;
    END IF;
    RAISE NOTICE 'Summary: %/22 passed, 0 failed', passed;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'FAIL at case % or its setup: [%] %', passed + 1, SQLSTATE, SQLERRM;
    RAISE NOTICE 'Summary: % passed, 1 failed, % remaining', passed, 21 - passed;
    RAISE;
END;
$tests$;

ROLLBACK;
