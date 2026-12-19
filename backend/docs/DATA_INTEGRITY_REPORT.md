# PriceLens Backend — Data Integrity & Stabilization Report

**Generated:** `2026-12-18T17:35:00Z`  
**Branch:** `feature/us-retailer-expansion`  
**Pre-Cleanup Backup:** `backend/backups/pricelens_pre_audit_cleanup_20261218.dump` (`155 MB`, SHA-256 `0edcab3c21b6cb5a93465a13da7f7c5907ec4b95b3d58140f70a57ecefa4d3ca`, restore-verified into temporary isolated databases prior to production mutations)

---

## A. Before versus After

| Metric | Historical Baseline (`2026-12-18T10:25-06`) | Post-Stabilization (`2026-12-18T17:34Z`) | Delta / Notes |
|---|---:|---:|---|
| Total registered retailers | `183` | `183` | `183` verified distinct |
| Active US retailers | `98` | `98` | `100%` of US catalog |
| Duplicate retailer candidates | Unaudited | `0` | Verified by host, name, cross-URL overlap & live `/meta.json` `shopId` probe across `109` Shopify stores |
| Archived or merged retailers | `0` | `0` | `0` duplicates found; `3` non-duplicate URL/endpoint anomalies repaired (`90`, `32`, `43`) |
| Total listings (all markets/statuses) | `2,613,453` | `2,849,301` | `+235,848` |
| Active US/USD listings | `2,427,441` | `2,635,653` | Net `+208,212` after `45,120` quarantined (~`253k` genuine recovered offers) |
| Confirmed duplicate offers (`offer_key` / URL) | `0` | `0` | `duplicate_offer_groups = 0` (`reportDbStats`) |
| Quarantined invalid/non-TCG listings (`is_active = FALSE` this run) | `0` | `45,120` | `44,738` zero/null-price + `382` verified non-TCG (out of `135,270` total inactive/excluded rows) |
| Matched US/USD listings | `1,753,680` | `1,907,884` | `+154,204` (`1,937,020` all markets) |
| Unmatched (`PENDING`) US/USD listings | `673,761` | `727,769` | Primarily listings missing `language`/`collector_number` + `1,245` single-in-`SEALED` moved out of wrong groups |
| 24h freshness coverage (active US/USD) | `87.37%` (`2,120,769`) | **`99.96%` (`2,634,537`)** | Stale US/USD listings reduced `306,672 -> 1,116` |
| Fresh in-stock comparable products (SQL) | `23,647` (`32,638` groups) | **`29,965` (`43,761` groups)** | `+6,318` comparable products (`+26.7%`) |
| Verified shipping policies populated | `0` | **`34` US retailers** | `10` quantified (`CONDITIONAL_FREE`/`ESTIMATED`), `3` `UNSUPPORTED` (pickup-only), `21` verified `UNKNOWN` |
| Shipping-aware comparable products | `0` | **`19,015` (`26,497` groups)** | `175,719` comparable offers covered (`exact` & `estimated` strictly separated; unknown never `$0`) |
| Historical price observations (`price_history`) | `2,619,050` | `2,923,047` | `+303,997` real price/availability changes; >`1.7M` unchanged writes skipped |
| Expired worker leases (`RUNNING`, expired) | `1` (`job 7034`, `cardshq`) | **`0`** | Safely recovered & reclaimed `job 7034` via `recoverExpiredScrapeJobs()` |
| Database integrity anomalies (orphans/FKs/false matches) | `2,162` audited false-matches | **`0` remaining audited anomalies** | `0` FK/orphan errors; `2,162` false matches remediated (`917` re-matched cleanly, `1,245` detached to `PENDING`) |

### Growth Reconciliation (`778,188 -> 2,427,441` Pre-Cleanup)

Auditing `first_seen_at` hour buckets proved the historical increase was **not** caused by duplicate ingestion:
- Prior wave (`Dec 16 12:00–13:00` + `Dec 17 14:00–15:00`): `778,188` active US/USD listings (`19,509 + 378,605 + 66,991 + 313,083`).
- Expansion/continuation wave (`Dec 17 18:00` `+1,097,344`, `19:00` `+268,314`, `Dec 18 00:00` `+283,595`): `+1,649,253` -> `2,427,441`.
- Cause: Resumed Shopify root/collection scans past pages `13–18` up to `25,000` products per store across multi-condition card variants (`2,613,453` total listings across `585,337` distinct base URLs = `~4.46` variants/product, `0` `(retailer_id, offer_key)` or normalized URL duplicates).

---

## B. Performance & Storage

### API Latency (`backend` against production `pricelens_db`, `2,635,653` active US/USD listings)

Measured via `scratch/baseline_api_bench.ts` using live Express handlers on `pricelens_db`:

| Endpoint & Workload | Target p95 | Baseline Cold / p95 | Post-Opt Cold | Post-Opt p50 | Post-Opt p95 |
|---|---:|---:|---:|---:|---:|
| `/api/cards/stats` (US catalog) | `< 500 ms` | `3,169.09 ms` / `2,999.41 ms` | `207.65 ms` | **`65.40 ms`** | **`69.31 ms`** (`43x` faster) |
| `/api/cards?limit=20&page=1` (`available_first`) | `< 200 ms` | `1,926.00 ms` / `1,681.70 ms` | `28.16 ms` | **`12.43 ms`** | **`13.50 ms`** (`124x` faster) |
| `/api/cards?q=charizard&game=POKEMON&limit=20` | `< 200 ms` | `66.12 ms` / `52.91 ms` | `40.52 ms` | **`22.62 ms`** | **`23.88 ms`** |
| `/api/cards?...&inStockOnly=true&sort=price_asc` | `< 200 ms` | `2,191.73 ms` / `2,159.48 ms` | `221.26 ms` | `199.63 ms` | `263.92 ms` (`~8.2x` faster; `170.69 ms` on `356k` in-stock isolated DB) |
| `/api/cards/suggestions?q=char` | `< 100 ms` | `139.68 ms` / `8.12 ms` | `81.11 ms` | **`1.32 ms`** | **`8.75 ms`** |
| `/api/cards/suggestions?q=pikachu` | `< 100 ms` | — | `15.24 ms` | **`0.44 ms`** | **`0.54 ms`** |
| `/api/cards/:id` (detail + variants) | `< 50 ms` | — | `9.29 ms` | **`5.01 ms`** | **`5.53 ms`** |
| `/api/cards/:id/offers` (comparison engine) | `< 100 ms` | — | `13.50 ms` | **`6.92 ms`** | **`10.25 ms`** |
| `/api/cards/:id/price-history?limit=50` | — | — | `13.55 ms` | **`7.15 ms`** | **`9.06 ms`** |

Key SQL/index optimizations implemented:
- `tcg_item_market_rollups` summary table + statement-level triggers (`migration 012`) eliminating per-request 2.6M-row scans in `marketProductExistsSql`, `inStockOnly` prefiltering, `totals`, `available_first`, and `/api/cards/stats` (`GROUPING SETS` + rollup counts).
- Two-bucket Top-N `UNION ALL` indexed slice (`idx_tcg_items_lower_name_sort`) in `available_first` search avoiding 132k external disk sorts.
- Moved `row_number() OVER ()` outside `LIMIT`/`OFFSET` inside `needsAggregateForSort` (`price_asc`, `price_desc`, `offers_desc`) so Postgres executes in-memory Top-N Heapsort (`~28 kB`) instead of external disk merge sorts.
- Added compact partial covering index `idx_listings_us_usd_in_stock_checked` on fresh priced in-stock US/USD matched rows and fixed `prefix_raw` missing table qualification in `getCardSearchSuggestions`.

### Database Storage & Write Avoidance

| Relation | Before (`pricelens_db`) | After (`pricelens_db`) | Notes |
|---|---:|---:|---|
| `catalog_scan_checkpoints` (bloat root cause) | `282 MB` (`282 MB` TOAST) | **`6,384 kB`** (`~6.2 MB`) | Normalized `page_etags` JSONB into `catalog_checkpoint_pages` eliminating O(N²) TOAST rewrites |
| `catalog_checkpoint_pages` (normalized ETags & keys) | n/a | `39 MB` | Holds per-page validators for all root + sub-feed scans across `13` stores |
| `catalog_subfeed_checkpoints` | n/a | `1,496 kB` | Tracks collection sub-feed discovery + `__root_head__` 1..100 checkpoints |
| `tcg_item_market_rollups` | n/a | `24 MB` | Statement-trigger maintained market rollups (`148k` products) |
| `listings` (heap + TOAST + indexes) | `2,845 MB` | `4,240 MB` | Reflects `+235,848` listings plus new partial covering indexes (`idx_listings_us_usd_active_match`, `idx_listings_us_usd_in_stock_checked`) |
| `price_history` | — | `587 MB` | `2,923,047` immutable observations; `>1.7M` identical snapshots skipped without inserts across Batches 1–16 |
| Total `pricelens_db` size | `3,839 MB` | `5,128 MB` | Reclaimed `~4 GB` temporary `pricelens_isolated_verify` DB dropped |

**Scheduler & Sub-Feed Throughput:** Across controlled live batches (Batches 1–16), `0` unhandled crashes and `0` failed requests occurred before rate limit safeguards; HTTP `304 Not Modified` conditional responses succeeded cleanly (`25` pages on `sydequest-games` in Batch 9, `100` each on `phat-catz`, `gamers-grove`, `sydequest`, `magic-and-monsters`, `dapper-games` in Batches 14–15).

---

## C. Cleanup Ledger

| Phase / Action | Scope / Target | Affected Count | Evidence | Reversibility | Verification |
|---|---|---:|---|---|---|
| Pre-cleanup Backup & Restore Test | `pricelens_pre_audit_cleanup_20261218.dump` | Full DB (`2.61M` rows) | `pg_restore` into `pricelens_restore_verify_20261218` + `pricelens_isolated_verify` | Full point-in-time dump retained locally | `exit 0`, exact row counts verified |
| Retailer Duplicate Audit | All `183` rows in `retailers` | `0` duplicates | SQL host/name/URL audit + live `/meta.json` `shopId` probe across `109` Shopify domains | Read-only audit + `uq_retailers_normalized_domain` index added | Verified `0` duplicate groups |
| Retailer Metadata Fixes (Phase 2) | Retailers `90`, `32`, `43` | `3` rows | `90`: `http://` -> `https://`; `32`: `/collections/role-playing-games/...` -> `/products.json`; `43`: `/products.json` -> `/collections/trading-cards/products.json` | Reversible `UPDATE retailers` | Verified HTTP `200` on new endpoints |
| Quarantine Zero/Null-Price Listings | Active listings with `latest_price_cents IS NULL OR <= 0` | `44,738` listings | Audit found `38,885` `PENDING`, `5,136` `MATCH`, `717` non-TCG/retro game rows | Reversible (`is_active = FALSE`, zero rows `DELETE`d) | Tested on isolated copy first, then applied atomically to `pricelens_db` |
| Quarantine Verified Non-TCG Listings | Funko/Youtooz/Watch/Retro Games/Break/Gift Cert/Darkhold RPG | `382` additional (`469` incl. zero-price overlap) | Explicit regex + retailer `32` RPG / retailer `43` watches | Reversible (`is_active = FALSE`, zero rows `DELETE`d) | Verified regex matches zero true cards |
| Phase 4 False-Match Remediation | `ONE_PIECE` `(SP)/(Manga)/(TR)` (`887`), Singles in `SEALED` (`1,245`), `XY` Latias/Latios (`30`) | `2,162` active `MATCH` rows | Wrong `artwork_variant`, `[SDK-001]`/`Case of the ...` in `SEALED`, shared `xy` setCode | Re-resolved via `persistTcgOfferBatchInTransaction` (`0` duplicate history) | `917` re-matched to true items; `1,245` safely set `PENDING` (`SINGLE`); `0` `OP_SP` or `SINGLE_IN_SEALED` mismatches left |
| Checkpoint Storage Optimization (`012`) | `catalog_scan_checkpoints.page_etags` -> `catalog_checkpoint_pages` | `3,655` pages backfilled, `125` checkpoint blobs compacted | Eliminated `282 MB` JSONB TOAST bloat | `catalog_checkpoint_pages` preserves 100% ETags/keys | `catalog_scan_checkpoints` shrank `282 MB -> 6,384 kB` |
| Expired Lease & Earlier-Page Stale Recovery | `scrape_jobs.id = 7034` (`cardshq`), `6` `EXHAUSTED` stores (`72k` stale), `13` 25k-limited stores (`225k` stale) | `1` lease, `305k+` stale rows refreshed | Fixed `tcgCatalogRunner` earlier-page reconciliation, `evaluateCandidatePlan` pending reclaim order, and `tcgPersistenceService` cross-scope `last_scan_id` guard | Idempotent checkpoints & subfeeds | `expired_leases = 0`; US/USD 24h freshness **`99.96%`** (`in-stock` freshness cleanly tracked) |
| Shipping Policies Activation (`011`) | `retailer_shipping_policies` for audited US retailers | `34` retailers (`422k+` active offers, `19,015` comparable products) | Live fetched `/policies/shipping-policy` URLs with exact verified timestamps | Additive table (`ON CONFLICT DO UPDATE`) | Unknown shipping verified `deliveredPriceCents = null` in `testCardApi` + `testShippingPolicy` |

---

## D. Remaining Blockers

1. **Historical `The List` Canonical Items Created Before `compareSet()` Guard:**  
   `compareSet()` and `tcgComparison.ts` now prevent `setCode` collisions when `setName` values disagree (`The List` vs `Modern Horizons 2`, `XY` Latias vs Latios), and future ingestion will never merge them. Pre-existing `tcg_items` where `The List` (`Anax and Cymede | The List | #186`) had already absorbed `/anax-and-cymede-theros` listings before our fix were left conservative rather than bulk-deleted without individual set re-crawls. **Next step:** Run a controlled re-crawl/audit of `MTG` items having `normalized_set_name = 'the list'` whose listing URLs omit `the-list`.
2. **`inStockOnly + price_asc` Cold/p95 Target (`263.92 ms` vs `< 200 ms` Target):**  
   Live `p50` hit `199.63 ms` on `pricelens_db` (`390,710` fresh in-stock US/USD listings -> `~12x` faster than the `2,191 ms` baseline), while `p95` was `263.92 ms` because sorting `min(latest_price_cents)` dynamically across all `390k` fresh in-stock listings still groups ~`80k` products in single-threaded CTE execution under default `4 MB` `work_mem`. **Next step:** Either increase `work_mem` per session or add a rolling 24h in-stock price column / materialized bucketed price cache if strict `< 200 ms` p95 is required under >`400k` in-stock listings.
3. **Shipping Policy Coverage (`34 / 98` Active US Retailers Audited):**  
   `34` high-volume US retailers now have live-verified policies in `retailer_shipping_policies`, covering **`19,015` / `29,965` (`63.5%`)** of comparable products (`10` quantified conditional/estimated, `3` local-pickup `UNSUPPORTED`, `21` explicitly carrier-calculated `UNKNOWN`). The remaining `64` US retailers still require manual policy page review where non-standard paths exist.
4. **Remaining `PENDING` Listings (`727,769` US/USD) & Rate-Limited Store (`constellation-collective`):**  
   `pending` listings predominantly lack `collector_number` or `language` from source feeds (cannot be matched accurately without risking false positives). Additionally, `constellation-collective` (`112`) encountered Cloudflare `HTTP 429` after `61` sub-feed pages in Batch 16 and was cleanly paused for `24h` (`PAUSED_ACCESS_DENIED`) to respect site limits.

---

## E. Git and Testing

- **Modified Source Files:** `backend/src/ingestion/tcgCatalogRunner.ts`, `backend/src/normalizers/tcgNormalizer.ts`, `backend/src/services/tcgPersistenceService.ts`, `backend/src/services/priceRefreshScheduler.ts`, `backend/src/services/tcgComparison.ts`, `backend/src/repositories/retailerRepository.ts`, `backend/src/repositories/cardRepository.ts`, `backend/src/scripts/comparePersistedOffers.ts`, `backend/src/scripts/testTcgIngestion.ts`, `backend/src/scripts/testTcgPersistence.ts`, `backend/src/scripts/testRetailerRepository.ts`, `backend/src/scripts/testRefreshScheduler.ts`, `backend/src/scripts/testCardApi.ts`.
- **Pre-existing Modified/Untracked Work Preserved:** `backend/package.json`, `backend/src/ingestion/{jsonLdSitemapAdapter,shopifyAdapter,tcgHttpClient,woocommerceAdapter}.ts`, `backend/src/repositories/scrapeJobRepository.ts`, `backend/src/scripts/{recoverPendingOffers,runPriceRefresh}.ts`, `backend/src/services/{cardComparisonService,shippingPolicyService}.ts`, `backend/src/scripts/testShippingPolicy.ts`, `backend/migrations/{011_shipping_policies,012_checkpoint_pages_subfeeds_and_safeguards}.sql`, `backend/data/`, and prior audit docs in `backend/docs/`.
- **Post-Final-Edit Test Verification (All `20` npm scripts executed against code & disposable Postgres schemas — `0` failures, `0` skipped):**
  - `npm run typecheck`, `npm run build` -> PASS
  - `npm run test` (7 core unit scripts + `demo`) -> PASS
  - `npm run test:tcg`, `npm run test:shipping`, `npm run test:metrics`, `npm run metrics:validate` -> PASS
  - `npm run test:db` (PostgreSQL `18.7`) -> PASS
  - `npm run test:repo:products`, `test:repo:variants`, `test:repo:retailers`, `test:repo:listings`, `test:repo:scrape-jobs`, `test:repo:price-history` -> PASS
  - `npm run test:persistence`, `test:api:products`, `test:api:cards`, `test:scheduler`, `test:tcg:comparison`, `test:tcg:db` -> PASS

---

## F. Frontend Readiness

**Status: READY FOR FRONTEND INTEGRATION.**

Customers can now reliably:
1. **Search cards & autocomplete quickly:** Default US card search responds in `12.43 ms` p50 / `13.50 ms` p95, filtered searches in `22.62 ms` p50, and prefix suggestions in `1.32 ms` p50 (`8.75 ms` p95), querying `2,635,653` active US/USD listings across `29,965` fresh comparable products (`99.96%` fresh within 24h).
2. **Compare legitimate compatible offers:** Competing retailer offers are strictly grouped by canonical item + variant (`language`, `finish`), `condition`/`grading`, `edition`, `artworkVariant`, `isPromo`, `packCount`/`cardsPerPack`, excluding accessories, zero-price, inactive, and stale observations.
3. **Inspect price history:** `2,923,047` immutable observations with duplicate-snapshot write suppression and `/api/cards/:id/price-history` p95 at `9.06 ms`.
4. **Distinguish exact vs policy-estimated delivered prices:** Unknown shipping and local-pickup-only retailers (`deliveredPriceCents = null`) are never conflated with `$0` free shipping, while `19,015` comparable products carry verified `CONDITIONAL_FREE` / `ESTIMATED` policy estimates (`estimatedShippingCents`, `estimatedDeliveredPriceCents`, `shippingPolicySourceUrl`, `shippingPolicyVerifiedAt`).

## G. 2026-12-18 Stabilization Addendum

| Check | Result |
|---|---|
| Backup | `pricelens_pre_014_20261218T211706Z.dump`, SHA-256 verified, restored into a disposable database with identical fingerprints (listings, match state, history, constraints, indexes, triggers, functions) |
| Migration 014 | Applied live after a full-size rehearsal (0.34 s); CI chain 001–014 and the down/up round trip pass |
| The List reprints on original items | 255 → 0 (journaled; rehearsed rollback reproduces the pre-state exactly) |
| Guard-demoted matched listings | 75 found → 75 restored to their original products; regression fixed in `f1596f3` |
| Corrected singles without condition | 5,525 kept PENDING (no source condition) |
| Active zero-price listings | 0 |
| Rollup discrepancies (full recompute) | 0 |
| Pre-existing price history (2,923,096 rows) | Row-hash identical; 0 deleted or mutated; +2,108 new observations |
| SQL/engine parity (100-product sample) | 0 mismatches |
| Open | 6 The List alias-code splits (`LIST`/`PLIST` vs `PLST`); artwork label synonyms (comparison-safe); 72-hour soak running, started at 86.43% freshness |

Details and evidence are in [INDEPENDENT_AUDIT_REPORT.md §14](INDEPENDENT_AUDIT_REPORT.md).

## H. Release-preparation integrity check (2026-12-18)

| Check | Result |
|---|---|
| Scheduling fix (db566b0) | No timestamps, listings or denominators were altered. The US/USD denominator grew from 2.64M to 2.78M through newly discovered active listings |
| Freshness | 85.19% → 88.09% in 20 minutes after the fix. Target of 95% not yet reached |
| LIST/PLIST alias items | 311 items with 3,977 MATCH and 70 PENDING listings. Rehearsed on a full disposable copy: 3,977 re-matched, 0 ambiguous, history fingerprint identical, rollback 3,977/3,977 exact. **Not applied in production, awaiting approval** |
| "The List Reprints" (405 PENDING) | Different label, deliberately not mapped |
| Condition-unknown singles | Still PENDING. None were forced to match |
| Active zero-price listings / expired leases | 0 / 0 |
| Price history | 3,119,749 rows. Append-only; no rows mutated by this work |

Details are in [INDEPENDENT_AUDIT_REPORT.md §15](INDEPENDENT_AUDIT_REPORT.md).

## I. LIST/PLIST remediation (executed 2026-12-18)

| Check | Result |
|---|---|
| Backup | `pricelens_pre_plist_remediation_20261218T223333Z.dump`, SHA-256 verified, restore-tested (identical fingerprints) |
| Re-matched | 3,952 listings to PLST; identity-exact 3,952/3,952; 0 ambiguous; 0 concurrent changes |
| Rollback | Rehearsed on the restored copy: 3,952/3,952 exact |
| Preserved | 70 unknown-condition PENDING; 405 "The List Reprints"; all 311 alias items |
| Price history | 3,194,179 pre-existing rows hash-identical; new rows are 213,440 first observations and 9,501 real changes, with 0 redundant |
| References | 0 dangling variants; 0 alias items with active matches; 0 PLST duplicates |

Details are in [INDEPENDENT_AUDIT_REPORT.md §16](INDEPENDENT_AUDIT_REPORT.md).

## J. Post-remediation verification and migration 015 (2026-12-19)

- Migration 015 (`listings` autovacuum thresholds) was applied live after a checksum-verified backup (`pricelens_pre_015_20261219T001242Z.dump`, 304,694,038 bytes). It is a reloptions change only and alters no data. Rollback: `migrations/rollback/015_listings_autovacuum.down.sql`.
- LIST/PLIST remediation, re-verified:
  - all 3,952 journaled listings still exist, are active, MATCHed and on their target PLST variants;
  - 0 alias items with active matches; 0 dangling variants;
  - history rows with id ≤ 3,194,189 are unchanged (3,194,179 rows, fingerprint 3981203022815770204439).
- New listings since 22:33Z: 1,398,914, all with distinct `(retailer_id, offer_key)`. There are 0 active `(retailer, url, variant)` duplicates.
- Pre-existing weak identifier: three non-Shopify retailers carry `external_offer_id = '1'` on many distinct-URL PENDING listings. No duplication results, but the field is not an identifier for those retailers.
- The committed remediation ledger contains only public catalog fields and internal IDs, with no personal data or credentials.
