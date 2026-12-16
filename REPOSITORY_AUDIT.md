# PriceLens Repository Audit

**Task:** TASK 001 — Repository audit and migration planning  
**Scope:** Full inspection of the PriceLens repository prior to pivoting from consumer electronics (Sony WH-1000XM5 demo) to Pokémon trading card singles.  
**Rule of Thumb:** Every section below separates **Verified Facts** (directly observed in files and command output) from **Recommendations** (proposed engineering changes).

---

## 1. Executive Summary (Verified Facts)

PriceLens is currently a well-structured TypeScript + Node.js + Express + PostgreSQL backend prototype built around comparing offers for **new black Sony WH-1000XM5 headphones**.

What already exists is surprisingly mature in its persistence and reliability engineering:
- A strict PostgreSQL schema (`backend/migrations/001_initial_schema.sql`) with integer-cent pricing, composite foreign keys, job leases, and immutable price history.
- Six repositories with `BIGINT`-as-string handling, Zod validation, and concurrency-safe upserts/claiming.
- An offline HTML/JSON-LD extraction, normalization, matching, and price comparison pipeline with passing unit/pipeline tests.
- An uncommitted work-in-progress (`feature/rest-api` branch) introducing `GET /api/products` and `GET /api/products/:id` in `backend/src/app.ts`, `backend/src/routes/productRoutes.ts`, `backend/src/controllers/productController.ts`, `backend/src/schemas/productQuerySchema.ts`, and `searchProducts` in `backend/src/repositories/productRepository.ts`.

What blocks supporting Pokémon trading card singles today is **domain coupling**:
1. Product identity is locked to `(brand, model)` and variant identity is locked to `(product_id, color)`.
2. Condition is restricted to `NEW | USED | REFURBISHED | UNKNOWN`, and price comparison rejects anything that is not `NEW`.
3. Matching logic includes Sony headphone model-folding regexes and compares only `(brand, model, color, condition)`.
4. Ingestion assumes Schema.org JSON-LD `Product` / `Offer` fields carry all identity metadata, whereas independent card shops typically encode set, collector number, language, finish, condition, and grading in titles, SKUs, variant selectors, or store APIs/HTML.

---

## 2. Repository Inventory (Verified Facts)

### 2.1 Root & CI
- `README.md`: Describes the original CLI demo (`demoComparison.ts`) and mentions only `GET /health` (does not yet reflect the uncommitted `/api/products` WIP).
- `.github/workflows/backend-ci.yml`: Defines two CI jobs:
  - `backend` (Node 24): `npm ci`, `npm run typecheck`, `npm run build`, `npm test`.
  - `postgres` (Node 24 + PostgreSQL 18): applies `migrations/001_initial_schema.sql`, runs `tests/database/test_initial_schema.sql`, then runs `test:db`, all `test:repo:*` scripts, `test:persistence`, and `demo:db`.

### 2.2 Configuration & Runtime (`backend/`)
- `backend/package.json`: Node ESM (`"type": "module"`). Runtime dependencies: `dotenv`, `express` (`^5.3.0`), `parse5` (`^8.1.1`), `pg` (`^8.23.1`), `zod` (`^4.6.7`). Dev dependencies: `tsx`, `typescript` (`^7.0.2`), `@types/*`.
- `backend/tsconfig.json`: Strict configuration (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `verbatimModuleSyntax`, `NodeNext`, `ES2022`).
- `backend/src/config/database.ts`: Configures a `pg.Pool` (`max: 10`), validates `DATABASE_URL` (`postgres:` or `postgresql:` with host and database path) without leaking credentials in errors, and exports `shutdownPool()`.
- `backend/src/app.ts` *(untracked WIP)* & `backend/src/server.ts` *(modified WIP)*: Express app with `express.json()`, `GET /health`, `GET /api/products`, `GET /api/products/:id`, and centralized error handling (`SyntaxError`, `URIError`, 500 fallback).

### 2.3 Database Migration & Schema (`backend/migrations/001_initial_schema.sql`)
Six tables in `public`:
1. `products`: `id`, `name`, `brand`, `model`, `normalized_brand`, `normalized_model`, timestamps; `UNIQUE (normalized_brand, normalized_model)`.
2. `product_variants`: `id`, `product_id` (FK -> `products`), `color`, `normalized_color`, `image_url`, timestamps; `UNIQUE (product_id, normalized_color)`.
3. `retailers`: `id`, `name`, `slug` (`^[a-z0-9]+(-[a-z0-9]+)*$`), `base_url`, `is_active`, timestamps; `UNIQUE (slug)`.
4. `listings`: `id`, `retailer_id`, `variant_id`, `offer_key`, `title`, `brand`, `model`, `color`, `condition`, `url`, `image_url`, `match_status`, `reference_listing_id`, `is_active`, `first_seen_at`, `last_seen_at`, timestamps; `UNIQUE (retailer_id, offer_key)`, `UNIQUE (id, retailer_id)`, plus strict `CHECK` constraints tying `match_status = 'MATCH'` to non-null `variant_id`, `brand`, `model`, `color`, and `condition <> 'UNKNOWN'`.
5. `scrape_jobs`: `id`, `retailer_id`, `target_url`, `status` (`PENDING | RUNNING | SUCCEEDED | FAILED | CANCELLED`), `scheduled_at`, `next_attempt_at`, `started_at`, `finished_at`, `lease_expires_at`, `worker_id`, `attempt_count`, `max_attempts`, `error_message`, timestamps; `UNIQUE (retailer_id, target_url, scheduled_at)`, `UNIQUE (id, retailer_id)`.
6. `price_history`: `id`, `retailer_id`, `listing_id`, `scrape_job_id`, `price_cents` (`0..9007199254740991`), `shipping_cents` (nullable `0..9007199254740991`), `currency` (`^[A-Z]{3}$`), `in_stock`, `observed_at`, `created_at`; composite FKs `fk_price_history_listing_retailer` and `fk_price_history_job_retailer`; `UNIQUE (listing_id, scrape_job_id)`.

### 2.4 Repositories (`backend/src/repositories/`)
- `productRepository.ts`: `createProduct`, `findProductById`, `findProductByIdentity`, `getOrCreateProduct` (retry loop under `READ COMMITTED`), and uncommitted WIP `searchProducts` (literal `strpos` search across `name`, `brand`, `model`, plus `normalized_brand` filter and snapshot pagination).
- `productVariantRepository.ts`: `createProductVariant`, `findProductVariantById`, `findProductVariantByIdentity`, `findVariantsByProductId`, `getOrCreateProductVariant`.
- `retailerRepository.ts`: `createRetailer`, `findRetailerById`, `findRetailerBySlug`, `findActiveRetailers`, `getOrCreateRetailer`, `setRetailerActiveStatus`.
- `listingRepository.ts`: `createListing`, `findListingById`, `findListingByOfferKey`, `findListingsByVariantId`, `findListingsByRetailerId`, `upsertListing`, `upsertListingForObservation` (rejects identity changes on the same `offer_key` via `sameIdentity` and SQL lock check), `updateListingMatchStatus`, `setListingActiveStatus`.
- `scrapeJobRepository.ts`: `createScrapeJob`, `findScrapeJobById`, `findScrapeJobsByRetailerId`, `claimNextScrapeJob` (`FOR UPDATE OF q SKIP LOCKED`), `renewScrapeJobLease`, `completeScrapeJob`, `failScrapeJob` (exponential backoff `30s * 2^(attempt-1)` capped at `3600s`), `cancelScrapeJob`, `recoverExpiredScrapeJobs`.
- `priceHistoryRepository.ts`: `recordPriceObservation` (idempotent per `(listing_id, scrape_job_id)`), `findPriceObservationById`, `findLatestPriceByListingId`, `findPriceHistoryByListingId`, `findPriceObservationsByJobId`, `findLatestPricesByListingIds` (`CROSS JOIN LATERAL`), `findLowestHistoricalPrice`.

### 2.5 Extractors, Ingestion, Normalizers, Schemas, Services
- `src/extractors/jsonLdExtractor.ts`: Iterative `parse5` DOM walker extracting `<script type="application/ld+json">` JSON blocks (including `<template>` content), ignoring JSON `SyntaxError`s.
- `src/extractors/productFinder.ts`: Iterative traversal over arrays and `@graph` to return Schema.org `Product` objects.
- `src/extractors/practiceExtractor.ts`: DOM card scraper targeting `.thumbnail`, `.title`, `.price`, `.description`, `.review-count` on the `webscraper.io` laptop practice page.
- `src/ingestion/httpClient.ts`: `fetchHtml()` with `PRACTICE_URL` destination lock, `redirect: "manual"`, `text/html` + UTF-8 enforcement, 2 MB streaming limit, `AbortController` timeout, and `HttpClientError` taxonomy.
- `src/normalizers/productNormalizer.ts`: Converts Schema.org `Product` + `Offer` records into `ProductListing[]` using string-based decimal-to-integer-cent conversion (`parseCents`), single-destinationless USD `shippingDetails`, availability/condition mapping, and Zod validation.
- `src/schemas/productListingSchema.ts` & `src/types/productListing.ts`: Runtime validation and inferred TS type for `ProductListing`.
- `src/schemas/productQuerySchema.ts` *(untracked WIP)* & `src/controllers/productController.ts` *(untracked WIP)* & `src/routes/productRoutes.ts` *(untracked WIP)*: HTTP query validation and read endpoints for `products`.
- `src/services/productMatcher.ts`: Text/model normalization (including Sony regex) and symmetric `matchProducts()` returning `MATCH | NO_MATCH | UNCERTAIN`.
- `src/services/priceComparison.ts`: Pure `compareListings()` ranking offers by `priceCents + shippingCents` and reporting `ExclusionReason[]`.
- `src/services/productComparisonPipeline.ts`: Composes `matchProducts()` + `compareListings()`.
- `src/services/productPersistenceService.ts`: Orchestrates `resolveCatalog()`, `resolveRetailer()`, `persistClaimedOffer()` (job lock + identity fence + listing upsert + match update + price observation + job completion), and `comparePersistedVariant()` (`REPEATABLE READ READ ONLY`).

### 2.6 Fixtures & Scripts
- `backend/fixtures/`: 5 HTML fixtures for Sony WH-1000XM5 in Black (`Alderwave Audio`, `Aspen Dial`, `Baytone Audio`, `Cedar Loop`, `Driftwave Sound`).
- `backend/tests/database/test_initial_schema.sql`: 22 PostgreSQL schema constraint/index checks.
- `backend/src/scripts/`:
  - Offline unit/pipeline tests: `testJsonLd.ts`, `testProductFinder.ts`, `testProductNormalizer.ts`, `testPriceComparison.ts`, `testProductMatcher.ts`, `testProductComparisonPipeline.ts`, `testHttpClient.ts`, `demoComparison.ts`.
  - PostgreSQL integration tests (via `repositoryTest.ts` isolated per-run schemas): `testDatabaseConnection.ts`, `testProductRepository.ts`, `testProductVariantRepository.ts`, `testRetailerRepository.ts`, `testListingRepository.ts`, `testScrapeJobRepository.ts`, `testPriceHistoryRepository.ts`, `testProductPersistence.ts`, `demoDatabaseComparison.ts`.
  - Network script: `demoLiveScraping.ts`.
  - Missing script referenced in `package.json` WIP: `test:api:products` -> `src/scripts/testProductApi.ts` (does not exist).

---

## 3. Electronics-Specific Assumptions Audit (Verified Facts)

| Layer | File | Hardcoded Electronics / Sony Assumption | Impact on Pokémon Singles Pivot |
| --- | --- | --- | --- |
| DB Schema | `migrations/001_initial_schema.sql` | `products` requires `brand`, `model`, `normalized_brand`, `normalized_model` with `UNIQUE (normalized_brand, normalized_model)`. | Cards are identified by **set + collector number + card name**, not electronics brand/model. |
| DB Schema | `migrations/001_initial_schema.sql` | `product_variants` requires `color`, `normalized_color` with `UNIQUE (product_id, normalized_color)`. | Cards vary by **language** and **finish/edition** (e.g., EN Holofoil vs EN Reverse Holo vs JP), not color. |
| DB Schema | `migrations/001_initial_schema.sql` | `listings.condition` `CHECK` allows only `'NEW'`, `'USED'`, `'REFURBISHED'`, `'UNKNOWN'`. | Singles need TCG conditions (`NM`, `LP`, `MP`, `HP`, `DMG`, `SEALED`, `UNKNOWN`) plus **grading company + grade** (`PSA 10`, `BGS 9.5`, etc.). |
| DB Schema | `migrations/001_initial_schema.sql` | `listings` `CHECK` forbids `match_status = 'MATCH'` unless `brand`, `model`, `color` are non-null and `condition <> 'UNKNOWN'`. | Matched card listings cannot satisfy `color IS NOT NULL` or `model IS NOT NULL` without fake placeholder values. |
| Matcher | `src/services/productMatcher.ts` | `normalizeModel()` applies Sony regex `^wh[ -]?1000[ -]?xm(\d)(\/[a-z0-9]+)?$`; `matchProducts()` compares only `brand`, `model`, `color`, `condition`. | Cannot match cards by set, collector number, language, finish, raw vs graded, grading company, or grade. |
| Normalizer | `src/normalizers/productNormalizer.ts` | Extracts `brand`, `model`, `color`, `itemCondition` from Schema.org `Product`/`Offer`; rejects non-USD offers. | Independent card stores put card attributes in titles, SKUs, variant options, or DOM/JSON rather than Schema.org `model`/`color`. |
| Schema | `src/schemas/productListingSchema.ts` | `ProductListing` only models `brand`, `model`, `color`, `condition` (`NEW/USED/REFURBISHED/UNKNOWN`). | Missing `set`, `collectorNumber`, `language`, `finish`, `isGraded`, `gradingCompany`, `grade`. |
| Comparison | `src/services/priceComparison.ts` | `if (listing.condition !== "NEW") reasons.push("NON_NEW_CONDITION")`. | Excludes nearly all trading card singles, which are graded or graded by raw TCG condition (`NM`, `LP`, etc.). |
| Persistence | `src/services/productPersistenceService.ts` | `resolveCatalog()` requires `brand && model && color && condition !== "UNKNOWN"`; `persistClaimedOffer()` calls `matchProducts()` with those 4 fields. | Cannot resolve a Pokémon card catalog record or persist matched card offers. |
| Repositories | `src/repositories/productRepository.ts`, `productVariantRepository.ts`, `listingRepository.ts` | `CreateProductInput` requires `{ name, brand, model }`; `ProductVariantIdentityInput` requires `{ productId, color }`; `sameIdentity()` and SQL `IS NOT DISTINCT FROM` compare `(brand, model, color, condition)`. | Repository contracts and SQL conflict checks are tightly coupled to electronics columns. |
| API WIP | `src/controllers/productController.ts`, `src/schemas/productQuerySchema.ts` | `publicProduct` exposes `{ id, name, brand, model }`; query filters only `search` and `brand`. | Search API needs card filters (set, collector number, language, finish, condition, grading company, grade) and must return offers + direct retailer URLs. |
| Ingestion | `src/ingestion/httpClient.ts`, `src/extractors/practiceExtractor.ts` | `fetchHtml()` rejects every URL except `PRACTICE_URL` (`webscraper.io/.../laptops`); `practiceExtractor` targets laptop `.thumbnail` DOM. | Must be replaced/generalized with per-retailer URL policies and retailer-specific / structured extractors before scraping card sites. |
| Fixtures/Tests | `backend/fixtures/*`, `src/scripts/*` | All fixtures and sample tests use Sony WH-1000XM5 (and WH-1000XM4) electronics payloads. | Existing tests verify core mechanics, but Pokémon card fixtures and tests do not exist yet. |

---

## 4. Reusable Components (Verified Facts)

Despite the electronics naming in the catalog layer, **most of the backend infrastructure is directly reusable**:

1. **`retailers` table & `retailerRepository.ts`**: Already models independent online stores (`name`, `slug`, `base_url`, `is_active`) cleanly.
2. **`scrape_jobs` table & `scrapeJobRepository.ts`**: Production-grade worker queue with `SKIP LOCKED` claiming, worker fencing, lease renewal/recovery, and exponential backoff. Directly reusable for scraping card retailers.
3. **`price_history` table & `priceHistoryRepository.ts`**: Domain-agnostic time-series storage with safe integer `BIGINT` cents, nullable `shipping_cents`, `currency`, `in_stock`, `(listing_id, scrape_job_id)` idempotency, batch latest-price lookup (`CROSS JOIN LATERAL`), and lowest historical price queries.
4. **Price comparison math (`priceComparison.ts` & `parseCents`)**: Floating-point-free cent parsing, safe integer overflow checks, `price + shipping` ranking, stable tie preservation, and multi-reason exclusion reporting. Only the `NON_NEW_CONDITION` filter needs to become condition/grade-aware.
5. **HTML / JSON-LD parsing tools (`jsonLdExtractor.ts`, `productFinder.ts`, `httpClient.ts`)**: `parse5` streaming/iterative traversal, charset validation, response size limits, timeout/redirect protection, and error taxonomy are all reusable once `httpClient.ts` uses a retailer allowlist instead of `PRACTICE_URL`.
6. **Persistence concurrency & transaction patterns (`productPersistenceService.ts`, `listingRepository.ts`)**: `REPEATABLE READ READ ONLY` read snapshots, `FOR UPDATE` job fencing, and monotonic `last_seen_at` upsert guards (`applied`, `identityMatches`) prevent stale or conflicting observations from corrupting rankings.
7. **Test & CI harness (`repositoryTest.ts`, `backend-ci.yml`)**: Isolated per-run PostgreSQL schemas and multi-client concurrency testing patterns can be reused immediately for Pokémon card repositories.

---

## 5. How Identity, Listings, URLs & Price History Are Currently Stored (Verified Facts)

1. **Product Identity (`products` + `product_variants`)**:
   - Canonical product = `products` row keyed by `(normalized_brand, normalized_model)`.
   - Canonical sellable variant = `product_variants` row keyed by `(product_id, normalized_color)`.
   - Notice that **`condition` is NOT part of `product_variants`**; it lives on `listings` and is enforced in the matching/comparison layer.
2. **Retailer Listings (`listings`)**:
   - Keyed by `(retailer_id, offer_key)`.
   - Stores raw retailer-observed fields (`title`, `brand`, `model`, `color`, `condition`, `url`, `image_url`), matching state (`match_status`, `variant_id`, `reference_listing_id`), and observation lifecycle (`is_active`, `first_seen_at`, `last_seen_at`).
   - Upserts reject stale timestamps (`last_seen_at >= EXCLUDED.last_seen_at`) and reset `match_status` to `'PENDING'` if the listing's identity attributes change.
3. **Product URLs (`listings.url` and `listings.offer_key`)**:
   - `listings.url` stores the direct `http(s)://` product URL (`CHECK (url ~* '^https?://')`), returned in comparison outputs for click-out linking.
   - **Important verified nuance**: `persistClaimedOffer()` currently sets `offerKey: offer.url` (`productPersistenceService.ts:95`). If a single retailer URL hosts multiple variants (e.g., NM vs LP, or Holo vs Reverse Holo via query params or in-page variant selectors), keying solely by base page URL without a variant/SKU suffix would cause observations to collide on `uq_listings_retailer_offer`.
4. **Historical Prices (`price_history`)**:
   - Append-only observations keyed per `(listing_id, scrape_job_id)` with `retailer_id` verified by composite FKs to both `listings(id, retailer_id)` and `scrape_jobs(id, retailer_id)`.
   - Stores `price_cents`, nullable `shipping_cents`, `currency`, nullable `in_stock`, and `observed_at`.
   - Latest price for comparison is fetched via `findLatestPricesByListingIds` ordering by `(observed_at DESC, id DESC)`.

---

## 6. Changes Needed for Pokémon Trading Card Singles (Recommendations)

To support Pokémon singles accurately, PriceLens needs to represent two distinct layers cleanly:

### 6.1 Canonical Card & Variant Attributes
- **Card Print Identity (`products` / `pokemon_cards`)**:
  - `card_name` (e.g., `Charizard ex`)
  - `set_code` (canonical set identifier, e.g., `sv3pt5` or `sv03.5`) & `set_name` (e.g., `Scarlet & Violet—151`)
  - `collector_number` + `normalized_collector_number` (e.g., raw `"199/165"` -> normalized `"199/165"` or numerator `"199"` + set total `"165"`, handling promos like `"SWSH050"` and subsets like `"TG05/TG30"`)
- **Card Variant Identity (`product_variants` / `card_variants`)**:
  - `language` (`en`, `ja`, `fr`, `de`, `es`, `it`, `pt`, `ko`, `zh-tw`, `zh-cn`)
  - `finish` (`normal`, `holofoil`, `reverse_holo`, `1st_edition`, `unlimited`, `shadowless`, `promo`, `full_art`, `master_ball`, `poke_ball`, etc.)

### 6.2 Listing / Offer Copy-State Attributes (on `listings`)
Because a single card variant (e.g., English `151` `Charizard ex #199/165` Holofoil) can be sold raw in multiple conditions *or* professionally graded:
- `card_condition`: `'NM' | 'LP' | 'MP' | 'HP' | 'DMG' | 'SEALED' | 'UNKNOWN'` (for raw cards; or `'GRADED'` / nullable when `is_graded = true`)
- `is_graded`: `BOOLEAN NOT NULL DEFAULT FALSE`
- `grading_company`: `'PSA' | 'BGS' | 'CGC' | 'SGC' | 'TAG' | 'ACE' | 'OTHER' | NULL`
- `grade`: normalized grade string/number (e.g., `'10'`, `'9.5'`, `'9'`, `'BLACK_LABEL_10'`, `'PRISTINE_10'`)
- Extracted metadata on `listings`: raw `set_text`, `collector_number_text`, `language`, `finish`, `sku` / retailer variant ID, and a distinct `offer_key` that includes variant/condition/grade disambiguation (e.g., `${url}#${retailerVariantId}` or `${sku}:${condition}:${grade}`).

### 6.3 Matching & Comparison Rules
- **Matching** should match a listing to a canonical `(card_print, language, finish)` (and validate whether copy state is raw vs graded), outputting confidence/reasons rather than rejecting everything missing Schema.org `color`/`model`.
- **Comparison** must group/filter by **comparable copy state**:
  - Raw listings should compare within the user's requested condition tier (e.g., `NM` only, or `NM` + `LP`), never mixing `DMG` into `NM` as equal, and never rejecting `NM` as `NON_NEW_CONDITION`.
  - Graded listings should compare within `(grading_company, grade)` (e.g., `PSA 10` vs `PSA 10`, never comparing a `PSA 8` against a `PSA 10`).

---

## 7. Proposed Migration Strategy (Preserving Existing Data & Functionality)

**Recommendation:** Use an **Expand-and-Contract** SQL migration strategy so **zero existing rows are deleted** and **all existing electronics tables, repositories, and tests keep working** during the transition.

### Phase 1: Expand Schema (Non-Destructive `002_pokemon_card_support.sql`)
1. **Tag `products` by domain**:
   - `ALTER TABLE products ADD COLUMN product_type TEXT NOT NULL DEFAULT 'ELECTRONICS' CHECK (product_type IN ('ELECTRONICS', 'POKEMON_CARD'));`
   - All existing Sony/electronics rows automatically receive `product_type = 'ELECTRONICS'`.
2. **Relax electronics-only NOT NULL / global UNIQUE constraints carefully**:
   - Make `products.brand`, `model`, `normalized_brand`, `normalized_model` nullable, and enforce their presence via a domain check:
     `CHECK (product_type <> 'ELECTRONICS' OR (brand IS NOT NULL AND model IS NOT NULL AND normalized_brand IS NOT NULL AND normalized_model IS NOT NULL))`.
   - Replace `uq_products_identity` with a **partial unique index** scoped to electronics:
     `CREATE UNIQUE INDEX uq_products_electronics_identity ON products (normalized_brand, normalized_model) WHERE product_type = 'ELECTRONICS';`
   - Similarly on `product_variants`: add `variant_type` (or infer from parent / columns), make `color`/`normalized_color` nullable for Pokémon cards, and replace `uq_product_variants_identity` with a partial unique index for electronics variants (`WHERE normalized_color IS NOT NULL`).
3. **Add Pokémon catalog extension tables (Class-Table Inheritance pattern)**:
   - `pokemon_card_prints` (`product_id BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE RESTRICT`, `card_name`, `set_code`, `set_name`, `collector_number`, `normalized_collector_number`, `rarity`, `external_catalog_id`, `UNIQUE (set_code, normalized_collector_number, normalized_card_name)`).
   - `pokemon_card_variants` (`variant_id BIGINT PRIMARY KEY REFERENCES product_variants(id) ON DELETE RESTRICT`, `language`, `normalized_language`, `finish`, `normalized_finish`, `UNIQUE (/* parent product_id or via trigger/FK */ ...)` — or store `language`, `normalized_language`, `finish`, `normalized_finish` directly on `product_variants` with a partial unique index `UNIQUE (product_id, normalized_language, normalized_finish) WHERE variant_type = 'POKEMON_CARD'`).
   - *Why this is great for learning*: Keeping a shared `products` + `product_variants` root means `listings.variant_id` and `price_history` **do not need to change foreign keys at all**. Both Sony headphones and Charizard cards share the exact same `listings`, `retailers`, `scrape_jobs`, and `price_history` infrastructure.
4. **Extend `listings` without breaking existing rows**:
   - Add `listing_domain TEXT NOT NULL DEFAULT 'ELECTRONICS' CHECK (listing_domain IN ('ELECTRONICS', 'POKEMON_CARD'))`.
   - Add nullable card fields on `listings`: `set_name`, `collector_number`, `language`, `finish`, `card_condition`, `is_graded BOOLEAN NOT NULL DEFAULT FALSE`, `grading_company`, `grade`.
   - Add `CHECK` constraints so:
     - `'ELECTRONICS'` listings preserve all existing `condition IN ('NEW', 'USED', 'REFURBISHED', 'UNKNOWN')` and `brand/model/color` rules.
     - `'POKEMON_CARD'` listings enforce valid TCG `card_condition` (`NM`, `LP`, `MP`, `HP`, `DMG`, `SEALED`, `UNKNOWN`) and consistent grading constraints (`(is_graded = FALSE AND grading_company IS NULL AND grade IS NULL) OR (is_graded = TRUE AND grading_company IS NOT NULL AND grade IS NOT NULL)`).

### Phase 2: Dual-Domain Application Support
- Keep existing electronics repositories, `productMatcher.ts`, and `test:repo:*` working alongside new Pokémon card repositories, card normalizers, and comparison filters.
- Add `testProductApi.ts` or update `/api/products` (or add `/api/cards`) cleanly.

### Phase 3: Contract (Optional Future Cleanup)
- Once Pokémon search is live and validated, either retain multi-domain support as a clean portfolio showcase or archive electronics fixtures/services in a separate commit.

---

## 8. Type Checks, Build & Offline Test Results (Verified Facts)

Executed in `/Users/nishanthapa/Desktop/priceLens/backend` on Node.js `v22.12.0`, npm `10.9.0` (without modifying any database data):

| Command | Status | Observed Output / Notes |
| --- | --- | --- |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** (exit 0) | Clean TypeScript check across `src/**/*.ts` (including uncommitted WIP files). |
| `npm run build` (`tsc`) | **PASS** (exit 0) | Emitted JS + source maps to `backend/dist/`. |
| `npm test` | **PASS** (exit 0) | Ran all 7 offline scripts (`testJsonLd`, `testProductFinder`, `testProductNormalizer`, `testPriceComparison`, `testProductMatcher`, `testProductComparisonPipeline`, `testHttpClient` with mocked `fetch`) + `demoComparison` (3 ranked, 2 excluded, Driftwave Sound cheapest at `$295.00`). |
| `npm run test:api:products` | **FAIL** (exit 1) | `ERR_MODULE_NOT_FOUND`: `backend/src/scripts/testProductApi.ts` is referenced in uncommitted `backend/package.json`, but the file does not exist yet. |
| `test:db`, `test:repo:*`, `test:persistence`, `demo:db`, `test_initial_schema.sql` | **NOT RUN** | Requires live PostgreSQL test run; skipped per audit constraint ("Do not modify existing database data"). |
| `npm run demo:scrape` | **NOT RUN** | Live network scraping script; skipped per offline audit scope. |
