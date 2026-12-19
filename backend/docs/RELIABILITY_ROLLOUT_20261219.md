# Controlled live rollout: backend reliability fixes (branch `fix/backend-reliability`)

**Status: awaiting owner approval. Nothing below has been run against the live database.** Every live step is marked ⛔ and needs explicit approval before it runs.

## 0. What ships

| Commit | Change |
|---|---|
| `640c744` | The soak evaluator requires a continuous, observed 72 h window, and records monitoring gaps and outages. |
| `2d9e534` | Migration 016 plus code: independent sub-feed deadlines, adaptive response page size, unsupported backoff, placeholder price quarantine, and the remediation tool. |

Pre-flight evidence already gathered:

- **Backup.** `backend/backups/pricelens_pre_reliability_20261219T190333Z.dump`: 487,457,989 bytes, SHA-256 `251b156439b3a45f3b39bfcdd2caa708da0a5644d36d8318fb3086695573ed16`, with 171 TOC entries. It restored completely in 157.6 s.
- **Rehearsal on that restore.**
  - Migration 016 up took 55 ms, a re-apply was a no-op, down took 61 ms, and up again succeeded.
  - Remediation dry run found 192 listings: 78 at $9,999,999.00, 106 at $999,999.99, 6 at $999,999.00 and 2 at $99,999.99.
  - Apply deactivated 192 and took 8.1 s including tool start-up. `price_history` count and sum were unchanged and rollup drift was 0.
  - Rollback restored 192. The full integrity snapshot was byte-identical to the baseline.
  - Down-migration refused while a run was unreverted.
- **Card 34664.** Old code returned 1 offer and a history maximum of 999,999,900¢. New code returns 0 offers and 0 history points. Raw rows are untouched.
- **Tests.** All 19 backend suites passed on a disposable PostgreSQL 18 cluster with 016 applied, and `npm audit` found 0 vulnerabilities.

## 1. Pre-flight (read-only)

1. Confirm no other session is mid-deploy: `git -C <repo> status`, and check that `launchctl list | grep pricelens` shows the expected jobs.
2. ⛔ Take a fresh verified backup immediately before migrating; the 19:03Z dump will be stale by then:
   ```
   pg_dump -Fc -f backups/pricelens_pre_016_<UTC>.dump "$DATABASE_URL"
   shasum -a 256 backups/pricelens_pre_016_<UTC>.dump > backups/pricelens_pre_016_<UTC>.dump.sha256
   pg_restore -l backups/pricelens_pre_016_<UTC>.dump | wc -l   # expect ≈171 entries
   ```
3. Record the baseline with `psql -X -At -F= -f docs/reliability/integrity_016.sql > pre.txt`. Before 016 is applied, drop its `active_registered_placeholder` line, which needs the new table. Record `next_refresh_at` for the 17 sub-feed retailers.

## 2. Canary on a disposable restore (no approval needed; not live)

1. Restore the fresh dump into a disposable cluster, apply 016, then run a bounded daemon against the copy:
   ```
   DATABASE_URL=<disposable> node dist/scripts/runPriceRefresh.js --execute --force --retailers stomping-grounds,rbicru7 --cycles 3
   ```
   This makes real HTTP requests to those two retailers within their existing limits. Approval is needed only if outbound requests from a second process alongside the live daemon are a concern.
2. Gates:
   - **rbicru7:** `retailers.max_response_page_size` is set (≤125), `catalog_scan_checkpoints.page_size` equals it, and pages advance with no `BODY_TOO_LARGE` retry storm.
   - **Stomping Grounds:** `__root_head__` gets a fresh `scan_started_at`. The next `next_refresh_at` equals the earliest sub-feed deadline, not completion + 24 h.
   - **Whole copy:** duplicate offer keys, orphan history and rollup drift are all 0.

## 3. Live rollout (⛔ every step needs approval)

1. **Stop the daemon gracefully.** `launchctl bootout gui/$UID/com.pricelens.refresh-daemon` sends SIGTERM and lets it drain. Wait for exit. Leave the soak monitors running: their evidence must stay continuous, and the outage gets recorded as a gap.
2. **Migrate.** `psql -v ON_ERROR_STOP=1 -f migrations/016_refresh_deadlines_page_size_and_price_placeholders.sql`. Its lock timeout is 5 s, so on a lock timeout simply re-run it. Verify that the CardsHQ registry has 4 rows.
3. **Deploy the code.** Merge or fast-forward the branch per the owner's Git process, then `npm ci && npm run build` in `backend/`.
4. **Run the remediation.** First `npm run remediate:placeholders` (dry run). Check the total against the rehearsal (192, subject to live drift), then `npm run remediate:placeholders -- --apply --expect <total>`. Record the `runId`.
5. **One-time scheduling reset.** Old code set `next_refresh_at` to "last completion + 24 h". Sub-feed retailers parked by that value would otherwise wait up to one more interval before the corrected logic takes over:
   ```sql
   UPDATE retailers r SET next_refresh_at = now()
   WHERE EXISTS (SELECT 1 FROM catalog_subfeed_checkpoints s WHERE s.retailer_id = r.id)
     AND r.next_refresh_at > now() AND r.refresh_paused_until IS NULL;
   ```
   Record the old values first (pre-flight step 3).
6. **Refresh interval 24 h → 20 h.** Optional, but recommended: see `DEPLOYMENT_ARCHITECTURE.md` §2.
   ```sql
   UPDATE retailers SET refresh_interval_hours = 20 WHERE refresh_interval_hours = 24;
   ```
   Record the affected IDs so the change can be reverted.
7. **Restart the daemon** with `launchctl bootstrap gui/$UID ops/launchd/com.pricelens.refresh-daemon.plist`, after installing it with placeholders filled. Then watch the first 3 cycles:
   - no `BODY_TOO_LARGE` storm;
   - Stomping Grounds jobs fetch pages, not 10–40 ms empty jobs;
   - no new `FAILED` jobs beyond baseline.
8. **Clean soak.**
   - Do not delete or overwrite the old soak files: the 2026-12-18 runs are the failed evidence (463- and 479-minute gaps).
   - Arm a new clean soak with the rebuilt sampler: `--hours 72 --interval-minutes 15 --tolerance-minutes 10 --arm-at-pct 95 --arm-consecutive 3 --arm-max-hours 48`, written to a new output file.
   - Keep the host on AC power with sleep disabled. `caffeinate -i` does not prevent low-battery sleep, which was the F1 root cause.
   - Production readiness may be claimed only when `--summarize` reports `passed: true` with `coveredHours ≥ 72`.

## 4. Rollback (⛔)

Use the narrowest step that fixes the problem.

| Problem | Action |
|---|---|
| Remediation wrong | `npm run remediate:placeholders -- --rollback <runId>`. It restores `is_active` only where the listing has not been re-observed since. |
| Interval change unwanted | `UPDATE retailers SET refresh_interval_hours = 24 WHERE id = ANY(<recorded ids>)` |
| Scheduling reset unwanted | Restore the recorded `next_refresh_at` values. Harmless otherwise: the new code recomputes them at the next completion. |
| New code misbehaves | Stop the daemon, check out the previous build (`4e53fea`), `npm ci && npm run build`, and restart. Migration 016 is additive, so old code runs unchanged with it present. |
| Schema must go | Roll back every remediation run first (the down migration refuses otherwise). Then run `migrations/rollback/016_refresh_deadlines_page_size_and_price_placeholders.down.sql`. |
| Catastrophic | Restore the pre-016 dump into a new database, verify fingerprints, and switch `DATABASE_URL`. Restore takes about 158 s plus verification. |

## 5. Known limits that remain after rollout

- **Flipside:** about 41.8 h per pass under existing request limits (2,507 overlapping sub-feed pages). Needs collection-overlap reduction.
- **Constellation:** about 20.3 h per pass, which fits within 24 h but not within a 20 h interval.
- **Stomping Grounds:** products beyond Shopify's 25,000-product depth in `mtg-singles` are not reachable by any feed. This was already known.
- **304 responses:** do not re-evaluate `is_active`. New placeholder values are caught at the next 200 response; existing rows are handled by the remediation.
- **Search pricing** reads active listings. It is clean once the remediation has run, and persistence keeps it clean.

## 6. Integrity queries

Use them before and after every live step:

- listings count and active count;
- `price_history` count and `sum(price_cents)`;
- duplicate `(retailer_id, offer_key)`;
- orphan `price_history`;
- active listings with a null or non-positive price;
- active listings at a registered placeholder;
- rollup drift: `tcg_item_market_rollups.us_active_offer_count` against a recount of active, matched US/USD TCG listings at active US retailers.

The exact SQL is `docs/reliability/integrity_016.sql`, the same queries used in the rehearsal.
