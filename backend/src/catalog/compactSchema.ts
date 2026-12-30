/** Tables of a compact catalog. Fixed-width columns come first, widest first, so rows need no padding. */
export const COMPACT_TABLES_SQL = `
CREATE TABLE product (
  low_at timestamptz, now_at timestamptz, id int NOT NULL, retailer_id int, offers int NOT NULL, low_cents int, now_cents int,
  stores smallint NOT NULL, comparable_stores smallint NOT NULL, now_stores smallint NOT NULL, stock_rank smallint NOT NULL DEFAULT 0, year smallint, name_len smallint NOT NULL, set_len smallint NOT NULL, promo boolean NOT NULL,
  domain text NOT NULL, game text NOT NULL, category text NOT NULL, name text NOT NULL, set_name text, set_code text, number text, rarity text, edition text, artwork text, note text,
  currency text, photo text, cond bigint[], search_text text NOT NULL, pack bytea STORAGE EXTERNAL);
-- Values that follow from others are computed by this view, so they take no space (works on PostgreSQL 17).
CREATE VIEW item AS SELECT p.*, COALESCE(now_cents, low_cents) AS show_cents, substr(search_text, 2, name_len) AS name_norm, substr(search_text, name_len + 3, set_len) AS set_norm,
  CASE WHEN left(photo, 1) = '~' THEN 'https://cdn.shopify.com/s/files/1/' || substr(photo, 2) ELSE photo END AS image FROM product p;
CREATE TABLE store (id int PRIMARY KEY, name text, slug text, country text);
CREATE TABLE host (id int PRIMARY KEY, retailer_id int, prefix text);
CREATE TABLE pack_dictionary (dictionary bytea);
CREATE TABLE shipping (retailer_id int, country_code text, currency text, policy_status text, flat_rate_cents bigint, free_shipping_threshold_cents bigint,
  minimum_order_cents bigint, shipping_method text, exceptions_note text, source_url text, verified_at timestamptz);
CREATE TABLE attr (id int PRIMARY KEY, language text, finish text, edition text, artwork text, series text, rarity text, parallel text, serial text, rookie boolean, autograph boolean,
  memorabilia boolean, graded boolean, condition text, company text, grade text, sport text, league text, player text, team text, year int, currency text);`;

/** Everything a published database may contain. */
export const COMPACT_TABLES = ["attr", "host", "pack_dictionary", "product", "shipping", "store", "suggestion", "summary"] as const;
