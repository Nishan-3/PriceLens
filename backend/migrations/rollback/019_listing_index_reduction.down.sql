-- Rollback of 019: rebuild the two original indexes (CONCURRENTLY; no transaction block), then drop
-- the partial replacement. Builds take minutes on production-sized listings.
SET lock_timeout = '5s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_listings_reference ON listings (reference_listing_id);
DROP INDEX CONCURRENTLY IF EXISTS idx_listings_reference_not_null;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_listings_retailer_url ON listings (retailer_id, url);
RESET lock_timeout;
