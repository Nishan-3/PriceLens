# PriceLens Engineering & ML Roadmap

This roadmap outlines the **recommended** step-by-step plan to pivot PriceLens from the Sony WH-1000XM5 prototype to a Pokémon trading card singles search engine, while preserving existing data and building strong backend, system design, and machine learning fundamentals.

> **Note:** Everything in this document is a **recommendation / plan**, not currently implemented code.

---

## Guiding Principles

1. **Preserve & Reuse**: Keep `retailers`, `scrape_jobs`, `price_history`, integer-cent math, and existing electronics data intact via additive migrations.
2. **Catalog-First Matching**: You cannot match messy retailer listings accurately without a clean canonical Pokémon card catalog (sets, numbers, rarities, official images).
3. **Deterministic Core, ML Augmentation**: Build deterministic, testable rules first (exact set + number + condition parsing), then add Python ML models where rules hit ambiguity or scale limits.
4. **Ship Vertical Slices**: Validate each phase end-to-end with offline fixtures and PostgreSQL integration tests before adding more retailers.

---

## Milestone 0: Stabilize Current Baseline (Immediate)
**Goal:** Cleanly close or reconcile the in-progress REST API branch before pivoting the schema.
- Decide how to handle the uncommitted WIP on `feature/rest-api` (`app.ts`, `productController.ts`, `productRoutes.ts`, `productQuerySchema.ts`, `searchProducts`).
- Either add the missing `backend/src/scripts/testProductApi.ts` so `npm run test:api:products` passes and commit the baseline cleanly, or fold it into Milestone 1.
- Verify the full PostgreSQL test suite (`test:db`, `test:repo:*`, `test:persistence`, `demo:db`) passes locally against a test database.

---

## Milestone 1: Multi-Domain Database Migration (`002_pokemon_cards.sql`)
**Goal:** Evolve PostgreSQL to store canonical Pokémon cards, card variants, and raw/graded card listings without breaking `001_initial_schema.sql` data.
- **Expand schema (non-destructive)**:
  - Add `product_type` (`'ELECTRONICS' | 'POKEMON_CARD'`) to `products` with `DEFAULT 'ELECTRONICS'`.
  - Convert `(normalized_brand, normalized_model)` and `(product_id, normalized_color)` unique constraints into partial unique indexes for `'ELECTRONICS'`.
  - Create `pokemon_card_prints` (linked 1:1 to `products.id`): `card_name`, `set_code`, `set_name`, `collector_number`, `normalized_collector_number`, `rarity`, `external_id`.
  - Add `language`, `normalized_language`, `finish`, `normalized_finish` support on `product_variants` (or a `pokemon_card_variants` extension table) with partial unique index `(product_id, normalized_language, normalized_finish)`.
  - Extend `listings` with `listing_domain`, extracted card fields (`set_name`, `collector_number`, `language`, `finish`), `card_condition` (`NM | LP | MP | HP | DMG | SEALED | UNKNOWN`), `is_graded`, `grading_company`, `grade`, and domain-specific `CHECK` constraints.
- **Add SQL constraint tests**: `backend/tests/database/test_pokemon_schema.sql` verifying both Sony electronics rows and Pokémon card rows coexist safely.

---

## Milestone 2: Canonical Card Catalog Seeding & Repositories
**Goal:** Populate and query a clean reference catalog of Pokémon cards so retailer listings have something authoritative to match against.
- Choose a canonical card metadata source (e.g., TCGdex or Pokémon TCG API / open dataset) for sets, card names, collector numbers, rarities, and reference images.
- Build TypeScript repositories + Zod schemas:
  - `pokemonCardRepository.ts` (upsert/lookup by `set_code + normalized_collector_number`, search by name/set/number).
  - `pokemonCardVariantRepository.ts` (lookup/create by `productId + language + finish`).
  - Update `listingRepository.ts` and `productPersistenceService.ts` to validate and persist Pokémon card listings cleanly (including variant-aware `offer_key`, e.g., `${url}#${retailerVariantId}`).
- Write isolated PostgreSQL repository tests (`test:repo:pokemon-cards`, etc.).

---

## Milestone 3: Card Normalization, Matching & Condition-Aware Comparison
**Goal:** Adapt the domain services to parse, match, and compare Pokémon card offers accurately.
- **Card Normalizer & Title/Attribute Parser**:
  - Normalize collector numbers (`"199/165"`, `"004/102"`, `"199"`, `"SWSH050"`).
  - Normalize languages (`EN`, `JP`, `Japanese`), finishes (`Holo`, `Reverse Holo`, `1st Edition`, `Full Art`, `SIR`), raw conditions (`Near Mint -> NM`, `Lightly Played -> LP`, etc.), and grading slabs (`PSA 10`, `BGS 9.5`, `CGC 10`).
- **Card Matcher (`cardMatcher.ts` / refactored `productMatcher.ts`)**:
  - Match on `(set, collector_number, card_name, language, finish)` and classify copy state (`raw + condition` vs `graded + company + grade`).
  - Keep the 3-way decision model (`MATCH`, `NO_MATCH`, `UNCERTAIN`) with explicit reason codes (`SET_MISMATCH`, `COLLECTOR_NUMBER_MISMATCH`, `LANGUAGE_MISMATCH`, `FINISH_MISMATCH`, `GRADE_MISMATCH`, etc.).
- **Comparison Service (`priceComparison.ts`)**:
  - Replace hardcoded `condition !== "NEW"` with configurable eligibility filters (e.g., compare within exact `NM`, or `NM/LP`, or `PSA 10`) so users never compare a `DMG` card against an `NM` card by mistake.
- **Fixtures & Offline Tests**: Create realistic HTML/JSON fixtures for 4–5 independent card shops (including Shopify/WooCommerce-style multi-variant structures and graded slabs) to replace Sony as the primary demo.

---

## Milestone 4: Search & Comparison HTTP API
**Goal:** Turn PriceLens into a usable search engine API for a frontend or CLI client.
- **`GET /api/cards` (Search)**:
  - Query by text (`q`), `set`, `collectorNumber`, `language`, `finish`, `condition`, `isGraded`, `gradingCompany`, `grade`, `inStockOnly`, pagination (`page`, `limit`), and sorting (relevance, lowest price).
  - Use PostgreSQL full-text search (`tsvector` + GIN index) and/or `pg_trgm` trigram similarity so typos and partial names (`"charizard 199"`) work fast.
- **`GET /api/cards/:id/offers` (Comparison & Outbound Links)**:
  - Return the canonical card details, all active matched offers grouped or filtered by condition/grade, ranked `totalCents`, exclusion reasons, and direct `url` links to each retailer's product page.
- **`GET /api/listings/:id/price-history`**:
  - Expose historical price points from `price_history` for price-trend charts and "all-time low" badges.

---

## Milestone 5: Ethical Independent Retailer Ingestion (Scraping & Feeds)
**Goal:** Collect live offers reliably from independent online Pokémon card stores without fragile hacks.
- **Target Independent Store Platforms**:
  - Many independent TCG shops run on **Shopify** (which often exposes structured `/products.json` or JSON-LD + variant JSON) or **WooCommerce** / BinderPOS / CrystalCommerce.
- **Upgrade `httpClient.ts` for Production**:
  - Replace the `PRACTICE_URL` lock with a database-driven retailer domain allowlist (`retailers.base_url`), `robots.txt` compliance, per-retailer rate limiting (token bucket / politeness delay), `User-Agent` identification, and conditional requests (`ETag` / `If-Modified-Since`).
- **Worker Process**:
  - Build a worker loop using the existing `scrapeJobRepository.ts` (`claimNextScrapeJob`, `renewScrapeJobLease`, `completeScrapeJob`, `failScrapeJob`, `recoverExpiredScrapeJobs`).
- **Store Adapters**:
  - Build a clean `RetailerAdapter` interface so each store platform (Shopify JSON/HTML, WooCommerce HTML, custom JSON-LD) outputs normalized candidate offers without duplicating persistence logic.

---

## Milestone 6: Python Machine Learning Components
**Goal:** Solve the hard ambiguity and data-quality problems that deterministic rules cannot handle alone.

Recommended progression from highest ROI to advanced:
1. **ML-Assisted Card Entity Resolution (`python/` service or batch worker)**:
   - *Problem*: Independent sellers write titles like `"Charizard ex SIR 151 Alt Art Minty"` without structured set codes or collector numbers.
   - *Approach*:
     - **Stage 1 (Candidate Retrieval)**: Fast lexical + embedding similarity (`pgvector` / FAISS) to fetch top-K candidate canonical cards from the catalog.
     - **Stage 2 (NER / Classifier / Reranker)**: Extract entities (`card_name`, `set`, `number`, `finish`, `condition`, `grade`) and score `(listing, candidate_card)` match probability, routing low-confidence scores to `UNCERTAIN` for human review (active learning!).
2. **Search Query Understanding**:
   - *Problem*: Users type unstructured queries like `"psa 10 jp umbron vmax alt art"`.
   - *Approach*: Lightweight query-parser model / slot-tagger in Python (or fast ONNX export inside Node) that extracts structured filters (`grading_company=PSA`, `grade=10`, `language=ja`, `name=Umbreon VMAX`) before querying PostgreSQL.
3. **Price Anomaly & Mismatch Detection**:
   - *Problem*: A misclassified `$2` bulk card matched to a `$250` illustration rare ruins search trust.
   - *Approach*: Statistical / ML outlier detector (e.g., modified Z-score / Isolation Forest over `price_history` and peer retailer prices per `(variant, condition/grade)`) that flags suspiciously cheap or expensive matches for `UNCERTAIN` quarantine before publishing.
4. **Future / Optional — Card & Slab Image Verification**:
   - Use listing `image_url` to classify stock vs real photo, or run OCR on PSA/BGS/CGC slab labels to cross-check the advertised grade.

---

## Milestone 7: Frontend / Search UI & Observability (Beyond Initial Backend Scope)
- Minimal web search UI displaying card search results, condition/grade tabs, ranked retailer offers with price + shipping breakdown, historical price sparklines, and direct outbound retailer buttons.
- Structured logging, Prometheus/OpenTelemetry scrape success metrics, stale-listing expiration jobs, and dead-letter monitoring for failing retailer adapters.
