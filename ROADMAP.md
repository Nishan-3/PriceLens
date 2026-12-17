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

## Milestone 0: Stabilize Current Baseline (Completed)
- Completed REST API product baseline (`app.ts`, `productController.ts`, `productRoutes.ts`, `productQuerySchema.ts`, `testProductApi.ts`) and verified full PostgreSQL test suite.

---

## Milestone 1–3: Multi-Domain Universal Catalog, Normalization & Comparison (Completed)
- Applied `002_pokemon_cards.sql` through `006_discovery_status_generic.sql` supporting `ELECTRONICS`, `POKEMON_CARD`, and universal `TCG` / `SPORTS` / `NON_SPORTS` collectibles (`tcg_items`, `tcg_item_variants`, `listings`, `catalog_scan_checkpoints`).
- Implemented normalization, matching (`matchTcgOffers`, `compareTcgOffers`), conditional HTTP (`PoliteHttpClient`), Shopify/WooCommerce/JSON-LD Sitemap adapters, and batched transactional persistence.

---

## Milestone 4: Search, Comparison & Historical Price API (Completed on `feature/card-search-api`)
- **`GET /api/cards`** (`cardRepository.ts`, `cardQuerySchema.ts`, `cardController.ts`, `cardRoutes.ts`): Multi-domain search across `TCG`, `SPORTS`, and `NON_SPORTS` with Zod validation, parameterized SQL, BIGINT string IDs, deterministic sorting, bounded pagination, and additive covering indexes (`008_search_indexes.sql`).
- **`GET /api/cards/:id`** & **`GET /api/cards/:id/variants`**: Canonical card detail, per-currency price rollups, and paginated variant summaries.
- **`GET /api/cards/:id/offers`** (`cardComparisonService.ts`): Reuses `compareTcgOffers` / `matchTcgOffers`, groups strictly compatible offers, excludes inactive retailers/listings, stale (>24h), unavailable, and zero-price offers from recommendations, and separates `itemPriceCents` from `deliveredPriceCents` without treating unknown shipping as `$0`.
- **`GET /api/cards/:id/price-history`**: Date-windowed, variant/retailer/currency-filtered historical observations with per-currency min/max/latest and SQL `LAG()` price change deltas without fabrication or interpolation.

---

## Milestone 5: Ethical Independent Retailer Ingestion & Intelligent Refresh (Completed)
- Built `priceRefreshScheduler.ts` + `runPriceRefresh.ts` (`007_refresh_scheduler.sql`) reusing `scrape_jobs`, `FOR UPDATE SKIP LOCKED` claiming, lease renewal/recovery, checkpoints, conditional HTTP `304` freshness (`last_checked_at`), shared per-retailer concurrency/request budgets (`RequestBudget`, `createScopedClient`), configurable refresh intervals (default 24h), HTTP `429 Retry-After`, jittered exponential backoff, access-denial pausing, duplicate active job prevention, dry-run mode, and graceful shutdown.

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
