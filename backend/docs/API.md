# PriceLens HTTP API Reference

Base URL: `http://localhost:4000` (configured via `PORT` in `backend/.env`).

All monetary amounts are represented as **non-negative integer cents** (`priceCents`, `shippingCents`, `deliveredPriceCents`, `minPriceCents`, `maxPriceCents`). PostgreSQL `BIGINT` identifiers are serialized as **decimal strings** to preserve full 64-bit precision.

Standard JSON envelopes:
- Success: `{ "success": true, "data": ..., "pagination": { ... } }`
- Error: `{ "success": false, "message": "..." }` (`400` validation error, `404` not found, `500` sanitized server error)

---

## Health & Legacy Product Routes

- `GET /health` — Service liveness check.
- `GET /api/products` — Legacy electronics catalog search (`search`, `brand`, `page`, `limit`).
- `GET /api/products/:id` — Legacy electronics product lookup.

---

## Universal Card Search API

### `GET /api/cards`

Searches canonical collectible items (`tcg_items`) across `TCG`, `SPORTS`, and `NON_SPORTS` domains directly from PostgreSQL without triggering scraping.

**Query parameters (strictly validated via Zod; unknown parameters return `400`):**
- `q` / `search` (`string`, 1–200 chars): Case-insensitive literal token search across card name, set name, set code, collector number, and player name (`%` and `_` are treated literally).
- `domain`: `TCG | SPORTS | NON_SPORTS`
- `game`: Canonical uppercase game label (e.g. `POKEMON`, `MTG`, `LORCANA`, `ONE_PIECE`, `YUGIOH`, `SOCCER`, `ANIME_CARDS`)
- `franchise` / `series`: Series or franchise filter
- `category`: `SINGLE | SEALED`
- `set`: Set code or set name
- `collectorNumber`: Collector number (leading `#` and zeros normalized)
- `rarity`: Rarity label
- `edition`: Edition label
- `condition`: `NM | LP | MP | HP | DMG | SEALED | UNKNOWN`
- `language`: Variant language (e.g. `English`, `Japanese`)
- `finish`: Variant finish (e.g. `Normal`, `Holofoil`, `Foil`)
- `isGraded`: `true | false`
- `gradingCompany`: `PSA | BGS | CGC | SGC | TAG | ACE | OTHER` (requires `isGraded` not `false`)
- `grade`: Slab grade (e.g. `10`, `9.5`)
- `retailer` / `retailerId`: Retailer `BIGINT` ID string or `slug`
- `inStockOnly` / `inStock`: `true | false`
- `minPriceCents`, `maxPriceCents`: Non-negative integer cents (`minPriceCents <= maxPriceCents`)
- `currency`: 3-letter ISO currency code (`USD`, `CAD`, `GBP`, `AUD`, `MXN`)
- `isPromo`: `true | false`
- `page`: Positive integer (default `1`, bounded offset `<= 1,000,000`)
- `limit`: Positive integer `1..100` (default `20`)
- `sort`: `relevance | name_asc | name_desc | price_asc | price_desc | offers_desc | newest | id_asc | id_desc` (defaults to `relevance` when `q` is supplied, else `name_asc`; all sorts include deterministic `product_id` tie-breakers)

---

### `GET /api/cards/:id`

Returns canonical card metadata, aggregated active/in-stock offer summary grouped by currency, and associated `tcg_item_variants`.

- `:id`: Positive 64-bit integer string (`1..9223372036854775807`). Returns `400` if invalid, `404` if not found.

---

### `GET /api/cards/:id/variants`

Returns paginated variants (`tcg_item_variants`) for a canonical card with per-variant active offer counts and lowest in-stock item prices per currency.

**Query parameters:**
- `language`, `finish`, `inStockOnly` (`true | false`)
- `page` (default `1`), `limit` (`1..100`, default `50`)
- `sort`: `id_asc | language_asc | price_asc | offers_desc` (default `id_asc`)

---

## Price Comparison API

### `GET /api/cards/:id/offers`

Evaluates active retailer listings for a canonical card, groups strictly **compatible** offers (matching variant, edition, artwork variant, series, rarity, sports/copy flags, condition or grading company + grade, and currency), and enforces the 24-hour freshness policy.

**Query parameters:**
- `variantId`, `language`, `finish`, `edition`
- `condition`: `NM | LP | MP | HP | DMG | SEALED`
- `isGraded`, `gradingCompany`, `grade`
- `currency`: 3-letter ISO currency code
- `includeIneligible` (`true | false`, default `true`)
- `includeUnavailable` (`true | false`, default `true`)

**Comparison & shipping policy:**
- Inactive retailers (`retailers.is_active = false`) and inactive listings (`listings.is_active = false`) are excluded.
- Stale observations (`last_checked_at` null or older than 24 hours), out-of-stock/unknown-availability listings, unmatched/mismatched offers, missing/zero prices, and non-matching currencies are excluded from cheapest-price recommendations and returned in `excludedOffers` with explicit `exclusionReasons`.
- **Item vs Delivered Price:** `itemPriceCents` and `deliveredPriceCents` are always separated. Unknown shipping (`shippingCents = null`, `shippingStatus = "UNKNOWN"`) yields `deliveredPriceCents = null` — **never `$0` free shipping** — and is excluded from `deliveredOffers` with `UNKNOWN_SHIPPING`.
- When all comparable offers in a group have known shipping, `comparisonBasis` is `"DELIVERED"` and `offers` are sorted by `deliveredPriceCents ASC`; otherwise `comparisonBasis` is `"ITEM"` and `offers` are sorted by `itemPriceCents ASC`.

---

## Historical Price API

### `GET /api/cards/:id/price-history`

Returns persisted `price_history` observations for a card along with per-currency historical minimum, historical maximum, latest observed price, and adjacent observed price changes (computed via SQL `LAG()` over actual observations on each listing; no fabricated or interpolated data points).

**Query parameters:**
- `from`, `to`: ISO-8601 timestamps with timezone offset (`from <= to`)
- `variantId`
- `retailerId` / `retailer` (ID or slug)
- `currency`: 3-letter ISO code or `UNKNOWN`
- `page` (default `1`), `limit` (`1..100`, default `50`, bounded offset `<= 100,000`)
- `sort`: `observed_desc | observed_asc` (default `observed_desc`)
