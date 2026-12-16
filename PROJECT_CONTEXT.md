# PriceLens Project Context

## 1. What PriceLens Is

PriceLens is a **shopping search engine and price-comparison backend** pivoting from a general consumer-electronics prototype to **Pokémon trading card singles** sold by **independent online retailers** (local game stores, independent Shopify/WooCommerce card shops, and specialty TCG boutiques).

Users will:
1. Search for specific Pokémon cards (by card name, set, collector number, language, finish, condition, or graded slab).
2. Compare current prices, shipping costs, total prices, and availability across independent retailers.
3. Click direct outbound product links to buy directly from the chosen retailer.

**Explicit Non-Goals (Out of Scope):**
- PriceLens does **not** process checkout, payments, cart state, escrow, or fulfillment.
- PriceLens is a search and comparison engine with outbound referral/product links.

---

## 2. Technology Stack

### Verified Current Stack
- **Runtime & Language:** Node.js (`v22.12.0` local, CI tests on Node `24`), TypeScript (`^7.0.2`), ES Modules (`NodeNext`).
- **Web Framework:** Express (`^5.3.0`) with `GET /health` and WIP `GET /api/products` & `GET /api/products/:id`.
- **Database:** PostgreSQL (CI runs PostgreSQL `18`) accessed via `pg` (`^8.23.1`) connection pool (`backend/src/config/database.ts`).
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

- **Active branch:** `feature/rest-api` (ahead of `origin/main` `6f48d48` with uncommitted WIP in `backend/package.json`, `backend/src/repositories/productRepository.ts`, `backend/src/server.ts`, plus untracked `app.ts`, `controllers/`, `routes/`, `schemas/productQuerySchema.ts`).
- **Offline tests (`npm test`), `typecheck`, and `build`:** All passing against the existing electronics codebase.
- **Unfinished WIP script:** `npm run test:api:products` fails because `backend/src/scripts/testProductApi.ts` has not been created yet.
- **Database migrations:** Only `001_initial_schema.sql` exists; no database changes have been made for Pokémon cards yet.
