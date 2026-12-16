BEGIN;

-- 1. Generalize products to support both electronics and Pokémon card prints.
ALTER TABLE products
    ADD COLUMN product_type TEXT NOT NULL DEFAULT 'ELECTRONICS'
        CHECK (product_type IN ('ELECTRONICS', 'POKEMON_CARD')),
    ALTER COLUMN brand DROP NOT NULL,
    ALTER COLUMN model DROP NOT NULL,
    ALTER COLUMN normalized_brand DROP NOT NULL,
    ALTER COLUMN normalized_model DROP NOT NULL;

ALTER TABLE products
    DROP CONSTRAINT uq_products_identity,
    ADD CONSTRAINT uq_products_id_type UNIQUE (id, product_type),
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
            product_type = 'POKEMON_CARD'
            AND brand IS NULL
            AND model IS NULL
            AND normalized_brand IS NULL
            AND normalized_model IS NULL
        )
    );

DROP INDEX idx_products_model;

CREATE INDEX idx_products_model
    ON products (normalized_model)
    WHERE product_type = 'ELECTRONICS';

CREATE UNIQUE INDEX uq_products_electronics_identity
    ON products (normalized_brand, normalized_model)
    WHERE product_type = 'ELECTRONICS';

CREATE TABLE pokemon_card_prints (
    product_id BIGINT PRIMARY KEY,
    product_type TEXT NOT NULL DEFAULT 'POKEMON_CARD'
        CHECK (product_type = 'POKEMON_CARD'),
    card_name TEXT NOT NULL CHECK (btrim(card_name) <> ''),
    normalized_card_name TEXT NOT NULL CHECK (btrim(normalized_card_name) <> ''),
    set_code TEXT NOT NULL CHECK (btrim(set_code) <> ''),
    normalized_set_code TEXT NOT NULL CHECK (btrim(normalized_set_code) <> ''),
    set_name TEXT NOT NULL CHECK (btrim(set_name) <> ''),
    collector_number TEXT NOT NULL CHECK (btrim(collector_number) <> ''),
    normalized_collector_number TEXT NOT NULL CHECK (btrim(normalized_collector_number) <> ''),
    rarity TEXT CHECK (btrim(rarity) <> ''),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_pokemon_card_prints_product
        FOREIGN KEY (product_id, product_type)
        REFERENCES products(id, product_type) ON DELETE RESTRICT,
    CONSTRAINT uq_pokemon_card_prints_identity
        UNIQUE (normalized_set_code, normalized_collector_number),
    CHECK (updated_at >= created_at)
);

CREATE INDEX idx_pokemon_card_prints_name
    ON pokemon_card_prints (normalized_card_name);

CREATE INDEX idx_pokemon_card_prints_number
    ON pokemon_card_prints (normalized_collector_number);

-- 2. Generalize product_variants and add language + finish variants for cards.
ALTER TABLE product_variants
    ADD COLUMN product_type TEXT NOT NULL DEFAULT 'ELECTRONICS'
        CHECK (product_type IN ('ELECTRONICS', 'POKEMON_CARD')),
    ALTER COLUMN color DROP NOT NULL,
    ALTER COLUMN normalized_color DROP NOT NULL;

ALTER TABLE product_variants
    DROP CONSTRAINT uq_product_variants_identity,
    ADD CONSTRAINT fk_product_variants_product_type
        FOREIGN KEY (product_id, product_type)
        REFERENCES products(id, product_type) ON DELETE RESTRICT,
    ADD CONSTRAINT uq_product_variants_id_type UNIQUE (id, product_type),
    ADD CONSTRAINT uq_product_variants_id_product_type UNIQUE (id, product_id, product_type),
    ADD CONSTRAINT chk_product_variants_domain_fields CHECK (
        (
            product_type = 'ELECTRONICS'
            AND color IS NOT NULL
            AND normalized_color IS NOT NULL
        )
        OR
        (
            product_type = 'POKEMON_CARD'
            AND color IS NULL
            AND normalized_color IS NULL
        )
    );

CREATE UNIQUE INDEX uq_product_variants_electronics_identity
    ON product_variants (product_id, normalized_color)
    WHERE product_type = 'ELECTRONICS';

CREATE TABLE pokemon_card_variants (
    variant_id BIGINT PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES pokemon_card_prints(product_id) ON DELETE RESTRICT,
    product_type TEXT NOT NULL DEFAULT 'POKEMON_CARD'
        CHECK (product_type = 'POKEMON_CARD'),
    language TEXT NOT NULL CHECK (btrim(language) <> ''),
    normalized_language TEXT NOT NULL CHECK (btrim(normalized_language) <> ''),
    finish TEXT NOT NULL CHECK (btrim(finish) <> ''),
    normalized_finish TEXT NOT NULL CHECK (btrim(normalized_finish) <> ''),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_pokemon_card_variants_variant
        FOREIGN KEY (variant_id, product_id, product_type)
        REFERENCES product_variants(id, product_id, product_type) ON DELETE RESTRICT,
    CONSTRAINT uq_pokemon_card_variants_identity
        UNIQUE (product_id, normalized_language, normalized_finish),
    CHECK (updated_at >= created_at)
);

-- 3. Extend listings with domain tagging, card copy state, and multi-offer page support.
ALTER TABLE listings
    ADD COLUMN listing_domain TEXT NOT NULL DEFAULT 'ELECTRONICS'
        CHECK (listing_domain IN ('ELECTRONICS', 'POKEMON_CARD')),
    ADD COLUMN external_offer_id TEXT CHECK (btrim(external_offer_id) <> ''),
    ADD COLUMN card_name TEXT CHECK (btrim(card_name) <> ''),
    ADD COLUMN set_name TEXT CHECK (btrim(set_name) <> ''),
    ADD COLUMN collector_number TEXT CHECK (btrim(collector_number) <> ''),
    ADD COLUMN language TEXT CHECK (btrim(language) <> ''),
    ADD COLUMN finish TEXT CHECK (btrim(finish) <> ''),
    ADD COLUMN is_graded BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN card_condition TEXT
        CHECK (card_condition IN ('NM', 'LP', 'MP', 'HP', 'DMG', 'SEALED', 'UNKNOWN')),
    ADD COLUMN grading_company TEXT
        CHECK (grading_company IN ('PSA', 'BGS', 'CGC', 'SGC', 'TAG', 'ACE', 'OTHER')),
    ADD COLUMN grade TEXT CHECK (btrim(grade) <> '');

ALTER TABLE listings
    DROP CONSTRAINT listings_check4,
    ADD CONSTRAINT fk_listings_variant_domain
        FOREIGN KEY (variant_id, listing_domain)
        REFERENCES product_variants(id, product_type) ON DELETE RESTRICT,
    ADD CONSTRAINT chk_listings_domain_fields CHECK (
        (
            listing_domain = 'ELECTRONICS'
            AND is_graded = FALSE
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
    ),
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
    );

CREATE INDEX idx_listings_retailer_url
    ON listings (retailer_id, url);

CREATE INDEX idx_listings_pokemon_active_matched
    ON listings (variant_id, is_graded, card_condition, grading_company, grade)
    WHERE is_active AND match_status = 'MATCH' AND listing_domain = 'POKEMON_CARD';

COMMIT;
