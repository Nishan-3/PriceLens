# PriceLens backend: summary of the reliability work (December 19–20, 2026)

This document records the backend work done in this session, in order:
1. the backend audit;
2. the first set of reliability fixes;
3. the capacity analysis;
4. the freshness-regression investigation;
5. the three fixes for that regression;
6. the controlled live rollout.

Each section separates **verified** results from **estimates**.

> **Status at 03:30 UTC, December 20:** the fixes are deployed locally and working. Freshness is **not** recovered yet: Shopify stores are still rate-limiting this machine (HTTP 429). The product is **not** production-ready until freshness recovers and the uninterrupted 72-hour soak passes.

---

## Contents

1. [Backend audit](#1-backend-audit)
2. [First reliability fixes (migration 016)](#2-first-reliability-fixes-migration-016)
3. [Capacity analysis](#3-capacity-analysis)
4. [Freshness regression investigation](#4-freshness-regression-investigation)
5. [Fixes for the regression (migration 017)](#5-fixes-for-the-regression-migration-017)
6. [Testing and rehearsal](#6-testing-and-rehearsal)
7. [Live rollout of 017](#7-live-rollout-of-017)
8. [Current state and what happens next](#8-current-state-and-what-happens-next)
9. [Commits](#9-commits)
10. [Files and evidence](#10-files-and-evidence)
11. [Rollback](#11-rollback)
12. [Open items](#12-open-items)

---

## 1. Backend audit

A read-only audit of the backend and the production database. Nothing was changed. The result is `docs/BACKEND_AUDIT_20261219.md` (kept uncommitted on purpose).

Main findings that led to the later work:

| ID | Finding |
|----|---------|
| F1 | The freshness soak counted time it had not actually observed, such as while the laptop slept. |
| F2 | Retailers with many collection sub-feeds were scheduled by one retailer-wide due time, so some feeds were parked. |
| F3 | A retailer whose catalog page exceeded the 5 MiB response limit was retried forever. |
| F4 | CardsHQ placeholder prices (for example $9,999,999) could appear publicly. |

## 2. First reliability fixes (migration 016)

Fixed on the `fix/backend-reliability` branch and tested on a disposable database:

- **Soak (F1).** A run passes only if 72 hours are observed *continuously*. Gaps, sampler errors and clock jumps break the run.
- **Sub-feed deadlines (F2).** Each sub-feed is due one interval after its own pass started (new column `scan_started_at`).
- **Adaptive page size (F3).** Page size steps down when responses are too large. Retailers that are still unsupported are backed off instead of retried forever.
- **Placeholder prices (F4).**
  - A registry of known placeholder prices.
  - A database trigger that keeps a listing at a placeholder price inactive, whichever code writes it.
  - A remediation ledger, and a read-only public-API leak probe.

Migration 016 and these fixes were deployed locally on December 19 in a separate session. Freshness then reached 91.32%.

## 3. Capacity analysis

Measured on the M1 host during live refresh:

- **Worker:** about 5% of one CPU core and 76 MB of memory. The host was 80–89% idle.
- **Throughput:** 790–1,556 page requests per hour.
- **Hosting:** a 2 vCPU / 12 GB / 50 GB server was judged viable for a low-traffic launch. The API ceiling of 12–18 mixed requests per second is an **estimate**; it was never measured in the cloud.

## 4. Freshness regression investigation

Freshness (active US/USD listings checked within 24 hours) fell from **91.32%** to **53.05%** between 15:58 and 20:33 CST on December 19. The investigation was read-only and found two causes:

1. **22 large collections were permanently excluded.**
   - Shopify will not page past the first 25,000 products of a collection with page numbers: page 101 at 250 per page returns HTTP 400.
   - The code treated that HTTP 400 as a permanent failure, so those 22 collections (2,175,886 listings, 33.2% of all listings) were never refreshed again.
   - They had all been refreshed together about 24 hours earlier, so they all went stale together.
2. **HTTP 429 rate limiting was handled badly.**
   - From 00:37 UTC on December 20, Shopify stores started answering HTTP 429.
   - The scheduler retried them about every 60 seconds with no real backoff, and the throttled stores occupied every worker slot.
   - The throttling spread to 25+ stores, including ones that had not been contacted for hours. This suggests a limit tied to this machine's IP address, but that is **not proven**.
3. **A contributing factor.** New small collections were scheduled ahead of large overdue ones.

## 5. Fixes for the regression (migration 017)

### Fix 1: capped collections

- **A finished pass, not a failure.** Reaching Shopify's depth limit now counts as a completed pass. The next pass starts again from page 1 one interval after the last pass started.
- **The boundary follows the page size.** The last page is `floor(25000 / page size)`: page 100 at 250 per page, 200 at 125, 1,000 at 25. The worker never asks for a page past it.
- **Other HTTP 400s are handled separately.** An HTTP 400 that isn't the depth limit is retried once per interval from page 1, not excluded forever.
- **Inventory is kept.** Listings beyond the 25,000-product limit are left as they are and never deactivated.
- **No data repair needed.** The 22 stored checkpoints are read correctly as they are.
- **One rule in two places.** The planner (SQL) and the runner (TypeScript) use the same rule, and a test checks that they agree.

### Fix 2: HTTP 429 handling

- **No blind retries.** A 429 without `Retry-After` is not retried straight away.
- **Per-store pause.** 10 minutes, doubling up to 6 hours, with ±20% randomness. It is never shorter than the store's `Retry-After`.
- **Platform cooldown.** If 3 stores on the same platform are throttled within 10 minutes, the whole platform pauses for 15 minutes, doubling up to 2 hours.
- **Fair slots.** At most one recovering store per cycle, so throttled stores cannot fill every worker slot.
- **Survives restarts.** Pauses and cooldowns are stored in the database.
- **Evidence for each 429:** URL, `Retry-After` and selected response headers, never cookies.
- **Not changed:** request limits, concurrency, pacing. There are no proxies or IP rotation.

### Fix 3: fair scheduling

- **Unfinished passes first.** Passes already in progress finish first.
- **Big and overdue before small and new.** Everything else is ranked by products × time waited (waiting capped at 7 days). Nothing waits forever.
- **Duplicates refreshed once.** Exact duplicate collections are refreshed once and rechecked weekly. About 41 duplicate groups exist in production.

## 6. Testing and rehearsal

- **Tests:** all **19 of 19** backend test suites pass on a disposable database with migrations up to 017. The TypeScript build is clean.
- **New test coverage:**
  - all 22 stuck checkpoint shapes;
  - the depth limit at 7 page sizes;
  - HTTP 400 vs 429;
  - `Retry-After` and cooldown persistence across restarts;
  - concurrent workers and duplicate collections;
  - resuming after an interruption;
  - price history preservation;
  - planner/runner agreement;
  - migration up, down and up again.
- **Rehearsal on a restored copy of production** (7.3 million listings):
  - 19 of the 22 stuck collections become due immediately. None were due under the old rule, and the other 3 are due at 15:45 CST.
  - One large collection was refreshed with 100 requests (pages 1–100, never 101): 396,005 listings in 38 seconds.
  - Nothing was added or deactivated, and the 6,100 listings beyond the limit were untouched.
  - The database integrity checks were identical before and after.
  - Migration 017: 80 ms to apply, 43 ms to roll back.

## 7. Live rollout of 017

Approved by you and executed on December 20 (all times UTC):

| Step | Time | Result |
|------|------|--------|
| 1. Backup | 03:17 | 503 MB dump, SHA-256 recorded. A full restore to a separate database took 194 s, and its integrity checks were clean (same listing counts, zero duplicates, orphans or drift). |
| 2. Build | 03:19 | Built from commit `a8c00b5` in an isolated folder. It differs from the old build in exactly the 9 changed files. Manifest hash `7d20a0be…`. |
| 3. Migration 017 | 03:23:22 | Applied, after the backup restore had been verified. 3 new `retailers` columns and 2 new tables verified. |
| 4. Worker stopped | 03:23:30 | Stopped cleanly with 0 jobs running. Old build saved for rollback, new build swapped in. |
| 5a. Canary: Magic and Monsters | 03:24 | Throttled (429, `Retry-After: 60`). The new path worked: one catalog request, no retry, store paused 625 s, event and headers recorded. |
| 5b. Canary: Phat Catz Gaming | 03:24 | The collection stuck at page 101 **restarted from page 1** (the main fix works live), then hit a 429 and was paused. No listing or price-history changes. |
| 5c. Integrity after canaries | 03:25 | Identical to the baseline. |
| 6. Worker started | 03:25:44 | Running the new build. |
| First cycles | 03:26–03:28 | A third Shopify store was throttled, which started a **15-minute Shopify cooldown**. 3 Shopify jobs were deferred without using up retries. **No** Shopify store was contacted during the cooldown, and 20 jobs on other sites ran in the meantime. |

The API was not restarted. It does not use any of the changed code.

## 8. Current state and what happens next

- **Freshness at 03:30 UTC:** 46.55%. This is expected while Shopify keeps throttling this machine; the official freshness definition is unchanged.
- **While the throttling lasts,** the worker backs off politely instead of retrying every minute: per-store pauses of 10 minutes and up, and Shopify-wide cooldowns of 15 minutes up to 2 hours. Non-Shopify retailers keep refreshing.
- **When the throttling ends** (timing unknown), most of the backlog should clear within about **5–7 hours** (**estimate**):
  - the 22 capped collections need about 2,200 page requests;
  - other stale inventory needs about 4,300;
  - the worker managed about 1,300–1,440 requests per hour when healthy.
- **Soak.** The existing soak sampler keeps running. It starts the official 72-hour window only after three readings in a row at 95% or more.
- **Monitoring.** Run `docs/reliability/monitor_017.sql` every 15–30 minutes during recovery.

## 9. Commits

All local, on `fix/backend-reliability`. Nothing pushed or merged.

| Commit | Content |
|--------|---------|
| `640c744` | Soak requires a continuous 72-hour observed window |
| `2d9e534` | Sub-feed deadlines, adaptive page size, placeholder quarantine |
| `ec09651` | Deployment architecture and 016 rollout plan |
| `211b512` | Placeholder database guard, leak probe, capacity analysis |
| `400b559` | Capped-collection refresh and fair sub-feed ordering |
| `ae879f5` | Migration 017 (rate-limit state and evidence) |
| `a8c00b5` | Responsible HTTP 429 handling |
| `4abbcca` | Rollout plan, monitor script and metrics for 017 |

`56d1c69` and `e382083` on the same branch came from the separate session that deployed 016.

## 10. Files and evidence

| Item | Location |
|------|----------|
| Rollout plan and verification detail | `backend/docs/RELIABILITY_ROLLOUT_017.md` |
| Read-only monitor | `backend/docs/reliability/monitor_017.sql` |
| Engineering metrics | `backend/docs/ENGINEERING_METRICS.md` |
| Detailed engineering report (git-ignored) | `backend/CODEX_REPORT.md` in the main checkout |
| Backup | `backend/backups/pricelens_pre_017_20261220T031752Z.dump` (+ `.sha256`) |
| Live rollout evidence: logs, integrity snapshots, old build | `backend/.metrics/rollout/live-20261220-017/` in the main checkout |

## 11. Rollback

1. **Code (minutes, no data change):**
   - stop the worker;
   - move `.metrics/rollout/live-20261220-017/dist-before-017` back to `dist`;
   - start the worker.

   The old code reads the new checkpoints safely.
2. **Schema (only after the code rollback):** run `migrations/rollback/017_rate_limit_cooldowns.down.sql`. Export `rate_limit_events` first if you want to keep the 429 evidence.
3. **Data:** no repair is ever needed. The fix writes only checkpoints, scheduling fields and normal listing refreshes.

## 12. Open items

- **Recovery** depends on Shopify lifting the throttle. The new `rate_limit_events` table will show whether the limit is IP-wide.
- **72-hour soak:** not started. No production-readiness claim until it passes.
- **Planner query:** takes about 12 s on a cold cache, close to the 15 s timeout. This was already the case before these changes and needs its own fix.
- **Duplicate detection** needs one complete pass of each collection before it can match them.
- **Products past 25,000 in a collection** can only be refreshed through other collections. They are kept, not refreshed, and age out of the 24-hour window honestly.
- **Not pushed or merged.** Nothing was pushed or merged.
