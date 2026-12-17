# PriceLens Project Context

## 1. What PriceLens Is

PriceLens is a **universal trading card discovery, price comparison, and price intelligence backend** covering **TCG, sports cards, and non-sports collectibles** sold by **independent online retailers** (local game stores, independent Shopify/WooCommerce card shops, JSON-LD sitemap stores, and specialty boutiques).

Users will:
1. Search for specific cards and sealed products (by name, game, domain, set, collector number, rarity, edition, language, finish, condition, graded slab, retailer, price range, and currency).
2. Compare compatible offers (item price, known shipping costs, delivered price, availability, and 24-hour observation freshness) across independent retailers.
3. Inspect historical price observations and click direct outbound product links to buy directly from the chosen retailer.

**Explicit Non-Goals (Out of Scope):**
- PriceLens does **not** process checkout, payments, cart state, escrow, or fulfillment.
- PriceLens is a search and comparison engine with outbound referral/product links.

---

## 2. Technology Stack

### Verified Current Stack
- **Runtime & Language:** Node.js (`v22.12.0` local, CI tests on Node `24`), TypeScript (`^7.0.2`), ES Modules (`NodeNext`).
- **Web Framework:** Express (`^5.3.0`) with `GET /health`, `/api/products` (`GET /`, `GET /:id`), and universal `/api/cards` (`GET /`, `GET /:id`, `GET /:id/variants`, `GET /:id/offers`, `GET /:id/price-history`).
- **Database:** PostgreSQL (`18.7` local / PostgreSQL `18` CI) accessed via `pg` (`^8.23.1`) connection pool (`backend/src/config/database.ts`).
- **Validation & Parsing:** Zod (`^4.6.7`) for runtime schema validation; `parse5` (`^8.1.1`) for HTML/JSON-LD parsing.
- **Dev & Test Tooling:** `tsx`, `tsc`, Node.js `node:assert/strict` test scripts, GitHub Actions CI.

### Planned Stack Additions
- **Python ML Services/Pipelines:** Dedicated Python tooling for future Machine Learning components (e.g., card title entity extraction/NER, fuzzy/embedding-based card matching, search query parsing, price-outlier/mismatch detection).

---

## 3. Core Architecture & Mental Model

PriceLens follows a layered backend architecture:

```text
[Independent Retailer Sites / Feeds]
               │
               ▼
   1. Ingestion & Job Queue      (scrape_jobs + httpClient + extractors)
               │
               ▼
   2. Normalization & Matching   (card normalizer + rule/ML card matcher)
               │
               ▼
   3. Catalog & Price Storage    (products -> variants -> listings -> price_history)
               │
               ▼
   4. Search & Comparison API    (Express routes/controllers + ranking engine)
```

### Key Architectural Invariants (Already Established in Codebase)
1. **Integer Cents Only (`price_cents`, `shipping_cents`)**: All money is stored and compared as non-negative safe integers (`0 .. 9,007,199,254,740,991`), avoiding IEEE-754 floating-point rounding bugs.
2. **Explicit Unknowns**: Unknown shipping (`shipping_cents = null`) never silently defaults to `$0.00` free shipping; unknown stock (`in_stock = null`) never silently counts as in stock.
3. **Append-Only Price History**: `price_history` is an immutable time-series log linked to both `listings` and `scrape_jobs` via composite `(id, retailer_id)` foreign keys, guaranteeing a retailer's job can never record a price against another retailer's listing.
4. **Latest-Write Monotonicity**: `listings` uses database-side `last_seen_at` comparisons so out-of-order or stale scrapes cannot overwrite newer listing details.
5. **Direct Outbound URLs**: Every `listings` row stores the retailer's direct `https://` product URL (`listings.url`), allowing PriceLens to link users straight to the offer.

---

## 4. Pokémon Trading Card Domain Model (Target State)

To compare two Pokémon card listings fairly, PriceLens must distinguish **what card it is** from **what condition/grade the copy is in**:

| Concept | Attributes | Example |
| --- | --- | --- |
| **Canonical Card Print** | `card_name`, `set_code`, `set_name`, `collector_number`, `rarity` | `Charizard ex` · `Scarlet & Violet—151 (sv3pt5)` · `199/165` |
| **Card Print Variant** | `language`, `finish` | `English (en)` · `Holofoil (Special Illustration Rare)` |
| **Raw Copy State** | `is_graded = false`, `card_condition` (`NM`, `LP`, `MP`, `HP`, `DMG`, `SEALED`, `UNKNOWN`) | Raw · `NM` (Near Mint) |
| **Graded Slab State** | `is_graded = true`, `grading_company` (`PSA`, `BGS`, `CGC`, `SGC`, `TAG`, `ACE`), `grade` | Graded · `PSA` · `10` |
| **Retailer Offer** | `retailer_id`, `offer_key`, `url`, `price_cents`, `shipping_cents`, `currency`, `in_stock`, `observed_at` | Store X · `$185.00 + $4.99` · In Stock · `https://...` |

### Why This Separation Matters (System Design)
- **Catalog normalization** keeps 1 canonical record for `Charizard ex 199/165 (EN, Holofoil)` even if 40 independent shops spell the title 40 different ways.
- **Offer-level condition & grading** ensures a user searching for a `PSA 10` never sees a `$120` `HP` raw card ranked as the "cheapest" match.
- **Per-variant `offer_key`**: Retailers frequently host NM, LP, and MP (or Holo and Reverse Holo) on the same product page URL with a query parameter (`?variant=...`) or SKU. `offer_key` must uniquely identify the specific sellable offer, not just the base HTML page URL.

---

## 5. Current Repository State (Snapshot)

- **Active branch:** `feature/card-search-api` (branched from `main` `5637849`).
- **Database migrations:** `001_initial_schema.sql` through `008_search_indexes.sql` applied and verified on isolated test databases and the local PostgreSQL 18 database (`142` registered retailers, `78` stocked retailers, `32,513` canonical items across `23` game labels, `47,210` variants, `513,315` listings, `513,332` price observations).
- **Implemented backend capabilities:**
  - Universal card search, detail, and variants API (`GET /api/cards`, `GET /api/cards/:id`, `GET /api/cards/:id/variants`).
  - Compatible cross-retailer price comparison API (`GET /api/cards/:id/offers`) enforcing 24-hour freshness and explicit unknown shipping separation.
  - Historical price API (`GET /api/cards/:id/price-history`) with per-currency min/max/latest summaries and adjacent `LAG()` price deltas.
  - Retailer-aware price refresh scheduler (`backend/src/services/priceRefreshScheduler.ts`, `npm run refresh:tcg`) with configurable intervals, shared per-retailer concurrency/request budgets, HTTP `429 Retry-After`, jittered exponential backoff, access-denial pausing, duplicate job prevention, dry-run mode, and graceful shutdown.
- **Verification:** `typecheck`, `build`, offline unit tests (`test`, `test:tcg`, `test:metrics`), and isolated PostgreSQL integration suites (`test:db`, `test:repo:*`, `test:persistence`, `test:api:products`, `test:api:cards`, `test:scheduler`, `test:tcg:db`, `test:tcg:comparison`, `metrics:validate`) passing. See [API.md](backend/docs/API.md) and [ENGINEERING_METRICS.md](backend/docs/ENGINEERING_METRICS.md).
