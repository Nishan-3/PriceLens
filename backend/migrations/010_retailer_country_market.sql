BEGIN;

ALTER TABLE retailers
    ADD COLUMN IF NOT EXISTS country_code TEXT NOT NULL DEFAULT 'UNKNOWN',
    ADD COLUMN IF NOT EXISTS country_verification_source TEXT,
    ADD COLUMN IF NOT EXISTS country_verified_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_retailers_country_code'
    ) THEN
        ALTER TABLE retailers
            ADD CONSTRAINT chk_retailers_country_code
            CHECK (country_code ~ '^[A-Z]{2}$' OR country_code = 'UNKNOWN');
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_retailers_country_active
    ON retailers (country_code, is_active, id);

UPDATE retailers SET country_code = 'US', country_verification_source = 'shopify_meta_json', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('accidentally-cool-games', 'ancestral-mtg', 'apollos-vault', 'awesomeccg', 'baxters-cards-games-baxters-realm', 'bazooka-games', 'card-father-games', 'cardhaven-games', 'common-ground-games', 'common-lands', 'constellation-collective', 'dapper-games', 'darkhold-games', 'dinos-cards-collectibles', 'eclipse-cards-and-hobby', 'flipside-gaming', 'forgotten-path-games', 'gamers-grove', 'games-and-stuff-maryland', 'geekery-games', 'hobby-addicts', 'iron-lion-collectibles', 'j-j-gaming-factory', 'larrys-game-store', 'layton-gaming', 'lendos-lair', 'lorcana-card-shop', 'magic-and-monsters', 'many-realms', 'minmax-games', 'mox-boarding-house', 'on-board-gaming', 'pca-designer-toys', 'peach-state-games', 'phat-catz-gaming', 'popn-toyz', 'red-fox-gaming', 'smoke-and-mirrors-hobby', 'spankys-card-shop', 'stevenson-games', 'stomping-grounds', 'superhero-watches', 'sydequest-games', 'tabletop-gaming-center', 'the-collection-realm', 'the-hydropump-pokeshop', 'the-kave-collectibles', 'the-trainer-court', 'tier-1-games', 'triad-cards-gaming', 'war-games-usa', 'wolf-den-gaming', 'wulf-gaming', 'zulus-board-games') AND country_code = 'UNKNOWN';
UPDATE retailers SET country_code = 'CA', country_verification_source = 'shopify_meta_json', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('401-games', 'chimera-gaming', 'desert-city-games', 'esper-cards-games', 'exor-games', 'face-to-face-games', 'fine-toys', 'magic-market-canada', 'realm-hoppers', 'the-mythic-store') AND country_code = 'UNKNOWN';
UPDATE retailers SET country_code = 'AU', country_verification_source = 'shopify_meta_json', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('cherry-collectables', 'collectable-cartel', 'guf', 'the-hobby') AND country_code = 'UNKNOWN';
UPDATE retailers SET country_code = 'AU', country_verification_source = 'shopify_js_country', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('good-games') AND country_code = 'UNKNOWN';
UPDATE retailers SET country_code = 'MX', country_verification_source = 'shopify_meta_json', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('fantasy-tower-games') AND country_code = 'UNKNOWN';
UPDATE retailers SET country_code = 'GB', country_verification_source = 'shopify_meta_json', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('thistle-tavern') AND country_code = 'UNKNOWN';
UPDATE retailers SET country_code = 'US', country_verification_source = 'json_ld_addressCountry', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('atlantatcg', 'midwest-cards', 'ninety-five-95mtg') AND country_code = 'UNKNOWN';
UPDATE retailers SET country_code = 'AU', country_verification_source = 'json_ld_addressCountry', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('cottiertcg') AND country_code = 'UNKNOWN';
UPDATE retailers SET country_code = 'CA', country_verification_source = 'json_ld_addressCountry', country_verified_at = COALESCE(country_verified_at, now()) WHERE slug IN ('omg-games') AND country_code = 'UNKNOWN';

COMMIT;
