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


COMMIT;
