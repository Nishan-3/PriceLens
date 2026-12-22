BEGIN;

CREATE INDEX IF NOT EXISTS idx_listings_tcg_in_stock_priced
    ON listings (latest_currency, variant_id, latest_price_cents, retailer_id)
    INCLUDE (available_quantity)
    WHERE listing_domain = 'TCG'
      AND is_active = TRUE
      AND match_status = 'MATCH'
      AND latest_in_stock = TRUE
      AND latest_price_cents >= 0;

CREATE INDEX IF NOT EXISTS idx_tcg_items_name_sort
    ON tcg_items (name ASC, product_id ASC);

COMMIT;
