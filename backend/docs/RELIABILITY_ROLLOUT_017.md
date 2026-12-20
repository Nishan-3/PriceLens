# Freshness regression fixes: capped collections, HTTP 429 policy and fair sub-feed scheduling

**Status: deployed locally on December 20, 2026 (steps 1–6 below, approved). Freshness recovery and the 72-hour soak are still pending.** See [Deployment record](#deployment-record-december-20-utc).
Commits on `fix/backend-reliability`, on top of `e382083`:

| Commit | Content |
|---|---|
| `400b559` | Capped-collection refresh at Shopify's depth limit, fair sub-feed ordering, duplicate-collection deduplication |
| `ae879f5` | Migration 017: persisted rate-limit pauses, platform cooldowns and 429 evidence |
| `a8c00b5` | HTTP 429 handling: no blind retries, persisted backoff with jitter, platform-wide cooldown, per-cycle fairness |

## 1. Root cause (measured 2026-12-20, read-only)

Freshness fell from 91.32% (15:58:52 CST) to 53.05% (20:33:18 CST) through two compounding defects. Neither was introduced by migration 016.

1. **22 collections over Shopify's 25,000-product page-number limit were never scheduled again.**
   - They stopped at page 101 with HTTP 400 and were stored as `INTERRUPTED`.
   - The runner and the planner both treated `INTERRUPTED` + `HTTP 400` + `fits_under_25k_limit = false` as permanently excluded. That rule dates from `91d6a2a` (12-18).
   - Their only pass ran during the 12-18 22Z–12-19 03Z burst, so they aged out together exactly 24 h later.
   - Scope: 2,175,886 active listings (33.2% of the denominator), of which 1,572,922 were stale at 20:33 CST.
   - Ceiling without a fix: about 65%.
2. **HTTP 429 throttling from 00:37Z collapsed throughput.**
   - Requests per 10-minute sample fell from 4k–75k offers to 0–2k.
   - Throttled retailers were retried about every 60 s: 3 attempts per job, plus up to 2 blind in-client retries per request.
   - Only 1 of 40 `RATE_LIMITED` retailers was paused, so they occupied every scheduler slot.
   - Throttling spread to 25+ Shopify stores, including first requests in hours. That pattern suggests a shared IP-keyed limiter, but this is unproven: response headers were not recorded before this change.

## 2. What changes

### Priority 1: capped collections (`400b559`)

- **Completed capped pass.** A stop at a position beyond the accessible depth for the checkpoint's *own* page size counts as a completed pass. The last accessible page is `floor(25000 / page_size)`: 250 → 100, 125 → 200, 25 → 1,000, 5 → 5,000, 20 → 1,250, 30 → 833.
- **Never past the boundary.** Page-number paging no longer requests past that page. A platform HTTP 400 beyond it also completes the pass. Cursor positions are never treated as depth stops.
- **Existing rows need no edit.** The 22 existing `INTERRUPTED 'HTTP 400: HTTP'` rows (page 101 at 250, no cursor) are read as completed passes exactly as stored. A row with no recorded pass start is due immediately. A row with a recorded start is due one interval after that start (the 3 Flipside rows: 15:45 CST, 12-20).
- **What a completed pass records.** It stores `EXHAUSTED`, page 1 and `DEPTH_LIMIT_REACHED: pass covered pages 1-N at S per page (P products)`. The next pass restarts from page 1 at its deadline. Listings beyond the accessible range are never deactivated, re-timestamped or repriced: sub-feed passes never delist.
- **Unrelated HTTP 400s** (inside the range, or at a cursor) are retried once per interval from page 1. Previously they were either excluded forever or retried every cycle.
- **One rule in two places.** `SUBFEED_DUE_SQL` (planner) mirrors `subfeedDeadlineMs` (runner), and a parity test covers 12 states.

### Priority 3: fair scheduling (`400b559`)

- **Ordering.** Passes already under way (in progress, capped, or a retryable interruption mid-pass) finish first. Every other due sub-feed ranks by *accessible products × time waiting*:
  - a never-scanned feed waits from discovery;
  - a completed feed waits from its deadline;
  - waiting time counts up to 7 days.

  A large overdue catalog therefore outranks new small collections, and a small feed's priority keeps growing until it is served, so none starves. Example: Dragon Egg's root head of 230k listings no longer waits behind 6 new collections.
- **Exact duplicate collections.** Two complete passes of one retailer with the same page size and identical offers on every page, in the same order, are duplicates. Only the leader (lowest id) is refreshed on schedule. The follower is fetched again only after 7 days, to re-verify. The checks are deliberately conservative:
  - partial, capped-mismatched or empty-offer page sets are never compared;
  - pages that are not contiguous, or have more than one last page, are skipped.

  41 candidate groups (112 redundant pages per pass) were seen in production.

### Priority 2: HTTP 429 (`ae879f5`, `a8c00b5`)

| Mechanism | Rule |
|---|---|
| Client | A 429 without Retry-After is not retried in-client. Retry-After within the client wait limit (10 s) is still honoured. 400 is never retried. |
| Per retailer | `rate_limited_until = now + pause`. The pause is 10 min × 2^(strike−1), ±20% jitter, capped at 6 h, and never shorter than Retry-After (honoured up to 24 h). The job waits the same time. Strikes reset after a success. Forced runs respect the pause. |
| Platform | 3 distinct retailers on one platform throttled within 10 min start a cooldown. Duration: 15 min, doubling when repeated within 2 h of the previous end, capped at 2 h, ±10% jitter, never shorter than Retry-After. The cooldown is atomic under concurrent workers. Jobs already selected in the cycle are deferred without spending an attempt. |
| Fairness | At most `maxRetailers / 4` (at least 1) retailers still recovering from 429 per cycle. With the daemon's 5 slots that is 1. |
| Persistence | `retailers.rate_limited_until`, `rate_limit_strikes`, `last_rate_limited_at`, `platform_rate_limit_cooldowns`. These survive restarts. |
| Evidence | `rate_limit_events`: status, URL, Retry-After (raw and parsed), allow-listed headers (never cookies), strike, applied pause, cooldown trigger. Pruned after 30 days. |
| Logs | Each `refresh_cycle` line adds `deferredByCooldown`, `rateLimitedHeldBack` and `platformCooldowns`. |

Not changed: request budgets (`--max-pages 5`, `--max-requests 15`), concurrency, the 1 s per-host pacing, the User-Agent, the freshness definition, eligibility rules and refresh intervals. No proxy, IP rotation or bypass.

## 3. Verification (local; production untouched)

**Tests.** All 19 backend suites pass on a disposable PostgreSQL 18 cluster with migrations 001–017. Stage 1 (`400b559`) was also verified on its own in an isolated copy (`test:paging`, `test:scheduler`, `test:tcg:db`, `test:tcg`). The new coverage:

| Area | Evidence |
|---|---|
| 22 production checkpoint shapes | Offline: every shape classifies `DEPTH_LIMIT` and is due. DB: the stored row is eligible and planned with no data change. |
| Depth exhaustion at several page sizes | Boundaries for 250/125/100/25/20/5/30. DB pass at 250 requested pages 1–100 exactly once, never 101. DB pass at 125 stopped at page 200. |
| HTTP 400 vs 429 | Classification for depth 400, in-range 400, cursor 400, 429, 503, timeouts and shutdowns. In-range 400: retried after one interval from page 1, no 5-minute loop. |
| Retry-After and cooldown persistence | Retry-After 5400 s outlasts the computed pause. The cooldown survives a new client and cycle (0 requests). Concurrent triggers never extend it. Escalation to strike 2 gives 30 min and 20 min. |
| Concurrent workers and overlapping feeds | Two workers on one retailer: no collection fetched twice. Duplicate collections: the leader is refreshed and the follower skipped, without keeping the retailer due. |
| Recovery after interruption | A 503 at page 40 resumed at page 40 with the same pass start, then completed at page 200. |
| Historical prices | A listing beyond the range kept `is_active`, `last_checked_at`, price and history. In-range cards appended exactly one new observation each. |
| Fairness | Root head before 6 new collections. One recovering retailer per cycle, with 3 held back. |
| Migration 017 | Up, down (exact 016 schema), up twice. |

**Rehearsal on a restored production copy** (7.3M listings, with the current production checkpoint and scheduling state loaded read-only; HTTP mocked from the restored listings):

- **Migration 017:** 80 ms up, 43 ms down, 43 ms and 37 ms re-apply.
- **Depth rows:** 19 of 22 are due under the new planner SQL and the runner (0 under the old rule). The other 3 are the Flipside passes due at 15:45 CST.
- **Anubis `mtg-singles-all-products` from its stored HTTP 400 row:**
  - 100 requests, pages 1–100 at 250, no page 101;
  - 396,005 listings refreshed in 38.3 s, generating 720 MB of WAL;
  - 0 new listings, 0 deactivations, 0 price-history rows (unchanged prices);
  - 6,100 listings placed beyond the limit were byte-identical afterwards;
  - checkpoint `EXHAUSTED`, `DEPTH_LIMIT_REACHED`, retailer not left due.
- **Integrity snapshot** (`integrity_016.sql`) before and after: identical (counts, history sum, 0 duplicates, 0 orphans, 0 rollup drift).
- **Planner query time:** about 12 s on the cold copy for both the old (12.6/12.1/11.7 s) and the new code (11.7/12.9/13.3 s). My SQL adds nothing measurable. This pre-existing cost sits close to the API pool's 15 s statement timeout on a cold cache; see §7.

## 4. Throughput and freshness projection (estimates)

| Quantity | Value | Basis |
|---|---|---|
| Daily page demand | ~15,600: 10,337 sub-feed pages (incl. 2,200 for the 22 capped feeds) + ~5,232 root-catalog pages | Production checkpoints (read-only) |
| Healthy capacity | 1,331–1,439 req/h (32k–34.5k/day) after the 016 deploy; 722–1,062 req/h before | Daemon logs |
| Utilisation | 45–49% at post-deploy rates, 61–90% at pre-deploy rates | Ratio |
| Per-retailer long pole | Anubis and Many Realms: 400 capped pages each, plus other due feeds, at ≤ 135–150 pages/h | Peak per-retailer jobs/h observed |
| Freshness ceiling | ~96–97% | Blocked retailers (Constellation, Go Sports, 2.2%) and in-flight pass ageing |

## 5. Expected recovery (estimates, from deployment)

- **While production stays throttled:** the new code stops the retry storm. Each throttled retailer waits 10 min, then 20, 40 and up to 6 h. The platform cools down 15 min to 2 h. Throughput stays low, but slots go to healthy retailers. Whether the throttle clears faster is unproven.
- **Once 429s clear:**
  - The capped feeds need 2,200 pages, and the other stale inventory about 4,300 pages.
  - At 1,300–1,440 req/h that is about **4.5–5 hours** of global capacity. The per-retailer long pole is about 3–4 h.
  - Expect most of the recovery within **5–7 hours** of throttling ending.
  - The 04:00–10:00 CST window is helpful: almost nothing expires then, because of the 12-19 sleep gap.
- **Steady state:** the 12-19 17Z–12-20 00Z cohort (~1.9M listings) expires 11:00–18:00 CST on 12-20 and must be re-refreshed on schedule, within the measured capacity.
- **Do not start or claim the 72 h soak** until the existing sampler arms itself: three consecutive samples ≥ 95%.

## 6. Controlled rollout (each step needs approval)

**Preconditions:**
- A fresh verified backup: `pg_dump -Fc`, SHA-256 recorded, `pg_restore --list` succeeds.
- `integrity_016.sql` snapshot saved.
- `monitor_017.sql` baseline saved.
- The current build and dist directory retained for rollback.

1. **Apply 017** to `pricelens_db`: `psql -v ON_ERROR_STOP=1 -f migrations/017_rate_limit_cooldowns.sql`.
   - Additive with a 5 s lock timeout; the running old daemon ignores it.
   - Verify: 3 new `retailers` columns and 2 new tables.
2. **Build** from `a8c00b5` in the rollout directory (`git archive`, `npm ci --offline`, `npm run build`) and record the dist manifest SHA-256.
3. **Stop the worker** (launchd unload). Wait until `scrape_jobs` has no `RUNNING` rows; leases are 120 s.
4. **Canary**, with default limits only:
   ```
   node dist/scripts/runPriceRefresh.js --execute --retailer magic-and-monsters
   ```
   - The retailer has 1 capped feed (100 pages); default limits are 5 pages and 15 requests.
   - **Pass:**
     - feeds already mid-pass resume first by design, then the capped feed restarts at page 1 in this or the next bounded run, and its checkpoint advances (`IN_PROGRESS`/`CAPPED`, page ≤ 100);
     - active listing count for the retailer unchanged;
     - `price_history` only appended;
     - integrity snapshot shows no duplicates, orphans or drift;
     - leak probe 0.
   - **If it answers 429:** that also validates the new path. Expect one `rate_limit_events` row with headers, `rate_limited_until` about 10 min out, exactly one request to that host, and no retry. Repeat the canary on another capped retailer that is not paused (`tier-1-games`, `phat-catz-gaming` or `stevenson-games`).
5. **Start the worker** with the new build (launchd load), with the same flags as today.
6. **Monitor** with `monitor_017.sql` every 15–30 minutes for the first 2 h, then hourly. Expect:
   - `legacy_http400` falling to 0 as passes complete, except Flipside until 15:45 CST;
   - `capped_pass_completed` rising;
   - 429 events paced, never every 60 s;
   - no growth in `paused_now` without a matching event;
   - listing totals stable except new inventory;
   - freshness rising once the 429s subside.
7. **Soak:** leave the existing sampler running. The official 72 h window starts only on its own arming rule.

**Abort criteria:**
- any drop in active listings not explained by normal delisting;
- any duplicate offer key, orphan history or rollup drift;
- a public placeholder leak;
- requests to a host while it is paused or under platform cooldown;
- a cycle error streak.

## 7. Rollback

- **Code** (minutes, no data change): stop the worker, restore the retained previous dist, start.
  - The old code reads new checkpoints safely. `DEPTH_LIMIT_REACHED` rows are ordinary `EXHAUSTED` rows to it; it restarts them at page 1 and stops at page 101 with HTTP 400, which re-excludes them as before.
  - The old code ignores the 017 columns and tables.
- **Schema** (only after the code rollback): `psql -f migrations/rollback/017_rate_limit_cooldowns.down.sql`. It drops the evidence tables, so export `rate_limit_events` first if it must be kept.
- **No data repair is ever needed.** The fix writes only checkpoints, scheduling columns and normal listing refreshes.

**Known limitations:**
- Products beyond the first 25,000 of a collection remain reachable only through other collections. Their listings are kept, not refreshed, and age out of the 24 h window honestly.
- Duplicate detection compares stored page fingerprints. It needs one complete pass of each feed first.
- The platform cooldown is keyed by `retailers.platform`, so a throttle specific to one store's CDN can still pause other stores on the same platform for 15 min. This is deliberately conservative.
- The planner query (about 12 s cold on the copy) is a pre-existing risk against the 15 s pool timeout. It is unchanged by this work and worth a separate, measured optimisation.

## Deployment record (December 20, UTC)

Evidence: `.metrics/rollout/live-20261220-017/` in the main checkout.

- **03:17:52 backup.** `backups/pricelens_pre_017_20261220T031752Z.dump`: 503,172,452 bytes, SHA-256 `ede7248c…`, 185 TOC entries. A full restore to a disposable cluster took 194 s, with 7,330,025 listings (6,813,262 active) and zero duplicates, orphans, invalid prices, placeholders or rollup drift.
- **03:19 build.** Built from `a8c00b5` in isolation with Node 22.12.0, npm 10.9.0 and `npm ci --offline`. Its 184 files differ from the deployed build in exactly the 9 changed modules. Manifest SHA-256 `7d20a0beeca35754a5a434169adaa02092a5ac67d15390ebed7376ad110f34bf`.
- **03:23:22 migration 017.** Applied and verified (3 columns, 2 tables, 0 paused retailers).
- **03:23:30 worker stopped**, with 0 running jobs. The old build was retained as `dist-before-017`.
- **Canaries.** Both stores were throttled. Neither changed any listing or price-history row, and the integrity snapshot was identical to the baseline.
  - `magic-and-monsters`: 1 catalog request answered 429 with `Retry-After: 60`; no retry, a 625 s pause, the event recorded with headers.
  - `phat-catz-gaming`: its stored `HTTP 400` page-101 collection restarted at page 1 with a new pass start, then answered 429 and was paused for 484 s.
- **03:25:44 worker started.**
  - The first cycle triggered the Shopify cooldown: 3 stores within 10 minutes, 15 minutes long, until 03:41:17.
  - 3 queued jobs were deferred without spending an attempt.
  - No Shopify job started during the cooldown; 20 JSON-LD jobs ran instead.
- **Freshness 46.55%** at 03:30, while Shopify throttling continues. The API was not restarted, as it imports none of the changed modules.
