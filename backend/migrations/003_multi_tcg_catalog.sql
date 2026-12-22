BEGIN;

-- 1. Extend retailers with optional discovery metadata columns.
ALTER TABLE retailers
    ADD COLUMN catalog_url TEXT CHECK (catalog_url ~* '^https?://'),
    ADD COLUMN exact_product_url TEXT CHECK (exact_product_url ~* '^https?://'),
    ADD COLUMN feed_url TEXT CHECK (feed_url ~* '^https?://'),
    ADD COLUMN platform TEXT NOT NULL DEFAULT 'UNKNOWN'
        CHECK (platform IN ('SHOPIFY', 'BIGCOMMERCE', 'WOOCOMMERCE', 'CRYSTALCOMMERCE', 'UNKNOWN'));

-- 2. Generalize products to support multi-TCG catalog items alongside ELECTRONICS and POKEMON_CARD.
ALTER TABLE products
    DROP CONSTRAINT products_product_type_check,
    ADD CONSTRAINT products_product_type_check
        CHECK (product_type IN ('ELECTRONICS', 'POKEMON_CARD', 'TCG')),
    DROP CONSTRAINT chk_products_domain_fields,
    ADD CONSTRAINT chk_products_domain_fields CHECK (
        (
            product_type = 'ELECTRONICS'
            AND brand IS NOT NULL
            AND model IS NOT NULL
            AND normalized_brand IS NOT NULL
            AND normalized_model IS NOT NULL
        )
        OR
        (
            product_type IN ('POKEMON_CARD', 'TCG')
            AND brand IS NULL
            AND model IS NULL
            AND normalized_brand IS NULL
            AND normalized_model IS NULL
        )
    );

CREATE TABLE tcg_items (
    product_id BIGINT PRIMARY KEY,
    product_type TEXT NOT NULL DEFAULT 'TCG'
        CHECK (product_type = 'TCG'),
    game TEXT NOT NULL
        CHECK (game IN (
            'POKEMON', 'MTG', 'LORCANA', 'ONE_PIECE', 'YUGIOH',
            'STAR_WARS_UNLIMITED', 'FLESH_AND_BLOOD', 'CYBERPUNK',
            'STAR_TREK', 'RIFTBOUND', 'OTHER'
        )),
    product_category TEXT NOT NULL
        CHECK (product_category IN ('SINGLE', 'SEALED')),
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    normalized_name TEXT NOT NULL CHECK (btrim(normalized_name) <> ''),
    set_code TEXT CHECK (btrim(set_code) <> ''),
    normalized_set_code TEXT CHECK (btrim(normalized_set_code) <> ''),
    set_name TEXT CHECK (btrim(set_name) <> ''),
    normalized_set_name TEXT CHECK (btrim(normalized_set_name) <> ''),
    collector_number TEXT CHECK (btrim(collector_number) <> ''),
    normalized_collector_number TEXT CHECK (btrim(normalized_collector_number) <> ''),
    rarity TEXT CHECK (btrim(rarity) <> ''),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_tcg_items_product
        FOREIGN KEY (product_id, product_type)
        REFERENCES products(id, product_type) ON DELETE RESTRICT,
    CONSTRAINT chk_tcg_items_category_fields CHECK (
        (
            product_category = 'SINGLE'
            AND collector_number IS NOT NULL
            AND normalized_collector_number IS NOT NULL
            AND (
                (set_code IS NOT NULL AND normalized_set_code IS NOT NULL)
                OR
                (set_name IS NOT NULL AND normalized_set_name IS NOT NULL)
            )
        )
        OR
        (
            product_category = 'SEALED'
            AND collector_number IS NULL
            AND normalized_collector_number IS NULL
        )
    ),
    CHECK (updated_at >= created_at)
);

CREATE UNIQUE INDEX uq_tcg_items_single_identity
    ON tcg_items (
        game,
        COALESCE(normalized_set_code, normalized_set_name),
        normalized_collector_number,
        normalized_name
    )
    WHERE product_category = 'SINGLE';

CREATE UNIQUE INDEX uq_tcg_items_sealed_identity
    ON tcg_items (game, normalized_name)
    WHERE product_category = 'SEALED';

CREATE INDEX idx_tcg_items_name ON tcg_items (normalized_name);
CREATE INDEX idx_tcg_items_number ON tcg_items (normalized_collector_number)
    WHERE product_category = 'SINGLE';

-- 3. Generalize product_variants and add tcg_item_variants (language + finish).
ALTER TABLE product_variants
    DROP CONSTRAINT product_variants_product_type_check,
    ADD CONSTRAINT product_variants_product_type_check
        CHECK (product_type IN ('ELECTRONICS', 'POKEMON_CARD', 'TCG')),
    DROP CONSTRAINT chk_product_variants_domain_fields,
    ADD CONSTRAINT chk_product_variants_domain_fields CHECK (
        (
            product_type = 'ELECTRONICS'
            AND color IS NOT NULL
            AND normalized_color IS NOT NULL
        )
        OR
        (
            product_type IN ('POKEMON_CARD', 'TCG')
            AND color IS NULL
            AND normalized_color IS NULL
        )
    );

CREATE TABLE tcg_item_variants (
    variant_id BIGINT PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES tcg_items(product_id) ON DELETE RESTRICT,
    product_type TEXT NOT NULL DEFAULT 'TCG'
        CHECK (product_type = 'TCG'),
    language TEXT CHECK (btrim(language) <> ''),
    normalized_language TEXT NOT NULL DEFAULT '',
    finish TEXT CHECK (btrim(finish) <> ''),
    normalized_finish TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_tcg_item_variants_variant
        FOREIGN KEY (variant_id, product_id, product_type)
        REFERENCES product_variants(id, product_id, product_type) ON DELETE RESTRICT,
    CONSTRAINT chk_tcg_item_variants_norm CHECK (
        ((language IS NULL) = (normalized_language = ''))
        AND ((finish IS NULL) = (normalized_finish = ''))
    ),
    CONSTRAINT uq_tcg_item_variants_identity
        UNIQUE (product_id, normalized_language, normalized_finish),
    CHECK (updated_at >= created_at)
);

-- 4. Extend listings with game, product_category, set_code, and TCG domain rules.
--    Keep grading as copy state (is_graded, grading_company, grade).
ALTER TABLE listings
    ADD COLUMN game TEXT
        CHECK (game IN (
            'POKEMON', 'MTG', 'LORCANA', 'ONE_PIECE', 'YUGIOH',
            'STAR_WARS_UNLIMITED', 'FLESH_AND_BLOOD', 'CYBERPUNK',
            'STAR_TREK', 'RIFTBOUND', 'OTHER', 'UNKNOWN'
        )),
    ADD COLUMN product_category TEXT
        CHECK (product_category IN ('SINGLE', 'SEALED', 'ACCESSORY', 'UNKNOWN')),
    ADD COLUMN set_code TEXT CHECK (btrim(set_code) <> '');

-- Backfill existing POKEMON_CARD rows cleanly before enforcing updated checks.
UPDATE listings
SET game = 'POKEMON',
    product_category = 'SINGLE'
WHERE listing_domain = 'POKEMON_CARD'
  AND (game IS NULL OR product_category IS NULL);

ALTER TABLE listings
    DROP CONSTRAINT listings_listing_domain_check,
    ADD CONSTRAINT listings_listing_domain_check
        CHECK (listing_domain IN ('ELECTRONICS', 'POKEMON_CARD', 'TCG')),
    DROP CONSTRAINT chk_listings_domain_fields,
    ADD CONSTRAINT chk_listings_domain_fields CHECK (
        (
            listing_domain = 'ELECTRONICS'
            AND is_graded = FALSE
            AND game IS NULL
            AND product_category IS NULL
            AND set_code IS NULL
            AND card_name IS NULL
            AND set_name IS NULL
            AND collector_number IS NULL
            AND language IS NULL
            AND finish IS NULL
            AND card_condition IS NULL
            AND grading_company IS NULL
            AND grade IS NULL
        )
        OR
        (
            listing_domain = 'POKEMON_CARD'
            AND brand IS NULL
            AND model IS NULL
            AND color IS NULL
            AND condition = 'UNKNOWN'
            AND (game IS NULL OR game = 'POKEMON')
            AND (product_category IS NULL OR product_category = 'SINGLE')
            AND (
                (
                    is_graded = FALSE
                    AND card_condition IS NOT NULL
                    AND grading_company IS NULL
                    AND grade IS NULL
                )
                OR
                (
                    is_graded = TRUE
                    AND card_condition IS NULL
                    AND grading_company IS NOT NULL
                    AND grade IS NOT NULL
                )
            )
        )
        OR
        (
            listing_domain = 'TCG'
            AND brand IS NULL
            AND model IS NULL
            AND color IS NULL
            AND condition = 'UNKNOWN'
            AND game IS NOT NULL
            AND product_category IS NOT NULL
            AND (
                (
                    product_category = 'SINGLE'
                    AND (
                        (
                            is_graded = FALSE
                            AND card_condition IS NOT NULL
                            AND card_condition <> 'SEALED'
                            AND grading_company IS NULL
                            AND grade IS NULL
                        )
                        OR
                        (
                            is_graded = TRUE
                            AND card_condition IS NULL
                            AND grading_company IS NOT NULL
                            AND grade IS NOT NULL
                        )
                    )
                )
                OR
                (
                    product_category = 'SEALED'
                    AND is_graded = FALSE
                    AND grading_company IS NULL
                    AND grade IS NULL
                    AND (card_condition IS NULL OR card_condition IN ('SEALED', 'UNKNOWN'))
                )
                OR
                (
                    product_category IN ('ACCESSORY', 'UNKNOWN')
                    AND is_graded = FALSE
                    AND grading_company IS NULL
                    AND grade IS NULL
                    AND (card_condition IS NULL OR card_condition = 'UNKNOWN')
                )
            )
        )
    ),
    DROP CONSTRAINT chk_listings_match_identity,
    ADD CONSTRAINT chk_listings_match_identity CHECK (
        match_status <> 'MATCH'
        OR
        (
            listing_domain = 'ELECTRONICS'
            AND brand IS NOT NULL
            AND model IS NOT NULL
            AND color IS NOT NULL
            AND condition <> 'UNKNOWN'
        )
        OR
        (
            listing_domain = 'POKEMON_CARD'
            AND card_name IS NOT NULL
            AND set_name IS NOT NULL
            AND collector_number IS NOT NULL
            AND language IS NOT NULL
            AND finish IS NOT NULL
            AND (is_graded = TRUE OR card_condition <> 'UNKNOWN')
        )
        OR
        (
            listing_domain = 'TCG'
            AND game <> 'UNKNOWN'
            AND (
                (
                    product_category = 'SINGLE'
                    AND card_name IS NOT NULL
                    AND (set_name IS NOT NULL OR set_code IS NOT NULL)
                    AND collector_number IS NOT NULL
                    AND language IS NOT NULL
                    AND finish IS NOT NULL
                    AND (is_graded = TRUE OR card_condition <> 'UNKNOWN')
                )
                OR
                (
                    product_category = 'SEALED'
                    AND language IS NOT NULL
                    AND card_condition = 'SEALED'
                )
            )
        )
    );

CREATE INDEX idx_listings_tcg_active_matched
    ON listings (variant_id, game, product_category, is_graded, card_condition, grading_company, grade)
    WHERE is_active AND match_status = 'MATCH' AND listing_domain = 'TCG';

CREATE INDEX idx_listings_tcg_pending_review
    ON listings (game, product_category, last_seen_at DESC)
    WHERE listing_domain IN ('POKEMON_CARD', 'TCG') AND match_status = 'PENDING';

-- 5. Allow UNKNOWN currency in price_history so unknown-currency offers are retained for review.
ALTER TABLE price_history
    ALTER COLUMN currency TYPE TEXT,
    DROP CONSTRAINT price_history_currency_check,
    ADD CONSTRAINT price_history_currency_check
        CHECK (currency ~ '^[A-Z]{3}$' OR currency = 'UNKNOWN');

COMMIT;
