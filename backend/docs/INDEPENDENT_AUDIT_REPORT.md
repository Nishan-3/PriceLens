# PriceLens independent backend audit

**Verdict — PARTIAL. Hold production sign-off.** The committed backend builds from a clean checkout. All 20 requested checks passed on the final working tree. A two-writer test reproduced a false active-offer count under migration 012. This audit also found a checkpoint race and a path that could reactivate a zero-price listing. The fixes are local and require deployment.

**Evidence boundary.** On December 18, 2026, the production connection via the configured Node client and a loopback TCP connection timed out. A Unix-socket attempt returned Postgres.app’s explicit denial because the client permission dialog was unconfirmed. The local database measurements below use a full independent restore of the **pre-cleanup** dump. No live scraping, production changes, remote pushes, or production cache flushes were performed. The repository contains backend/AGENTS.md and an ignored backend/CODEX_REPORT.md. No CODEX.md was found. The original reports and untracked work were preserved.

## 1. Baseline and cleanup

| Metric | Reported after stabilization | Independent result |
|---|---:|---|
| Retailers / active US | 183 / 98 | 183 / 98 in the backup |
| Listings, all markets | 2,849,301 | 2,613,453 before cleanup |
| Active US/USD | 2,635,653 | 2,427,441 before cleanup, including 1,753,680 matched and 673,761 pending |
| Fresh within 24 hours | 2,634,537 / 99.96% | Reported division gives 99.95766%. At 18:33 UTC the backup has 2,118,404 / 2,427,441 = 87.27%. Same backup count using the 17:34 UTC cutoff. |
| Fresh comparable products / groups | 29,965 / 43,761 | Restored SQL 22,752 / 31,255. Real engine 23,518 / 32,471. See §3. |
| Verified shipping policies | 34 | Migration 011 adds the table. Replaying it on the backup supplies zero policies. Current inventory unavailable. |
| Expired running leases | 0 | One in the backup. A restored job does not renew. Current value unavailable. |
| Price observations | 2,923,047 | 2,619,050 before cleanup |
| Stabilization commits | 8 | 8 from local origin/main (d78ef8a) through 1117ed3 |

The dump predates the reported 235,848 additional listings and the cleanup. Elapsed time changes the freshness numerator even with no writes. Historical as-of reconstruction also needs the listings, activation state and retailer eligibility at the measurement instant. A cutoff applied to today's latest timestamps cannot recover overwritten observations. The backup reproduces the earlier listing denominator exactly. It does not establish the post-cleanup numerator or the claimed transitions.

| Cleanup claim | Result |
|---|---|
| 44,738 zero/null-price rows quarantined | Exactly 44,738 **active candidates before cleanup** across all markets. Current state and identity-by-identity survival unverified. |
| 382 additional non-TCG rows | The committed report describes a predicate but has no row-ID manifest or complete executable cleanup. Exact transition count unverified. |
| 917 rematched and 1,245 moved to PENDING | Incorrect pre-cleanup mappings confirmed. Counts and subsequent matches require a post-cleanup snapshot. |
| No lost legitimate data or history | All 2,619,050 historical observations restored with valid foreign keys. Preservation across cleanup requires an anti-join and payload comparison against the later database. |

**Backup.** The 155 MiB custom dump had SHA-256 `0edcab3c21b6cb5a93465a13da7f7c5907ec4b95b3d58140f70a57ecefa4d3ca`. Both the archive listing and full three-job restore with exit-on-error succeeded. The restore used its own socket-only PostgreSQL cluster. The dump is locally readable and has group/other read permission in its directory. Effective access depends on directory permissions. Off-host recovery, retention, RPO and restore time objectives remain unverified.

## 2. Integrity and reconciliation

Full restored-table scans found **zero duplicate groups** for normalized retailer domain, lowercase trimmed retailer name, retailer plus offer key, retailer plus exact URL, retailer plus Shopify variant identifier, canonical indexed item identity, and canonical product/language/finish variant. There were zero duplicate listing/job observations, identical timestamped snapshots, or consecutive unchanged price/shipping/currency/stock tuples. The restore rebuilt and validated all 16 pre-cleanup foreign keys against the restored rows.

Four retailer/external-ID groups repeat the value 1. Inspection showed JSON-LD page-local offer ordinals under distinct product URLs and keys (retailers 78, 157, 169, 186). There were 354,725 retailer/Shopify product IDs with multiple distinct variants. Different retailers selling the same print are legitimate competitors. Index uniqueness cannot detect unrelated keys for the same physical SKU or two editions collapsed onto one product.

Across all rows there were zero active listings on inactive retailers, malformed HTTP(S) product URLs under the recorded syntax check, in-stock/zero-quantity contradictions, or missing/non-three-letter currency codes. Currency syntax does not prove commercial correctness. URL reachability and real stock were not checked. All 44,738 invalid active prices remain visible in the historical copy.

| Restored dimension | Counts |
|---|---|
| Platform | Shopify 2,613,119 • JSON-LD sitemap 334 |
| Match status | MATCH 1,783,089 • PENDING 830,364 |
| Availability | In stock 423,775 • out of stock 2,189,678 |
| Lifecycle | Active 2,517,800 • inactive 95,653 |

The 2,260-row reconciliation includes retailer, game, platform, match status, listing activity and stock. Summing its count column yields 2,613,453. [Reconciliation CSV](independent-audit/pre-cleanup-listing-counts.csv) · [Integrity SQL](independent-audit/integrity.sql)

## 3. Matching and comparison

The seeded sample includes 640 active matched listings across 74 retailers, 26 games/franchises, 411 singles and 229 sealed classifications. It takes 320 risk-stratum listings and 320 other listings, rotating through retailer/game/category/risk strata. Risk includes grading, special artwork, The List and sealed products. Four sampled rows are graded. Source titles support the grading company and numeric grade on all four, including a sequential two-card lot whose unit of sale deserves review.

Stored listing and canonical collector number, language, finish and edition agreed on all 640, case-insensitively. Eight set-name differences include synthetic codes and missing listing labels. Thirteen artwork fields differ, including Enchanted and Alternate Art. Across these six fields 621/640 agree. Copy condition is listing-level. Neither agreement with another normalized column nor a populated condition proves that the retailer actually sold that copy.

**Observed title review.** 229 titles support single, name, set and number. Another 116 explicitly support the sealed category. At least 79 contradict the sealed classification, and 216 did not meet the conservative positive or negative title criteria. Among the 424 adjudicated titles, 345/424 (81.4%) passed the applicable title check. Even if every unresolved row were correct, at most 561/640 (87.7%) could be entirely correct in this historical sample. The positive criteria differ by category. Full copy-level precision remains unmeasured. This risk-enriched historical sample cannot estimate current catalog precision. Every negative ID and its source title is in the CSV. [Sample and row decisions](independent-audit/pre-cleanup-match-sample.csv) · [Deterministic selection SQL](independent-audit/sample.sql)

Examples include Heavy Storm [YSD-EN027] Common (48113), Misty's Seadra prerelease promo (478579), and a scale statue (515538) attached to sealed products. Outside the sample, listings 137505 and 137509 explicitly say Theros in title and URL while their canonical set is The List. The database identity index and persistence lookup use the first available set code/name. A comparison-time compatibility guard alone cannot prevent a shared set code from attaching an offer to the wrong canonical row. Candidate mapping also falls back to canonical artwork when the listing artwork is absent, which can conceal conflicting evidence.

**Engine replay.** One repeatable-read snapshot drove the US/USD comparison SQL and the actual repository candidate lookup plus buildCardOffersComparison. For all 35,559 products with positive, fresh, in-stock offers at two or more retailers before copy matching, the engine retained 23,518 products and 32,471 groups with two distinct eligible retailers. SQL retained 22,752 products and 31,255 groups. Intersection 22,695 products, SQL only 57, engine only 823. SQL requires a positive price spread, groups by barcode and uses listing attributes. The engine accepts equal prices, normalizes attributes, applies identity checks and uses canonical fallbacks. These are reproducibly different populations. A per-product attribution to each predicate remains open. The API's raw comparableGroupCount can include single-retailer groups.

## 4. Ingestion and scheduling

Root pages persist offers, job completion and checkpoint deltas together. The root generation lock rejects superseded runs. Listing uniqueness spans collection scopes. HTTP 304 refresh uses cached page offer keys scoped by retailer and a monotonic observation-time predicate. Partial root refresh with inventory preservation and collection scans retain unseen inventory. A restored fixture exercised continuation, earlier-page reconciliation, page-size invalidation, stale/tied writes, 304 history suppression, and completed-scan delisting.

The collection head cap is computed from 25,000 products and the page size, or 100 pages at 250. Root-head and primary scans may share an endpoint and normalized page keys. Collection page keys for numbered pages omit page size. Changes to page size during a partial collection scan, clock skew between workers, and interleaved root/head validators still require dedicated tests. The run timestamp is captured once, so observation order across long overlapping runs can differ from source response order.

Local fixes now claim a subfeed generation with a conditional update and fence page/final checkpoint writes. Superseded page transactions roll back. Retryable interrupted subfeeds are eligible again. Blocked/interrupted feeds cannot alone satisfy the all-exhausted flag. PostgreSQL 18 OLD/NEW values from the upsert now determine history changes against the row version actually overwritten. A two-client test verifies one price transition for overlapping root/collection observations and rejects a late older observation. Zero-price offers stay inactive through both persistence entry points. Non-TCG exclusions still depend on classification. There is no durable manual quarantine tombstone.

**Sustainability is unproven.** Tests demonstrated expiration/reclaim, competing workers, rollback, bounded requests, 304, retry jitter, Retry-After, denial pause and partial continuation. The shipped command executes one cycle. No recurring production invocation or long-horizon fairness evidence was found. The default admits five retailers, concurrency two, five pages per root run and 15 requests per retailer. Planning prioritizes US retailers, due day, stocked/competing inventory and recent change activity before oldest refresh. A low-volume retailer can lose successive slots. Lease renewal and recovery do not establish 24-hour service levels.

At the reported inventory size, 95% needs at least **2,503,871 distinct listings checked per rolling day**, about 29/second sustained. At historical scale the backup has 507,886 distinct query-stripped active US/USD product URLs. At 250 products per page, a complete pass is roughly 2,032 full pages before overlap, retries, partially full pages, non-Shopify requests and discovery. This is a scale estimate, not an observed daily request count. 304 saves payload, while the scheduler still needs to revisit pages and persist freshness. No large live batch was launched.

## 5. Shipping

Migration 011 applied successfully. It supplies schema/uniqueness and range/status checks, with no policy seed. A clean migration cannot reproduce the claimed 10 conditional/estimated, 3 unsupported and 21 checkout/unknown policies. The tests verify unknown/missing prices, threshold estimates, minimum order, destination and currency mismatch, listing-level exact override and overflow. Two distinct compatible retailers with payable totals are required for coverage.

**Measured pre-cleanup engine coverage: zero exact and zero exact-or-estimated products. Current coverage: unknown.** The restored copy has no populated policies. The claimed 19,015 products cannot be accepted as delivered-price comparisons based on policy-row presence. For production, recompute after applying single-item subtotal, minimum, destination and currency restrictions, using two distinct eligible retailers in the same group. Unknown, unsupported and unmet thresholds without a usable rate contribute no total.

Listing-level shipping takes precedence before policy restrictions. An EXACT_FLAT policy is displayed as an estimate via the flat-rate fallback. Estimated totals are exposed per offer but are excluded from exact delivered ranking. Verification date is nullable and is displayed without expiry enforcement. Exceptions are free text and the evaluator receives no product class or subnational destination. Sealed-item or regional exclusions cannot be enforced reliably. The source URL in the shipping test could not be independently retrieved. All 34 current source pages, dates, restrictions and published terms need attestation.

## 6. Database and API measurements

On the restore, 012 backfilled 3,655 validator pages. The parent occupied 24,788,992 bytes before migration, 24,846,336 immediately after and 557,056 after ordinary vacuum/analyze. The normalized page relation occupied 28,483,584 bytes after vacuum. The compact restore started without the historical database's reported bloat. The 282 MB to 6.2 MB historical physical reduction cannot be inferred from these results. The parent and child together occupy more space than the restored parent initially did.

Post-migration relation sizes were 2,750,603,264 bytes for listings, 531,595,264 for history and 14,876,672 for rollups. Full rebuild comparison found zero differences in offer count, variant count or maximum qualifying timestamp. Search checks the maximum timestamp against the current rolling window. Concurrent writes exposed an additional failure: after both final offers were disabled, 012 reported one active offer. With migration 013 the same test reported zero. It serializes recomputation by product before reading the aggregate. Existing drift requires separate reconciliation. The audit did not apply 013 to production.

Bounded EXPLAIN ANALYZE with BUFFERS and LIMIT 20 used index-only scans on the rollup freshness, normalized name sort and in-stock checked-at indexes. Execution times were 0.017, 6.854 and 6.891 ms, with zero heap fetches. These are index probes. They do not represent full endpoint costs. [SQL for rollup verification and plans](independent-audit/rollups-and-plans.sql)

**HTTP benchmark.** Express over loopback, PostgreSQL read-only, migrated pre-cleanup restore, one client, 31 requests per workload. First request is cold to that workload in the process, with shared database and OS caches. Remaining 30 requests give nearest-rank p50/p95. All 341 returned successful JSON. Checks included filter game, response shape, HTTP status, and null exact total on unknown-shipping offers. Card 8862 was selected by highest active rollup count. This measures one host and a smaller inventory than the prior benchmark.

| Request | First ms | p50 ms | p95 ms | Reported p95 ms |
|---|---:|---:|---:|---:|
| Default page 1 | 44.02 | 10.32 | 11.95 | 13.50 |
| Stats | 72.58 | 52.76 | 57.50 | 69.31 |
| Suggestions char | 50.79 | 0.34 | 0.60 | 8.75 |
| Suggestions pika | 34.78 | 0.32 | 0.47 | — |
| Charizard, Pokémon | 29.36 | 20.73 | 22.53 | 23.88 |
| Dragon, MTG, page 2 | 47.54 | 40.33 | 47.72 | — |
| Default page 100 | 215.75 | 189.20 | 220.21 | — |
| In-stock singles, USD, ascending price | 162.62 | 147.50 | 159.43 | 263.92 |
| Card detail | 8.05 | 3.44 | 3.99 | 5.53 |
| Offers | 11.17 | 5.51 | 10.49 | 10.25 |
| Price history, 50 | 11.42 | 4.13 | 4.87 | 9.06 |

## 7. Security, deployment and Git

- Reviewed card queries bind user values and construct sort/filter clauses from schema-constrained options. Search caps limit at 100 and offset at one million. History caps offset at 100,000. Offers are unpaginated. No application-level inbound rate limit or API database statement timeout was identified.
- Express returns generic 500s, handles malformed JSON and URIs, and has a liveness-only health endpoint. No explicit CORS allowlist was found. Same-origin deployment can work through a proxy. Cross-origin browser deployment needs configuration. The API server lacks HTTP drain and pool shutdown signal handling. Pool maximum is ten per API process, with a five-second connect timeout.
- The ingestion client enforces HTTPS, rejects URL credentials, sets byte/time/request budgets and manually checks redirects. Its private-address check examines host strings, and the allowed-domain helper permits every host when no set is supplied. No validated DNS address pinning for the outgoing connection was found. Restrict outbound destinations before enabling untrusted or broadly discovered endpoints. [OWASP SSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- npm audit returned exit 0 and zero known advisories. Tracked path inspection found only environment examples among environment/key/dump patterns, with no checked-in dump, node_modules or dist. This was not a historical credential-content attestation. Production secret injection, TLS, egress controls, external alerts and backup access controls require deployment evidence.
- **7694ebd** added a normalized-domain guard. **227ce1e** improves comparison/set and category handling, with persistence identity still at risk. **91d6a2a** adds Shopify collection/head processing. **083f451** changes retry admission. **fb63a8e** adds normalized validators, rollups and timestamp ordering, with the reproduced races above. **e285c73** adds policy evaluation. **bde1e6a** accelerates search and stats. **1117ed3** adds regression coverage and the prior report.
- The original CI only migrated through 010 while newer tests depend on public 011/012 relations. CI now applies through 013 and runs shipping tests. Release must sequence 011, 012, 013 once, before starting dependent workers. Migration 012 builds indexes and backfills inside a transaction. Measure lock duration on a production-sized clone and establish a maintenance window. Migration 013 and history upserts were tested on PostgreSQL 18. Remote CI and deployment were not run.
- An untouched git archive of 1117ed3 passed npm ci and npm run build. The default import from committed inputs parsed 142 retailers. The other 41 registrations and the 34 policy records cannot be reproduced by the committed default import and migrations alone. Existing untracked data and retailer documents were preserved. Neither commits nor migrations were pushed.

## 8. Verification commands and outcomes

Executed from backend unless indicated. Integration scripts used disposable schemas in a separate temporary cluster. Socket settings and credentials are omitted.

| Command | Exit / evidence |
|---|---|
| git status --short --branch, git log, git archive HEAD backend | 0. Clean tracked tree at entry, eight local commits. Existing untracked files recorded. |
| shasum -a 256, pg_restore -l, pg_restore --exit-on-error --no-owner --no-acl -j 3 | 0 for all. Full restored data and constraints queried. |
| psql -X -v ON_ERROR_STOP=1 -f migrations/... | 001–012 on fresh regression database, 011–012 on populated restore, 013 on regression database. All exited 0. |
| npm ci and npm run build on untouched archive | 0, 0 |
| npm run typecheck, build, test, test:tcg, test:shipping, test:metrics, metrics:validate, test:db | Each exit 0 |
| npm run test:repo:products, test:repo:variants, test:repo:retailers, test:repo:listings, test:repo:scrape-jobs, test:repo:price-history | Each exit 0 |
| npm run test:persistence, test:api:products, test:api:cards, test:scheduler, test:tcg:comparison, test:tcg:db | Each final exit 0 |
| npm run demo:db and npm audit --json | Each exit 0 |
| Negative control with migration 012 alone | Exit 1, actual active-offer count 1 versus expected 0. Same overlap with 013 exited 0. |
| First pass of test:tcg:comparison and test:tcg:db | Both exited 1. Their subprocesses used TCP instead of the URL's socket option. Both passed after the harness fix. |
| Initial rollup fixture | Failed inserting an explicit identity. Corrected to use the database-generated ID and repeated both controls. |

## 9. Release blockers and next action

| Priority | Finding and release condition |
|---|---|
| P0 | None established by the available evidence. |
| P1 | Production data and cleanup remain unverified. Obtain a read-only post-cleanup snapshot, diff stable IDs and history payloads against the backup, and reconcile exact false-match/quarantine cohorts. |
| P1 | Deploy and validate rollup, worker fencing, zero-price and idempotent history fixes. Compare stored rollups with a full independent aggregate and repair drift in a separately approved data operation. |
| P1 | Confirmed historical false matches and code-level set-code/canonical fallback ambiguity. Revalidate the sampled IDs and conflicting set/printing cohorts against retailer evidence before advertising compatible prices. |
| P1 | Shipping sources, scope and actual two-retailer coverage unverified. Hold delivered-price claims until policy inventory and eligibility are audited. |
| P1 | No demonstrated automatic 95% freshness. Verify scheduled invocation, request budgets, starvation and per-retailer freshness over multiple rolling days. Verify ingestion egress controls. |
| P2 | Validate changing collection page sizes and cross-scope validators. Rehearse migration locks, backup permissions, off-host recovery, API readiness/draining, limits and load latency with realistic concurrency. |
| P3 | Document reproducible retailer/policy bootstrap, align SQL comparison definitions with API reporting, and retain machine-readable cleanup manifests. |

**Frontend verdict.** Proceed with staging search, suggestions, detail and history integration. Hold customer-facing guarantees about compatible editions, delivered-price savings, fresh availability, and production latency.

**Next action.** Obtain a read-only post-cleanup dump or approve the local Postgres.app client. Restore that snapshot separately, repeat the attached checks, join both datasets on listing and observation IDs, and verify the 34 policy sources and two-retailer coverage. Review candidate data repairs and before/after counts separately from code deployment. No production remediation was performed.

---

## 10. Post-Audit P1 Resolution Update (`2026-12-18`)

All local code, regression tests, and read-only production reconciliations have been executed against live `pricelens_db` (`2,849,301` total listings) and an independent temporary restore (`pricelens_backup_reconcile`) of `backend/backups/pricelens_pre_audit_cleanup_20261218.dump` (`2,613,453` listings; `2,619,050` observations). Live production tables and schemas (`013`) were **not** mutated during this pass pending explicit approval for production migrations and data repairs.

### Resolved Verification & Code Fixes

| P1 Blocker | Measured Live / Test Result | Status |
|---|---|---|
| **1. Live DB verification & backup reconciliation** | Joined live `pricelens_db` against `pricelens_backup_reconcile`: **`0` missing backup listing IDs** (`2,613,453` retained + `235,848` new = `2,849,301`), **`0` missing and `0` mutated `price_history` observations** across all `2,619,050` backup snapshots. Transition audit verified `22,959` deactivated zero-price candidates, `540` positive-price exclusions, `2,002` `MATCH -> PENDING`, and `4,705` variant reassignments, while proving **`24,114` active zero-price listings** (`21,779` reactivated pre-fix + `2,335` newly ingested) on live `pricelens_db`. Rollup drift audit on live `pricelens_db`: **`0` `offer_count_drift`, `0` `variant_count_drift`, `8` `us_latest_in_stock_checked_at` drift rows**. | Reconciled (code fix tested; live repair/013 deploy awaiting approval) |
| **2. Product identity & matching fixes** | Fixed `classifyCategory()` in `src/normalizers/tcgNormalizer.ts` (`[YSD-EN027]`/`[PSM009]` codes, bracketed `[Starter Deck: ...]`, `[2026 Gift Box]`, `(Theme Deck Exclusive)` singles, `//` split cards), fixed `(Prerelease) - WoTC Promo` set extraction, disambiguated `The List` -> `PLST` and `XY Trainer Kit: Latias` / `Latios` canonical set codes in `parseSetAndNumber()`, and removed `COALESCE(l.artwork_variant, ti.artwork_variant)` fallback in `src/repositories/cardRepository.ts`. Identified `3,436` live `SEALED`-misclassified singles and `230` historical original-set listings attached to canonical `The List` rows awaiting approved repair. | Code & tests fixed; live data repair awaiting approval |
| **3. SQL vs comparison-engine parity** | Aligned `src/scripts/comparePersistedOffers.ts` (removed `l.barcode` from `copy_key` and removed mandatory `max > min` price spread) and `src/scripts/reportDbStats.ts` (`cmp_stats` 24h freshness, positive price/stock, normalized copy attributes, `>= 2` retailers), and updated `summary.comparableGroupCount` in `src/services/cardComparisonService.ts` to count multi-retailer groups (`retailerCount >= 2`) alongside `totalGroupCount`. | Fixed & verified (`stats:tcg`, `compare:tcg`, `test:api:cards`) |
| **4. Migration `013`, concurrency, checkpoint fencing & quarantine** | Verified `migrations/013_serialize_market_rollup_refresh.sql` + `isActive = !isExcluded && priceCents > 0` + PostgreSQL 18 `RETURNING old/new` history deduplication + sub-feed `scan_generation` fencing + sub-feed `pageSize` invalidation + concurrent overlapping root/collection two-writer tests in disposable schemas (`test:tcg:db`, `test:tcg:comparison`, `test:persistence`, `test:scheduler`, `test:api:cards`). | Verified in disposable schemas (`013` pending production apply approval) |
| **5. Genuine shipping comparison coverage** | Live HTTP attestation of all `34` rows in `retailer_shipping_policies`: **`34 / 34` returned HTTP `200`** (`8` `CONDITIONAL_FREE`, `2` `ESTIMATED`, `3` `UNSUPPORTED` pickup-only, `21` `UNKNOWN` checkout-calculated). Recomputed single-item two-retailer coverage with `evaluateOfferShipping()` across `43,672` eligible `2+`-retailer US/USD groups (`29,877` products): **`0` exact delivered groups**, **`7` genuine `2+`-retailer exact-or-estimated groups (`7` products)**, and **`12,345` groups (`10,083` products)** with at least one policy-estimated retailer (`>=1`). Added policy `policyStale` (`30d` window) and `CONUS`/`AK`/`HI` subregion checks in `src/services/shippingPolicyService.ts`. | Live attested & coverage accurately quantified |
| **6. Automated refresh scheduler with fairness & monitoring** | Added overdue-tier anti-starvation priority (`>= 1x` interval overdue first, hourly buckets, `last_refreshed_at ASC` before volume) in `loadRetailerRefreshCandidates`, plus `collectSchedulerMonitoringSnapshot` and `runAutomatedRefreshScheduler` (`--daemon`, `--cycles`, `--interval-seconds`, `--max-runtime-seconds`) in `src/services/priceRefreshScheduler.ts` and `src/scripts/runPriceRefresh.ts`. Live monitoring snapshot: `98` active US retailers, `0` overdue US retailers, `2,635,653` active US/USD listings, `2,634,537` fresh (`99.96%`), `0` expired leases. | Implemented & verified (`test:scheduler` + live 2-cycle `--dry-run`) |

### Remaining Approval-Gated Production Operations

1. **Apply `migrations/013_serialize_market_rollup_refresh.sql` to live `pricelens_db`** and recompute the `8` drifted `tcg_item_market_rollups.us_latest_in_stock_checked_at` rows.
2. **Quarantine the `24,114` active zero-price listings** (`UPDATE listings SET is_active = FALSE`) under the updated `isActive` persistence guard.
3. **Remediate historical `3,436` `SEALED`-misclassified singles and `230` `The List` / `Theros` canonical collisions** in `pricelens_db` after backup/approval.
4. **Long-horizon live scheduler soak & egress SSRF hardening (P2):** Run multi-day continuous `--daemon` cycles under production cron/worker supervisor and add DNS-resolved IP pinning before onboarding untrusted retailer endpoints.

---

## 11. Executed Production Remediation & Verification Update (`2026-12-18`)

All scoped repairs authorized on live `pricelens_db` have been executed transactionally, reconciled against a fresh pre-remediation backup, and re-verified after final code edits.

### 11.1 Backup, Migration `013`, and Rollup Reconciliation

- **Fresh backup verified:** Created `backend/backups/pricelens_pre_remediation_20261218.dump` (`182M`, SHA-256 `4c45448cd2ef967f4ba4204d0ff7727044023cfe535714a1d07856307464216c`), restored cleanly with `pg_restore -j 3 --exit-on-error` into disposable `pricelens_pre_rem_verify`, and verified identical table counts (`183` retailers, `2,849,301` listings, `2,923,047` `price_history`, `148,842` `tcg_items`, `198,234` `tcg_item_variants`, `142,921` `tcg_item_market_rollups`, `34` `retailer_shipping_policies`).
- **Migration `013` applied:** Executed `backend/migrations/013_serialize_market_rollup_refresh.sql` on `pricelens_db` and ran `refresh_tcg_item_market_rollups_for_products(...)` across drifted rollups. Verified **`0` `offer_count_drift`**, **`0` `variant_count_drift`**, and **`0` `checked_at_drift`** against `recompute_tcg_item_market_rollups_for_products`.

### 11.2 Transactional Quarantine & Identity Repairs (`remediation-ledger-20261218.jsonl`)

Recalculated live candidates and tightened `classifyCategory()` in `src/normalizers/tcgNormalizer.ts` so bracketed card collector numbers require 3+ digits (`\d{3,4}`), preventing 2-digit set codes on sealed booster packs/starter decks (`Booster Pack [DZ-BT16]`, `Starter Deck [ST-38]`, `Booster Pack [GD06]`) from being misclassified as `SINGLE`.

Executed one atomic transaction on `pricelens_db` affecting **`29,924` listing rows** and **`10` `tcg_items` rows**, saving complete BEFORE/AFTER snapshots per ID in `backend/docs/independent-audit/remediation-ledger-20261218.jsonl` (summary in `backend/docs/independent-audit/remediation-summary-20261218.json`):

| Repair Category | Live Rows Affected | Outcome & Invariant Check |
|---|---:|---|
| **Zero-price active quarantine** | `24,114` | Set `is_active = FALSE` (`0` active `NULL`/zero-price listings remain). |
| **Misclassified `SEALED` singles** | `5,525` | Safely reclassified to `SINGLE` (`card_condition` constraint-safe `UNKNOWN`/parsed) and moved to `PENDING` (`variant_id = NULL`); excluded `51` sealed booster/deck titles with 2-digit set codes (superset of the earlier `3,436` regex subset). |
| **Incorrect `The List` mappings** | `230` wrong + `55` co-located | Remediated `10` poisoned `tcg_items` (`set_code`: `THS`/`RNA`/`WWK`/`ULG`/`MM2`/`INV`/`AKH`/`C21`/`DDE` -> `PLST`), preserved `55` genuine `[The List]` listings under `PLST`, and rematched all `230` genuine original-set listings (`Anax and Cymede [Theros]`, etc.) cleanly to their true sets. |
| **Post-remediation parity vs backup** | `2,849,301` listings / `2,923,047` `price_history` | Bit-exact checksum match against `pricelens_pre_rem_verify` (`SUM(id) = 4627670531392`, `bit_xor` identical on `listings` & `price_history`), **`0` duplicate `(retailer_id, offer_key)` / active `(retailer_id, url)`**, **`0` missing/mutated `price_history` rows**, then dropped `pricelens_pre_rem_verify`. |

### 11.3 Independent SQL vs Comparison-Engine Reconciliation

Inside a `REPEATABLE READ` transaction on `pricelens_db`, replayed SQL comparison eligibility (`29,876` comparable products across `43,671` multi-retailer groups; `28,778` with price spread) against `findCardOfferCandidates()` + `buildCardOffersComparison()` on **`150` stratified products** (`100` positive across games + `50` boundary/negative controls). Result: **`0` mismatches (`mismatchCount: 0`)**.

### 11.4 Shipping Policy Content Validation & Coverage Expansion

- Audited live storefront policy/homepage text (beyond HTTP `200` status) across top active US retailers and remaining unprobed stores; added category-aware `singlesFlatRateCents` / `singlesFreeShippingThresholdCents` + non-graded PWE safety guards in `src/services/shippingPolicyService.ts` and passed `isGraded` from `src/services/cardComparisonService.ts`.
- Upserted `17` newly verified / refined policies (`45` total verified live HTTP `200` policies: `22` `CONDITIONAL_FREE`, `2` `ESTIMATED`, `18` `UNKNOWN`, `3` `UNSUPPORTED`), including Stomping Grounds (`$5` singles / `$10` general `<$500`), Red Fox Gaming (`$1.29` raw singles PWE / free `>$85`), Wulf Gaming (`>$60.01` singles conservative free / `$149+` general), Iron Lion Collectibles (`$100+` homepage free-shipping banner), PCA Designer Toys (`>$299`), Zulu's Board Games (`>$100`), Dino's (`>$65`), Layton (`>$200`), Ancestral MTG (`$9.95` handling `<$100` footnote / free `$100+`), Trademark Sports Cards (`$9.95 <$300` / free `$300+`), and VSM Sports Card Outlet (`$12.95 <=$199` / free `>$199`).
- Measured live US/USD 2+ retailer coverage (`232,126` eligible offers, `43,671` comparable groups, `29,876` comparable products):
  - `exactDeliveredProducts2Plus`: **`0`** (retailer catalogs omit checkout-only listing shipping costs)
  - `exactOrEstimatedProducts2Plus`: increased **`7` -> `11`** (`11` groups)
  - `atLeastOneEstimatedIn2PlusProducts`: increased **`10,083` -> `10,115`** (`12,378` groups)
  - Remaining coverage limit is genuine marketplace reality: top-overlap retailers (`Phat Catz Gaming` `<$200`, `Gamers Grove`, `Baxter's Realm`, `Dragon Egg Games`, `Iron Lion Collectibles` `<$100`, `Magic and Monsters`, `Card Father Games` non-flat) use weight/destination carrier calculation below thresholds and remain `UNKNOWN`.

### 11.5 Live Automated Scheduler Verification

Executed a bounded 2-cycle live run (`node dist/scripts/runPriceRefresh.js --execute --cycles 2 --interval-seconds 2 --max-retailers 3 --concurrency 2 --max-pages 3 --max-requests 6`):
- **Execution:** `aborted = false`, `cyclesExecuted = 2`, `totalDurationMs = 21,625`, `totalRequestsSent = 23`, `totalFailedRequests = 0` (`httpFailureRate = 0`), `totalOffersProcessed = 331` (`Cycle 1`: `164`, `166`, `167` at `14.88 offers/sec`; `Cycle 2` fairness rotation: `168`, `170`, `171` at `22.05 offers/sec`).
- **Freshness & quarantine persistence:** `lastSnapshot`: `98` active US retailers, `0` overdue US retailers, `2,611,572` active US/USD listings, `2,610,456` fresh 24h (**`99.96%`**), **`0` expired leases**. Post-scheduler SQL confirmed **`0` active zero-price listings**, **`0` duplicate offers**, and monotonic observation growth (`2,923,047` -> **`2,923,096`**, `+49` live price/stock updates).

### 11.6 Full Regression Suite Summary (Post-Final-Edit)

All offline and disposable-schema DB test suites passed (`exit code 0`):
`typecheck`, `build`, `test`, `test:tcg`, `test:shipping`, `test:metrics`, `metrics:validate`, `test:db`, `test:repo:retailers`, `test:persistence`, `test:scheduler`, `test:tcg:comparison`, `test:tcg:db`, `test:api:cards`.

### 11.7 Remaining Open Blockers (Non-Blocking for Staging; Pre-Production Ops)

- **P2 (`Egress SSRF & Daemon Soak`):** Perform multi-day supervised `--daemon` soak monitoring and add DNS-resolved IP pinning before accepting arbitrary untrusted retailer URLs.
- **P2 (`Delivered-Price Overlap`):** Checkout shipping carrier API/rate-table integration for top carrier-calculated retailers is required before advertising full delivered-price savings across arbitrary low-dollar singles.
- **P3 (`Catalog Identity Hygiene`):** `1,800` historical `[The List]` `tcg_items` still retain original-set SKU `set_code`s alongside `set_name = 'The List'` (non-colliding on current active listings, monitor if additional original-set printings are ingested).

## 12. Working-tree continuation

**Verdict — PARTIAL.** Staging API work can continue. This pass used disposable PostgreSQL schemas and a historical restore. The production figures in §11 are prior evidence.

- **Corrected singles and The List.** Kept the new collector/set parsing and separated same-code originals from reprints with migration 014. Verified the legacy schema sends a conflicting offer to PENDING and migration 014 permits distinct canonical items. The recovery CLI defaults to preview and requires an explicit ledger or retailer file for writes. A scoped fixture went from PENDING to MATCH on execution with its original price history intact. Preview counts metadata eligibility. The historic restore predates the corrected-single cohort, so no ledger IDs were pending there. The List diagnostic is read-only and reported 270 List-on-original and 230 original-on-List mappings on the historical restore. No destructive merge or production re-match was performed.
- **Comparison validation.** Added `npm run compare:tcg -- --verify --limit 100`. It compares deterministic US/USD product samples across games and categories inside one read-only snapshot and exits nonzero on group-count discrepancies. The tested restore gave 100 products, 18 SQL positives and zero discrepancies. This is a sampled parity check. It does not re-label the historical holdout or establish current production matching precision.
- **Security.** Pinned HTTPS requests use a fresh connection and selected address family. DNS validation is inside the request timeout. Existing offline URL, unsafe DNS answer and redirect tests passed. API adds explicit origin configuration, content type protection, a 413 body limit response, database readiness, a database statement timeout and shutdown draining. Production egress policy and proxy request limits still need deployment validation. [Node connection selection](https://nodejs.org/docs/latest-v22.x/api/net.html#socketconnectoptions-connectlistener)
- **Daemon and frontend.** The foreground worker emits a JSON heartbeat per cycle and keeps no unbounded cycle history. The scheduler regression cancels after two callbacks and verifies bounded retention. The API guide documents supervision, freshness alerts, autocomplete, market scope and estimated shipping.
- **Approval required.** Migration 014, scoped production re-matching, any The List data repair and a live daemon soak are deferred. Before a repair, preview the approved ledger and compare canonical identity, availability and observation counts against a consistent current snapshot. Keep unresolved rows pending.

## 13. Hardening pass and production re-match readiness

**Verdict — READY FOR APPROVAL.** The remaining tooling is in place and tested. No production migration, data remediation or soak has run.

**Defects fixed in the inherited working tree**
- *Process crash on hostile responses (security).* The pinned HTTPS path built `new Response()` inside a socket event callback. A status code outside 200–599, or a status text the Fetch API rejects, threw outside any promise, which would crash the refresh daemon. `incomingMessageToResponse` now validates the status and converts failures to `TcgHttpError("NETWORK")`. The socket is destroyed. Regression: `test:tcg`.
- *Irreversible re-matching.* `recover:tcg --execute` rewrote listings without a pre-image. It now requires `--backup <journal.jsonl>`. The CLI never overwrites an existing journal, writes the before and after state of every changed row, and fsyncs the journal before COMMIT. `--rollback <journal> [--execute]` restores a row only when its current state still equals the journaled after state. Later changes are reported as conflicts. `--simulate` runs the real write path and always rolls back, so the preview gives exact match and ambiguity counts instead of metadata eligibility. Regression: `test:tcg:db`.
- *Daemon fragility.* One failed cycle, such as a database restart, ended the daemon silently, and a lock wait could stall it indefinitely without a heartbeat. The daemon pool now has a statement timeout (`REFRESH_STATEMENT_TIMEOUT_MS`, default 300 s) and an idle-error listener. Failed cycles emit `refresh_cycle_error` and back off linearly up to 15 minutes. The daemon exits nonzero after `--max-consecutive-failures` (default 3) so the supervisor restarts it, and leases left by the previous process are recovered on start. Regression: `test:scheduler` covers a transient failure that is retried and a persistent failure that is rethrown at the cap.

**Reviewed and kept.** I found no defect in the DNS-pinned client, IPv4/IPv6 unsafe-range checks, redirect revalidation and cycle detection, API CORS, 413 handling, readiness, draining or bounded cycle retention. The API pool's 15-second statement timeout does not affect the TCG daemon or scripts, which create their own pools.

**Identity corrections, measured read-only on the local working database (2,849,341 listings, 014 not applied)**
- Corrected singles (5,525 `SEALED_SINGLE` rows in `remediation-ledger-20261218.jsonl`, 16 retailers): **0 re-matchable.** All 5,525 lack a source condition, 5,307 lack a finish and 2,485 lack a stored collector number. Re-fetching cannot change this: 4,451 were re-checked within 24 hours and stayed PENDING through normal ingestion. Keeping them PENDING is the correct outcome, so this cohort needs no production re-match.
- The List: 255 List listings sit on original-printing items, there are 0 reverse mismatches (230 before remediation) and 3 PLST collisions. The fix depends on migration 014. Ingestion upserts set `variant_id` from fresh resolution, so after 014 a normal bounded refresh of the affected retailers moves these listings to distinct List items. Price history is keyed by listing and is preserved.
- Migration 014 cannot fail on current data, because its unique key is strictly finer than the existing one. The rebuild covers about 142k singles (12 MB index) and briefly blocks writes to `tcg_items`. `migrations/rollback/014_prevent_tcg_set_collisions.down.sql` restores the old index. It refuses atomically while distinct List and original items exist, which the disposable-schema test verifies. After List items are created, the dump is the rollback.

**Runbook (each step needs approval)**
1. `pg_dump -Fc` to `backups/pricelens_pre_014_<ts>.dump`, then `pg_restore --list` to verify it.
2. Apply `migrations/014_prevent_tcg_set_collisions.sql` and confirm the index definition contains `tcg_canonical_set_identity`.
3. Run `npm run refresh:tcg -- --execute --retailers <affected slugs>` with the default bounds, then rerun the List diagnostic and expect fewer than 255 List-on-original listings.
4. For any future PENDING cohort, run the preview, then `--simulate`, then `--execute --backup backups/recover-<ts>.jsonl`. Keep the journal so the cohort can be rolled back.

**72-hour soak (prepared, not started).** `npm run soak:freshness -- --hours 72` is a read-only sampler that runs beside the daemon and appends JSONL to `.metrics/soak/`. `--summarize` applies the alert rules: at least 72 hours covered, at least 95% fresh coverage in every sample, no two consecutive samples with expired leases, and a heartbeat no older than 3,600 s. The rules are unit-tested in `test:soak`. A smoke sample read 95.47% fresh. No daemon was running, so the heartbeat age was 5,566 s and the sample correctly failed.

**Tests run on this pass (all exit 0):** typecheck, build, `test`, `test:tcg`, `test:tcg:db`, `test:tcg:comparison`, `test:scheduler`, `test:soak`, `test:api:cards`, `test:api:products`, `test:shipping`, `test:metrics`, `metrics:validate`.

**Remaining blockers:** approval for the backup, migration 014 and scoped refresh; a live supervised daemon plus the 72-hour soak; and validation of the production egress policy and proxy limits at deployment.

## 14. Operational stabilization (2026-12-18, approved scope)

**Verdict — REMEDIATED; SOAK RUNNING, NOT YET PASSED.** The backup, migration 014, both reversible remediations, bounded refresh canaries, daemon validation and supervised start are complete and evidenced. Production readiness still depends on a passing 72-hour soak.

**Database before → after** (read-only `state.sql`; *after* includes about 20 minutes of live refreshes)

| Metric | Before | After |
|---|---|---|
| Migration 013 / 014 | applied / **not applied** | applied / **applied** |
| Listings (total / active) | 2,849,341 / 2,689,950 | 2,849,751 / 2,690,219 |
| Active TCG MATCH / PENDING | 1,930,750 / 759,200 | 1,930,697 / 759,522 |
| Active zero-price (all / matched) | 0 / 0 | 0 / 0 |
| Rollup discrepancies (full recompute) | 0 | 0 |
| Expired leases / RUNNING jobs | 0 / 0 | 0 / 0 |
| The List listings on original items | 255 | **0** |
| price_history rows | 2,923,096 | 2,925,204 (+2,108 new observations) |

The "after" counts were captured before the 75-row guard repair, which restores matched listings to MATCH. Listing growth of 410 rows comes from listings newly discovered by refreshes: 250 active PENDING, 138 inactive PENDING and 22 MATCH. MATCH −53 = −75 guard demotions + 22 new. PENDING +322 = 250 new + 75 demoted − 3 deactivated. These counts are from a per-listing diff against the restored backup.

**History preservation.** `sum(hashtextextended(row(price_history.*)))` over the 2,923,096 pre-existing rows (`id ≤ 2,923,106`) is identical before and after, at −70472343867286919512, with zero rows removed. Every price_history row that existed before this work is unchanged, and all growth is new observations.

**Backup and recovery.** `backups/pricelens_pre_014_20261218T211706Z.dump` (pg_dump -Fc, 190,927,905 bytes; SHA-256 `6047ea75f14d4155190be2168b55c5a76ef23e4c136f14f80ee476caa328d97a`, verified with `shasum -c`). The backup is mode 600, the directory is 700, and the older dumps were tightened from 644 to 600. 748 GiB was free. The dump restored with `--exit-on-error` into the disposable `pricelens_restore_verify` database in 2 m 0 s. Restored and live fingerprints were identical for listing IDs, per-listing match state, price_history, tcg_items, 345 constraints, 71 indexes, 4 triggers and 37 functions. Recovery: `createdb <new> && pg_restore -d <new> --no-owner --exit-on-error -j 4 <dump>`, verify with `.metrics/ops/verify.sql`, then repoint `DATABASE_URL`. The restore database is retained for comparison.

**Remediation (each step: exact IDs → preview → simulation → fsynced journal → execute → verify)**
1. *Migration 014.* Rehearsed on the restored copy in 0.34 s, then applied live. The canonical index uses `tcg_canonical_set_identity`. The CI chain of 19 files (001–014 plus schema tests) applies cleanly to a fresh database, and down→up round-trips.
2. *The List.* 255 IDs across 5 US retailers (`backups/the-list-rematch-ledger-20261218.jsonl`). The rehearsal (execute, verify, rollback) reproduced the live listing-state fingerprint exactly. Live: 255 changed variant, 0 ambiguous, 49 new PLST canonical items, 0 items merging different original printings, and 0 duplicate listings per item, retailer, condition and finish. Only `variant_id` and `set_code` (original code → `PLST`, from the normalizer) changed, and both are journaled in `backups/the-list-rematch-journal-*.jsonl`. A live refresh then re-ingested 10 of them and they stayed on List items. Through the API, every offer title on these items says "The List".
3. *Guard regression (introduced in d2caf21 and fixed in f1596f3).* Live refreshes demoted 75 correctly matched listings to PENDING. Cause: set-name aliases under the same code, and coded/uncoded duplicate canonical rows. After the fix, a journaled recovery (`backups/guard-demotion-journal-*.jsonl`) returned all 75 to exactly the products they had in the backup (75/75). One listing with no set, finish or condition stays PENDING.
4. *Unchanged by design.* The 5,525 corrected singles stay PENDING because the retailers publish no condition for them. Active zero-price listings were already at 0. 0 listings have a listing/item category mismatch. Artwork labels differ on 129 rows where both sides are set, 6,334 where only the listing is set and 3,181 where only the item is set. These are synonyms such as "Enchanted" and "Alternate Art" for the same Lorcana printing, or One Piece alternate arts that share a collector number. Comparison groups by listing artwork, so the effect is only lower recall. No reliable evidence supports rewriting them.
5. *Open identity hygiene.* There are 6 The List alias collisions (`LIST`/`PLIST` items versus `PLST`). Three of them come from the 49 new items. These are split rather than wrong, and merging canonical items needs a separate approved design.

**Refresh and daemon validation (live, bounded)**
- Canary on the 5 List retailers (15 requests per retailer, `--force`): 57 HTTP requests, 0 failures, 0 rate limits, 22,248 offers, 1,547 history writes and 20,700 unchanged snapshots skipped. 3 retailers stopped at the request budget, as designed.
- Two simultaneous workers: 3 retailer jobs, at most 1 per retailer. SIGTERM drained both in 2 s with exit 0 and 0 RUNNING jobs.
- `kill -9` mid-cycle: 2 RUNNING leases expired after about 120 s, and the restart recovered both (`recoveredExpiredJobs: 2`).
- launchd: a `kill -9` was restarted automatically (`runs` 1→2), and `kickstart -k` drained and restarted the daemon with exit 0.
- Temporary database failure, statement timeouts, fairness, budgets and checkpoint continuation are covered by `test:scheduler` and `test:tcg:db`, which pass.

**Freshness and throughput.** Live US/USD freshness was 95.47% earlier on 2026-12-18 and 86.43% at the start of supervision, because the last bulk refresh is ageing out of the 24-hour window. In-stock freshness was 83.55% and 32 retailers were below 95%. The largest stale retailers are dragon-egg (228,504 listings, 101 pages), anubis, go-sports and burbank. A full pass is at least 2,229 catalog pages. The defaults are 5 retailers × 5 pages per cycle, about 350 s per cycle, giving about 6,250 pages a day, roughly 2.8× headroom if partially refreshed retailers keep priority. One paused retailer (constellation-collective, 121,474 listings, paused until 12-19 11:29 after an access denial) is fully fresh now and may dip briefly when its pause ends. Sustained ≥95% is not yet demonstrated.

**Soak.** `com.pricelens.refresh-daemon` and `com.pricelens.freshness-soak` run under launchd. Output: `.metrics/soak/freshness-20261218T213236Z.jsonl`. The run started at 86.43%, so under the unchanged rule (every sample ≥95%) **this run will fail**. It records the recovery curve. A passing result requires a new 72-hour run started once freshness holds at 95% or above.

**Regression (all exit 0):** typecheck, build, `test`, `test:tcg`, `test:tcg:db`, `test:scheduler`, `test:tcg:comparison`, `test:shipping`, `test:api:cards`, `test:api:products`, `test:soak`, `test:metrics`, `metrics:validate`, the CI migration chain and 014 down/up. SQL/engine parity: 100 sampled, 18–19 positives, 0 mismatches, both before and after the fix. Production dependencies: `npm audit` found 0 vulnerabilities.

**API under load** (live database, daemon running): sequential p95 latency was 5.5 ms for detail, 7.6 ms for offers, 7.2 ms for history, 22.6 ms for name search, 220 ms for the filtered price-sorted search and 260 ms for deep page 100. A mixed workload at concurrency 8 (400 requests) returned 400/400 200s at 90.6 requests per second, p50 17.5 ms and p95 425 ms.

**Remaining risks:** a passing 72-hour soak; The List alias-code splits (6); retailers that were never refreshed or that time out (webway, centerfield); artwork label synonyms; laptop-hosted supervision (lid close or power loss suspends the soak); and deployment egress and proxy validation.

## 15. Reliability and release preparation (2026-12-18, commits db566b0, 6b85d52, 3ee8b98)

**Freshness root cause (measured, not inferred).** The 2.8× headroom estimate assumed 250 products per request and useful pages. Measured from the start of supervision (21:33Z) to 22:04Z, the daemon refreshed 48,514 unique US/USD listings, about 94k per hour. Keeping 2.64M listings inside 24 hours needs about 110k per hour, so freshness was bound to fall. Three defects combined:
1. *Per-run page sizes persisted as retailer limits.* The rollout's `--page-size 20` and sitemap URL budgets (5) were written to `retailers.preferred_page_size`: 36 US retailers at 20 and 5 at 5. The scheduler honoured them, giving 12.5× fewer products per request. Only the adapter's step-down after a server rejection (100) is now persisted or honoured.
2. *Sub-feed order.* Never-synced collection feeds ran smallest-first and included merchandise (toys, plush, puzzles, scents, Springbok, LEGO). With a 15-request budget, gamers-grove refreshed 14 listings from 15 jobs, and dragon-egg's 38,814-product root feed sat on page 11 at size 20. Feeds now run largest-first, and merchandise feeds are skipped when an eligible collection exists.
3. *Fixed cadence against a backlog.* Each cycle selected 5 of 70 due retailers, then slept 300 s. The daemon now waits 60 s while due retailers remain unselected (`dueRetailers`/`selectedRetailers` are logged). Per-host load is unchanged: at most 15 requests per visit, and 5 minutes before a partially refreshed retailer is due again.

After the single justified restart (22:04:40Z): 241,408 unique listings were refreshed in 19.5 minutes (about 740k per hour, 7.9× higher), with 0 failed requests and 0 rate limits. Freshness rose from 85.19% to 88.09%. gamers-grove went from 14 to 13,625 listings per 15 jobs and dragon-egg from 1,021 to 18,293. Larger pages are also discovering legitimate active listings that were never seen before, so the US/USD denominator grew from 2.64M to 2.78M. Nothing was removed or re-timestamped. `http304` stayed 0 in every cycle: these Shopify endpoints do not answer conditional requests, so ETags give no saving. **95% is not yet reached.**

**Webway and Centerfield.** Both timed out once at 21:25Z (10 s limit), before the daemon started. Timed probes now show DNS at 5 ms, TLS at 72–80 ms, first byte in 0.6–1.4 s and full 250-product pages (0.6–1.5 MB) in under 1.6 s. Their due retry jobs were starved by the 5-retailer cut-off, and both succeeded on the first reclaim after the pacing fix (webway 98.5%, centerfield 85.4% fresh). The existing bounded retry (attempt cap and backoff) was sufficient, so no new recovery mechanism was added. No block was bypassed and no proxy was used.

**LIST/PLIST consolidation (rehearsed only; production needs approval).** The scope is larger than the 6 pairs: 311 items carry code `LIST`/`PLIST` with set name "The List", holding 3,977 active MATCH and 70 PENDING listings. The normalizer has mapped these to `PLST` only since d2caf21 (21:12Z today), and unchanged pages are not re-normalized, so existing rows keep the old code. The current normalizer returns `PLST` for a freshly fetched alias product, so the code path that created the aliases is closed. "The List Reprints" (405 PENDING) is a different label and is deliberately not mapped. Rehearsal on `pricelens_plist_rehearsal`, a full copy restored from `backups/pricelens_pre_plist_rehearsal_20261218T221143Z.dump`:
- simulate: 3,977 re-matched, 0 ambiguous, 70 kept PENDING (unknown condition);
- execute: 3,977 journaled, 0 concurrent changes, and 0 alias items left with active listings (all 6 pairs merged onto PLST);
- 296 new PLST items, with alias items retained rather than deleted;
- price-history fingerprint identical, and 0 dangling variants;
- rollback: 3,977/3,977 restored to their exact prior variant and status.

Alias items left without offers are invisible to search, whose default market `US` requires an active offer. Production command, after approval: `recoverPendingOffers --execute --backup <journal> --ledger backups/plist-alias-ledger-20261218.jsonl --ledger-action PLIST_ALIAS --only-recoverable --include-matched`. The ledger IDs come from the copy, so regenerate them from live data first.

**Security controls.**
- *Application controls, verified by tests:*
  - DNS-pinned HTTPS with private and reserved IP rejection, redirect revalidation and cycle detection, non-standard port rejection and response size limits (`test:tcg`);
  - 15 s API statement timeout and a 100 kb JSON limit with 413 responses;
  - exact-origin CORS, `nosniff` and no `x-powered-by`;
  - zod input validation with bounded `limit` and offset (out-of-range requests return 400, verified live);
  - `/health` (no database) and `/ready` (503 without the database);
  - SIGTERM drain.
- *Confirmed gap, now fixed:* there was no API rate limiting. A per-client fixed-window limiter now covers `/api/*`, and its tests pass.
- *Secrets:* no credentials are tracked. `.env`, backups, logs, `.metrics/` and `CODEX_REPORT.md` are ignored, and `backend/data/` (runtime rollout state) is now ignored too.
- *Infrastructure controls (not provided by the application):*
  - TLS termination;
  - edge rate limiting and `trust proxy` configuration;
  - outbound egress policy;
  - database credentials and network isolation;
  - host sleep and power.

**Supervision.** launchd runs one refresh daemon and two samplers, all with PPID 1, so they are independent of the terminal and of this session. A second bootstrap of the same label is refused. Idle-sleep prevention comes from the samplers' `caffeinate -i`; closing the lid or losing power suspends everything until wake.

**Soak.** The initial run (`.metrics/soak/freshness-20261218T213236Z.jsonl`) is preserved and still sampling, and it cannot pass because it started at 86.43%. A clean run (`com.pricelens.freshness-soak-clean`, output `.metrics/soak/clean-20261218T221758Z.jsonl`) is armed. It starts its 72-hour window only after three consecutive samples at 95% or above, under the unchanged pass rules. It had not armed when this was written.

**Regression.** All exit 0: typecheck, build, test, test:db, six repository suites, test:persistence, demo:db, test:api:products, test:api:cards, test:scheduler, test:tcg:comparison, test:tcg:db, test:tcg, test:shipping, test:soak and test:metrics. CI already applied 001–014 in order and now also runs test:tcg, test:shipping, test:soak and test:metrics.

**API under the new ingestion load (regression, recorded honestly).** At concurrency 8 with 400 requests, all returned 200 in both runs:

| Run | Requests per second | p95 latency |
|---|---|---|
| Previous | 90.6 | 425 ms |
| Today, run 1 | 35.8 | 1,330 ms |
| Today, run 2 | 47.9 | 834 ms |

One further attempt aborted when a benchmark `EXPLAIN ANALYZE` hit the 15 s statement timeout. Sequential latencies are unchanged except the filtered `inStockOnly + USD + price_asc` search, which went from 200 to 310 ms warm. Twenty sequential calls of that search took about 330 ms warm and 1.4 s cold. Its plan touches about 970k buffers with `shared_buffers` at 160 MB on a 5.3 GB database, and the higher write rate evicts its working set. The options are raising `shared_buffers`, which is infrastructure and needs a Postgres restart, or serving that sort from `tcg_item_market_rollups`. Both are deferred.

**Remaining:**
- sustained ≥95% and a passing clean soak;
- approval to run the PLIST consolidation in production;
- latency of the price-sorted search under ingestion load;
- artwork-label synonyms;
- laptop-hosted supervision.

## 16. Identity repair, API optimization and release preparation (2026-12-18, commits 50e3658, 5d836f7, a5a150b)

**LIST/PLIST → PLST (authorized; executed live).**
- *Backup:* `backups/pricelens_pre_plist_remediation_20261218T223333Z.dump` (208,057,850 bytes; SHA-256 `6831bdf2023efcaf2627629dc3947c9fc1934534cf95e96e575305eb211fedf2`, verified). It restored into `pricelens_restore_plist` in 138 s with identical constraints (345), indexes (71), triggers (4), functions (38) and price-history fingerprint (3,194,179 rows).
- *Cohort:* recomputed from live data. 4,022 ledger rows (`backups/plist-alias-ledger-live-20261218.jsonl`); 10 listings had already been re-normalized by the daemon after the dump.
- *Rehearsal on the restored copy:* 3,952 executed; every move preserved game, normalized name, collector number, finish and language, and landed on a PLST "The List" item. Rollback restored 3,952/3,952 exactly, and the history hash was unchanged.
- *Live run:* the daemon was drained (SIGTERM, exit 0, 0 RUNNING jobs). Simulate, then execute with a journal (`backups/plist-alias-live-journal-*.jsonl`, SHA-256 `cd6da946…ac1c20`). The listing row guard (`FOR UPDATE` plus a row-version check) reported 0 concurrent changes.
- *Live results:*

| Check | Result |
|---|---|
| Listings journaled | 3,952 (3,912 changed variant; 40 were already on PLST and needed only a field update) |
| Ambiguous | 0 |
| Kept PENDING (unknown condition) | 70 |
| "The List Reprints" | 405 untouched |
| Identity-exact moves | 3,952 / 3,952 |
| Alias items with active matches | 0 |
| PLST identity duplicates | 0 |
| Dangling variants | 0 |
| Alias rollups with offers | 0 |
| Pre-existing history (3,194,179 rows) | hash identical |

  All 311 alias items are retained, so no canonical record was deleted. The daemon was restarted afterwards.

**API performance under live ingestion.**
- *Root causes (measured):*
  1. `listings` held 369,812 dead tuples. The last autovacuum was 5 h old, because the default threshold is about 650k and the daemon now produces about 430k per hour with 0 HOT updates. The price search's index-only scan made 63,279 heap fetches. A manual `VACUUM (ANALYZE) listings` (10 s, non-blocking) took it from 717 to 396 ms.
  2. The in-stock `price_asc` search aggregated all 234k fresh listings to rank about 94k items for 20 results.
  3. Deep pages sorted every item's full row and spilled to disk.
- *Locking:* wait-event sampling during the benchmark showed CPU and I/O only, with no lock waits.
- *Fixes:*
  - an exact, provable cheapest-first `price_asc` path with an automatic fallback to the full aggregate;
  - narrow-key ranking for default and name sorts;
  - migration 015 (listings autovacuum thresholds), **prepared and tested, not applied**: up/down/up on the full copy, and in the CI chain 001–015.
- *Parity:* 165 live fast-vs-full comparisons in one REPEATABLE READ snapshot (forced fallbacks included), 152 old-vs-new code comparisons on the static copy across all sorts, markets and text search, and a 60-case fixture test. All identical.
- *Results at concurrency 8 with 400 requests, all 200 OK:*

| Run | p95 | Requests per second |
|---|---|---|
| Before | 834–1,330 ms | 35.8–47.9 |
| After vacuum and price path | 465 ms / 294 ms | 86.3 / 123.0 |
| After deep-page fix | 374 ms / 330 ms | 100.1 / 114.1 |

  Sequential p95: price search 122–139 ms (was 360), deep page 100 about 164–168 ms (was 304–320), name search 26–30 ms, detail, offers and history under 10 ms. Ingestion was unaffected (the changes are read-only).

**Correction to §15.** "`http304` stayed 0 … these Shopify endpoints do not answer conditional requests" was wrong. Probes show these stores return weak ETags and answer `If-None-Match` with 304. The daemon sends stored validators (3,958 stored page ETags) and has received 9 304s in 1,290 requests. The low rate is explained by validators recorded at page size 20 becoming invalid after the page-size fix, and by 250-product pages rarely being entirely unchanged. Write avoidance comes mainly from unchanged-snapshot skipping (298,082 offers).

**Freshness.**
- *Throughput:* 672,944 unique listings were refreshed in the 46 minutes after the fix (about 867k per hour; 461,495 in the last 30 minutes).
- *Fairness:* 40 retailers were served. The due backlog fell from 70 to 46.
- *Failures:* 4 of 911 jobs failed, 30 of 963 requests failed, with 0 rate limits and 0 access denials.
- *Coverage:* the denominator rose to 3.05M through 0-duplicate new offers (anubis +156k, baxters +63k, gamers-grove +57k).
- *History:* the 222,941 rows written in that window comprise 213,440 first observations and 9,501 real changes, with 0 identical to the previous observation.
- *Freshness readings:* 86.23% → 88.99% → 91.00% in pre-arm samples, and 91.76% at 22:53Z. The clean soak has not armed.

**Storage.**
- The live database is 5.5 GB (listings 4.5 GB, of which 2.1 GB is indexes; price_history 687 MB at about 210 bytes per row).
- Disposable databases total 11.6 GB: `pricelens_plist_rehearsal` 3.8 GB (superseded), `pricelens_restore_verify` 3.7 GB (pre-014, superseded) and `pricelens_restore_plist` 4.1 GB (current rollback copy).
- `backups/` holds 1.0 GB in 8 dumps, and 734 GiB of disk is free.
- *Recommendation (nothing deleted):*
  - keep `pricelens_pre_plist_remediation_*`, `pricelens_pre_014_*`, `pricelens_restore_plist` and the live journals until the clean soak passes;
  - after approval, drop the two superseded disposable databases and archive or remove the pre-2026-12-18 dumps and `pricelens_pre_plist_rehearsal_*`;
  - no history retention change is needed: all new rows are first observations or real changes.

**Daemon resources.** About 54–152 MB RSS and near-zero CPU between cycles. Samplers use about 10 MB. Host memory is tight (low free pages, cumulative swap-outs).

**Git.** No tracked credentials beyond the CI throwaway container password and the `.env.example` placeholder. Backups, logs, `.metrics` and `data/` are untracked. `docs/independent-audit/remediation-ledger-20261218.jsonl` (20 MB of listing records) is tracked from an earlier commit; dropping it from history requires a rewrite and needs approval.

## 17. Migration 015, soak arming and release readiness (2026-12-19)

**Backup.** A fresh dump was taken before applying migration 015: `backups/pricelens_pre_015_20261219T001242Z.dump`. It is 304,694,038 bytes and took 33 s. Its SHA-256 sidecar verified OK, and the archive's table of contents lists 171 entries. The dump is larger than the 22:33Z backup (208 MB) because ingestion discovered more offers. It is git-ignored.

**Migration 015 applied** (authorized).
- Applied with `PGOPTIONS='-c lock_timeout=5s'`. `ALTER TABLE … SET (reloptions)` takes only a SHARE UPDATE EXCLUSIVE lock, so the daemon's reads and writes were never blocked. The daemon kept running.
- The statement is idempotent; it was applied twice.
- Live `reloptions`: `autovacuum_vacuum_scale_factor=0.02, autovacuum_vacuum_threshold=10000, autovacuum_vacuum_insert_scale_factor=0.05, autovacuum_analyze_scale_factor=0.02`.
- Rollback: `migrations/rollback/015_listings_autovacuum.down.sql` (RESET). The full up/down/up cycle is exercised by `test:tcg:db` and in CI.
- No migration-tracking table exists, so 015 is recorded here.

**Autovacuum effect.**
- The first automatic vacuum ran 50 s after the change and cut `listings` dead tuples from 111,630 to 4,477. Dead tuples then grew back to about 36k over 4 min, against a trigger of about 100k. Under the default settings the trigger was about 900k.
- Autoanalyze also runs more often now, about every 10 min under current ingestion.
- Table sizes: `listings` 5,680 MB total (2,889 MB heap), database 7,050 MB.

**API under concurrent ingestion after 015.**

| Measure | Result |
|---|---|
| Mixed workload, concurrency 8, 400 requests, 5 runs | p95 455, 624, 459, 335, 397 ms (median 455); 69–109 req/s; 2,000/2,000 HTTP 200 |
| Sequential in-stock price_asc | 147–179 ms |
| Deep page 100 | 102–105 ms |
| Deep page 1000 | 176–195 ms |
| Name search | about 30 ms |
| Detail, offers, history | under 10 ms |

- Conditions are not comparable with §16. Active US/USD listings grew from 3.05M to 4.11M (+35%), and the host load average was 9–12 on 8 cores during the runs (daemon plus 8 benchmark workers).
- **The p95 ≤ 425 ms target is not consistently met:** 2 of 5 runs met it.
- Live `EXPLAIN ANALYZE` of the price search at 180 ms: about 100 ms materializes and counts the 124k-item filtered set for `pagination.total`. The cheapest-first ranking itself is about 70 ms.
- Remaining lever: cheaper total counting, for example a rollup-backed count. That is a structural change and is not made here.

**Benchmark tooling.** The benchmark's EXPLAIN of a hand-written approximation of the old full aggregate, and its reporting-only full-table statistics query, now exceed the 15 s statement timeout at 4.1M listings. Neither is what the API executes. Both now record the error instead of aborting the run. HTTP measurements are unaffected.

**Freshness and soak.**
- Pre-arm samples: 22:18Z 86.23%, 22:33Z 88.99%, 22:48Z 91.00%, 23:03Z 92.86%, 23:18Z 94.66%, 23:33Z 95.98%, 23:48Z 97.21%.
- The clean soak armed automatically. First armed sample at 00:03:48Z: 98.21% (4,035,459 of 4,108,947 active US/USD listings), 0 overdue retailers, 0 expired leases, heartbeat 41 s.
- The 72-hour window ends about 2026-12-22T00:04Z. The original failed soak is preserved and still running.
- Daemon over those cycles: 8 cycles and 0 cycle errors; 8 of 332 requests failed (7 `BODY_TOO_LARGE`, 12 `BUDGET_EXCEEDED` job codes); 0 rate-limited; 294,058 offers processed.

**Listing growth.** Of 1,398,914 listings created since 22:33Z, all `(retailer_id, offer_key)` pairs are distinct, and there are 0 active `(retailer, url, variant)` duplicates. The growth comes mainly from anubis (+310k), baxters (+264k), magic-and-monsters (+223k) and dapper-games (+219k). Pre-existing, from 16–17 Dec: three non-Shopify retailers store placeholder `external_offer_id = '1'` on distinct-URL PENDING listings. These are not duplicates but should not be relied on as an identifier.

**Identity repair re-verified.**
- All 3,952 journaled listings still exist, are active, MATCHed, and on their journaled PLST variants.
- Alias items with active matches: 0. Dangling variants: 0.
- Price history: rows with id ≤ 3,194,189 still give 3,194,179 rows with fingerprint 3981203022815770204439, identical to before the remediation. Total history is 4,710,618 rows.

**Committed ledger.** `docs/independent-audit/remediation-ledger-20261218.jsonl` (commit e5ae3cc, not on any remote): 29,924 rows, 20,145,373 bytes. The packed repository is 1.29 MiB.
- Fields: listing, retailer, variant and product IDs; activity and match status; category; condition; card, set and collector identifiers; price.
- Actions: ZERO_PRICE_QUARANTINE 24,114; SEALED_SINGLE 5,525; THE_LIST_WRONG 230; THE_LIST_POLLUTED_ITEM 55.
- No URLs, hosts, emails, people, tokens or credentials. Every pattern hit ("Secret", "Token", "Bearer") is a card name.
- **Recommendation:** a history rewrite is not necessary for security. It would be cosmetic only, and the commit has never been pushed.

**Cleanup plan (nothing deleted).**

| Object | Size | Status | Proposed action |
|---|---|---|---|
| DB `pricelens_plist_rehearsal` | 3,813 MB | superseded by `pricelens_restore_plist` | drop after approval |
| DB `pricelens_restore_verify` | 3,701 MB | superseded | drop after approval |
| DB `postgresql://nishanthapa@localhost:5432/postgres?host=%2Ftmp/pr` | 7.7 MB | accidental empty database from an earlier mistyped `createdb` (no connections) | drop after approval |
| DB `pricelens_restore_plist` | 4,057 MB | restore of the remediation backup, used for rollback rehearsal | keep until the soak passes, then drop |
| `pricelens_pre_015_20261219T001242Z.dump` (+ .sha256) | 305 MB | current backup | keep |
| `pricelens_pre_plist_remediation_20261218T223333Z.dump` (+ .sha256) | 208 MB | identity-repair restore point | keep until the soak passes |
| `plist-alias-live-journal-*`, `the-list-rematch-*`, `plist-alias-ledger-live-*` | under 3 MB each | rollback journals | keep permanently (small) |
| `pricelens_pre_014_*`, `pricelens_pre_plist_rehearsal_*` | 191 + 196 MB | superseded | archive off-machine or drop after the soak |
| `pricelens_pre_remediation_20261218`, `pricelens_pre_audit_cleanup_20261218`, `pricelens_before_freshness_20261217`, `pricelens_pre_us_expansion_*`, `pricelens_db_pre_002` | 191 + 163 + 60 + 40 + 0.03 MB | historical | archive off-machine, then drop after approval |
| `plist-alias-rehearsal*-journal-*` | 3 + 3 MB | rehearsal only | drop after approval |

Disk: 732 GiB free, so none of this is urgent.

**Git.**
- 0 behind and 24 ahead of `origin/main`; no remote `feature/us-retailer-expansion` branch.
- Tracked files contain no dumps, logs, `.metrics`, `data/` or `.env`.
- CI applies migrations 001–015 and runs every suite.

## 18. Ledger removed from branch history (2026-12-19)

The repository is public. With the owner's approval, `docs/independent-audit/remediation-ledger-20261218.jsonl` (29,924 listing-level rows, 20,145,373 bytes) was removed from the unpushed `feature/us-retailer-expansion` history.

- **Method:** `git filter-branch --index-filter 'git rm --cached …'` limited to `origin/main..feature/us-retailer-expansion`. The ledger had never been on any remote.
- **Verification:**
  - all 27 rewritten commits keep their author, committer, dates and messages;
  - each new commit differs from its original only by the absence of the ledger;
  - the final tree differs from the old HEAD only by that file;
  - the ledger appears in 0 reachable objects in the range;
  - `git fsck` is clean;
  - the branch is still 0 behind `origin/main`.
- **Recovery:** git-ignored `backups/recovery-ledger-removal-20261219T004630Z/` contains the ledger, a verified bundle of the original 27 commits, the old HEAD and commit list, and `SHA256SUMS`. The working copy of the ledger is restored locally and now ignored by `/docs/independent-audit/*-ledger-*.jsonl`.
- **References:** §11.2 and §16–17 refer to this file. It is local evidence only and is not in the repository. Its row counts are recorded in `remediation-summary-20261218.json`.
