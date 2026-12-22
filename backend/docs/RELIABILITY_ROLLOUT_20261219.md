# Controlled live rollout: migration 016 and the reliability fixes

**Local deployment completed December 19. The clean soak is in pre-arm monitoring.** The procedure below records the original rehearsal and cutover. The following observations supersede its preflight status.

### Deployment and verification

- The rollout applied migration 016 and quarantined the 192 approved listings. The ledger matched the rehearsed IDs. Darkhold Games and Stomping Grounds received the reversible scheduling reset. The 24-hour interval and retailer budgets remain in effect.
- The drained history count (7,584,886) and sum (192,950,580,504 cents) matched after deployment. Both live probes found zero leaks in 249 requests each. Final rollout checks found zero duplicate offers, orphan history or rollup drift. The prior build, verified dump, ledger and schedule CSV remain available. No rollback was used.
- The live RBICRU7 checkpoint advanced at page size 125. A bounded live Stomping Grounds job fetched 14 pages in 15 requests. The root-feed completion and earliest deadline were verified with controlled checkpoints on the restored copy.
- The deployed build came from `211b512` plus local patches captured in `56d1c69`. An isolated `git archive 56d1c69:backend` build with Node 22.12.0, npm 10.9.0, `npm ci --offline` and `npm run build` reproduced all 184 deployed files, including source maps. The SHA-256 of sorted UTF-8 manifest lines (relative path, space, lowercase file SHA-256, LF) is `9978989226693679df1d43ef36aee02f70ee24939809952daf977c01c7d8d6f3`.
- All 2,415 expected dependency files matched. The live dependency directory contains 36 additional files with a “ 2” suffix under parse5 and entities. Twenty differ from their canonical counterparts. No direct references were found in compiled code or canonical package files. The comparison verifies files on disk. Process memory was outside the comparison.
- The API, worker and 016 sampler run under launchd from the backend directory in the frontend checkout. The reliability branch owns the matching source. The API and soak templates expand with the backend directory, rollout directory, Node executable and unique output path. The deployed copy of `ops/launchd/soak-sampler-on-ac.cjs` resides in the rollout directory. The worker template matches its installed configuration. These templates describe the running deployment.

### Soak observation on December 19, Central time

The AC launcher entered pre-arm monitoring at 19:29:12 CST. The first sample at 19:29:26 measured 63.86% freshness and zero expired leases. The daemon reported 62.74% at 19:35:22, down from 91.32% at 15:58:52. The cause of the decline is unverified. Zero of three qualifying readings had accumulated. The official file was absent and covered time was zero.

The sampler checks every 15 minutes for up to 48 hours before arming. Three consecutive samples at or above 95% start the official window. A gap or sample error resets the pre-arm streak. The official run requires a passing summary with at least 72 continuous hours. The interval tolerance is 10 minutes. An observed monitor gap fails the run. The sampler records a final observation at or beyond the deadline.

## 0. What ships

**Migration 016**, additive, with a 5 s `lock_timeout`:

- `catalog_subfeed_checkpoints.scan_started_at` (per-sub-feed deadlines).
- `retailers.max_response_page_size` and `response_size_unsupported_at` (adaptive page size).
- `retailer_price_placeholders`, seeded with the 4 CardsHQ values.
- `price_placeholder_remediations`, the remediation ledger.
- **Database guard.** The BEFORE INSERT/UPDATE triggers `trg_listings_placeholder_guard_ins/_upd` call `enforce_listing_price_not_placeholder()`. They force `is_active = FALSE` whenever a listing would be active at a registered placeholder price, whatever the writer: ingestion, re-match scripts, repository setters or manual SQL. The only bypass is the transaction-local `pricelens.allow_placeholder_activation`, used solely by the remediation rollback.

**Code:**

- soak continuity;
- independent sub-feed deadlines;
- adaptive response page size and unsupported backoff;
- placeholder filters on offers and history;
- `remediate:placeholders` (ledgered);
- `probe:placeholders` (read-only API gate).

## 1. Rehearsal evidence (full restore of the 2026-12-19 19:03Z backup, disposable cluster)

| Check | Result |
|---|---|
| 016 up / down / up | 67 ms / 52 ms / OK. Re-applying is a no-op. Down refuses while a remediation run is unreverted. |
| Integrity baseline vs. after the rollback cycle | Byte-identical: 7,316,789 listings; 7,552,530 history rows, sum 192,847,479,824; 0 duplicates, 0 orphans, 0 rollup drift |
| Remediation | Dry run 192 (78 × $9,999,999.00, 106 × $999,999.99, 6 × $999,999.00, 2 × $99,999.99). A wrong `--expect` refuses. Apply deactivated 192; history unchanged; drift 0. |
| Guard on real data | `UPDATE listings SET is_active = true` on a remediated row left it inactive |
| Remediation rollback (uses the bypass) | 192 of 192 restored; integrity identical to the baseline |
| Guard cost | 4.2–5.0 µs per price-changing row. Not called for `last_checked_at` refreshes or deactivations. |
| Scheduling reset script | Preview listed 2 rows on the restore. A wrong count exits 3 and changes nothing. Apply moved both to `now()`. The CSV rollback restored the exact prior values. |
| Public-API leak probe (`probe:placeholders`, 30 affected products, 249 requests) | **Old code, no remediation: 120 leaking endpoints** (offers and history). **New code after remediation: 0 leaks** (149 × 200, 100 × 404; cards whose only listings are quarantined are not market-eligible). New code before remediation: also 0 on this data, because all 192 rows are out of stock or PENDING. |
| Test suites | 19 of 19 pass on disposable PostgreSQL 18 with 016, including an E2E test over 17 endpoints: an in-stock legacy placeholder is visible on 14 endpoints before remediation and on 0 after it. |

## 2. Pre-flight (read-only, no approval needed)

1. Check coordination. The other session's frontend work is untouched. Confirm nobody else is deploying, and record the output of `launchctl list | grep pricelens`.
2. Record the baseline:
   ```
   psql -X -At -F= -f docs/reliability/integrity_016.sql > pre.txt
   ```
   Drop the `active_registered_placeholder` line before 016 exists.
3. Preview the scheduling reset (read-only):
   ```
   psql -v mode=preview -f docs/reliability/reset_subfeed_next_refresh.sql
   ```
4. ⛔ Take a fresh backup and verify it:
   ```
   pg_dump -Fc -f backups/pricelens_pre_016_<UTC>.dump "$DATABASE_URL"
   shasum -a 256 backups/pricelens_pre_016_<UTC>.dump > backups/pricelens_pre_016_<UTC>.dump.sha256
   pg_restore -l backups/pricelens_pre_016_<UTC>.dump | wc -l        # expect about 171 entries
   ```
   A dump reads only, but it loads the host for about 1 minute.

## 3. Canary (disposable restore of that dump; not live)

1. Restore the dump, apply 016, and run `npm run remediate:placeholders -- --apply --expect <N>`.
2. Start the API on the copy and run:
   ```
   npm run probe:placeholders -- --base-url http://127.0.0.1:<port>
   ```
   It must report 0 leaks.
3. Run a bounded refresh against the copy:
   ```
   node dist/scripts/runPriceRefresh.js --execute --force --retailers stomping-grounds,rbicru7 --cycles 3
   ```
   This sends real, rate-limited requests to those 2 retailers.
4. Gates:
   - **rbicru7:** `max_response_page_size` is ≤125, the checkpoint `page_size` matches it, and pages advance.
   - **Stomping Grounds:** `__root_head__` gets a fresh `scan_started_at`, and `next_refresh_at` equals the earliest sub-feed deadline.
   - **Integrity diff:** only expected changes.

## 4. Live rollout (⛔ each step)

| # | Step | Command | Gate before the next step |
|---|---|---|---|
| 1 | Stop the refresh daemon gracefully (SIGTERM drain). Leave the soak monitors running so the outage is recorded. | `launchctl bootout gui/$UID/com.pricelens.refresh-daemon` | Process exited; no `RUNNING` scrape jobs with a live lease |
| 2 | Apply migration 016 | `psql -v ON_ERROR_STOP=1 -f migrations/016_refresh_deadlines_page_size_and_price_placeholders.sql` | Exit 0. On a lock timeout, re-run. Registry has 4 rows; 2 guard triggers exist. |
| 3 | Placeholder remediation, before any new code serves traffic | `npm run remediate:placeholders` (dry run), then `npm run remediate:placeholders -- --apply --expect <N>` | `runId` recorded; `active_registered_placeholder=0`; `rollup_drift=0`; history count and sum unchanged |
| 4 | Scheduling reset (`next_refresh_at` only) | Save `\copy … TO next_refresh_before_<UTC>.csv` (command in the script header), then `psql -v mode=apply -v expected=<N> -f docs/reliability/reset_subfeed_next_refresh.sql` | Exit 0; CSV saved off-database |
| 5 | Optional: refresh interval 24 h → 20 h | `\copy (SELECT id FROM retailers WHERE refresh_interval_hours=24) TO interval_ids_<UTC>.csv`, then `UPDATE retailers SET refresh_interval_hours=20 WHERE refresh_interval_hours=24` | Count matches the CSV |
| 6 | Deploy the build | Owner's merge process, then `npm ci && npm run build` in `backend/` | `npm run typecheck` passes |
| 7 | Restart the API and daemon | API: owner's process. Daemon: `launchctl bootstrap gui/$UID ops/launchd/com.pricelens.refresh-daemon.plist` | `/ready` OK |
| 8 | Post-deploy gate | `npm run probe:placeholders -- --base-url <live API>` and `integrity_016.sql` diff | 0 leaks. Over the first 3 cycles: no `BODY_TOO_LARGE` storm, Stomping Grounds jobs fetch pages, no new failure classes. |
| 9 | Clean soak | Rebuilt sampler: `--hours 72 --interval-minutes 15 --tolerance-minutes 10 --arm-at-pct 95 --arm-consecutive 3 --arm-max-hours 48`, writing to a **new** file. Keep the 2026-12-18 files as failed evidence. Host on AC power with sleep disabled. | Production readiness only when `--summarize` reports `passed: true` with `coveredHours ≥ 72` |

**Why the order matters.**

- 016 is safe for the old code, so the old daemon or API keep working if the deploy stalls after step 2.
- The guard is active from step 2, so no writer can create a new active placeholder after that point.
- Step 3 removes legacy active rows before the new API serves traffic. Search aggregates read active listings, so this step is the guarantee for those endpoints.

**Registering a new placeholder value later:** insert the registry row and run the remediation in the same change window, then run `probe:placeholders`. The guard covers future writes but does not deactivate rows that are already active.

## 5. Rollback (narrowest first; ⛔)

| Problem | Action |
|---|---|
| Remediation wrong | `npm run remediate:placeholders -- --rollback <runId>`. It restores `is_active` through the bypass, only for rows not re-observed since. |
| Scheduling reset unwanted | `CREATE TEMP TABLE prior(id bigint, next_refresh_at timestamptz); \copy prior FROM 'next_refresh_before_<UTC>.csv' CSV HEADER;` then `UPDATE retailers r SET next_refresh_at = p.next_refresh_at FROM prior p WHERE p.id = r.id;` Otherwise harmless: new code recomputes the value at each completion. |
| Interval change unwanted | Restore 24 h for the IDs in `interval_ids_<UTC>.csv` |
| New code misbehaves | Stop the daemon and API, deploy the previous build (`4e53fea`), restart. 016 stays: old code is compatible, and the guard keeps protecting writes. |
| Schema must go | Roll back every remediation run first (the down migration refuses otherwise), then run `migrations/rollback/016_refresh_deadlines_page_size_and_price_placeholders.down.sql`, which drops the guard triggers, function, ledger, registry and columns. |
| Catastrophic | Restore the pre-016 dump into a new database, verify fingerprints and switch `DATABASE_URL`. Restore takes about 158 s plus verification. |

## 6. Original rehearsal blockers and limits

1. **At rehearsal time:** live rollout, post-deploy probe, and a passing uninterrupted 72 h clean soak. Live freshness was 89.92% at 2026-12-19 20:29Z on the old code.
2. **Flipside:** about 41.8 h per pass at the unchanged per-retailer limit (2,507 overlapping sub-feed pages, 4.68% of listings), so about 2% of all listings stay stale. Needs collection-overlap reduction.
3. **Constellation:** about 20.3 h per pass. Fits a 24 h interval, not 20 h.
4. **`GET /api/cards/stats?market=ALL`:** exceeds the 15 s statement timeout on full data (pre-existing; the frontend does not use it). The deployed controller now returns HTTP 503 with `Cache-Control: no-store` for normalized ALL statistics before querying PostgreSQL. Default and US statistics remain available. The expensive query still needs optimization.
5. **The 304 path:** does not re-evaluate `is_active`. It can only keep a row inactive, never activate one. Products beyond Shopify's 25,000-product depth remain unreachable.
6. **Superseded rehearsal databases** on the live cluster use 11.6 GB (F6). Drop them only with separate approval.
7. **Cloud:** provider not chosen; nothing provisioned. Sizing is in `DEPLOYMENT_ARCHITECTURE.md` §1a.

## 7. Integrity queries

`docs/reliability/integrity_016.sql` covers:

- listings total and active;
- history count and sum;
- duplicate offer keys;
- orphan history;
- active invalid prices;
- active registered placeholders;
- rollup drift.
