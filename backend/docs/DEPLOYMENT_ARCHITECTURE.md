# PriceLens backend deployment architecture

Status: **proposal, not provisioned.** No paid infrastructure has been created. Figures come from measurements dated 2026-12-19 on the local production host (read-only) and on a full restore. Any value that is an estimate says so.

## 1. Measured workload

| Quantity | Value | Source |
|---|---|---|
| Database size | 11 GB live (13:25 CST); 9.4 GB on the 19:03Z restore | `pg_database_size` |
| `listings` | 7,316,789 rows, 7.4 GB with indexes | restore |
| `price_history` | 7,552,530 rows, 1.46 GB (about 200 B per row with indexes) | restore |
| Active US/USD listings | 6,541,390 across 96 retailers | restore |
| One full refresh pass | about 11,098 catalog page requests; 8,427 of them are collection sub-feed pages at 17 retailers | daemon logs and checkpoints |
| Daemon throughput | 790–1,556 requests/h over 2026-12-18 21Z to 2026-12-19 20Z. Steady state since recovery (17–19Z): 794–1,062 requests/h, 382k–609k offers/h, 27–29 active minutes per hour | hourly roll-up of `refresh_cycle` log events |
| WAL while the daemon runs | 123.5 MB in 180 s, about **2.5 GB/h** (one 3-minute sample) | `pg_stat_wal`, read-only |
| HOT updates on `listings` | 9 of 7,134,387 updates | `pg_stat_user_tables` |
| Full dump | 487,457,989 bytes in 52.8 s | `pg_dump -Fc`, read-only |
| Full restore | 157.6 s | `pg_restore` into a disposable cluster |
| Migration 016 (with the placeholder guard) | 67 ms up and 52 ms down on the full restore | rehearsal |

Each refresh rewrites every listing it checks, because `last_checked_at` is the freshness signal. Almost no `listings` update is HOT, so every refresh also writes new index entries. That is the main reason WAL volume is high. A follow-up worth measuring is to give `listings` a lower fillfactor (for example 85) and drop `last_checked_at` from any index that does not need it. Either change needs its own migration and benchmark. Neither is part of this change.

## 1a. Measured resource use (Apple M1, 4 performance + 4 efficiency cores, 16 GB RAM)

| Resource | Measured | How |
|---|---|---|
| Refresh daemon CPU | 70.2 CPU-minutes over 21 h 53 min of uptime, a **5.3%** average of one core | `ps` cumulative CPU time |
| PostgreSQL CPU during live refresh | **11.3%** of one core, averaged over 5 × 60 s, all postgres processes | `top -l 6 -s 60` |
| Node processes (daemon, dev API, 2 soak monitors) | 3.5% of one core over the same window | `top` |
| Host CPU during that window | 80–89% idle; load average 2.1–3.6 on 8 cores. The load includes unrelated desktop apps. | `top` |
| Daemon memory | 76 MB RSS | `ps` |
| Soak monitor | 10 MB RSS and about 2 CPU-seconds per day, each | `ps` |
| Live PostgreSQL memory | `shared_buffers` **128 MB** (the default), `work_mem` 4 MB, `max_connections` 100. 11 cluster processes total 313 MB RSS. | `pg_settings`, `ps` |
| Host memory | 15 GB used and 5.0 of 6.1 GB swap in use. This is host-wide and dominated by other apps (WindowServer, IDE); PriceLens's own processes total under 0.5 GB RSS. | `top`, `sysctl vm.swapusage` |
| Live data directory | 23 GB, of which `pricelens_db` is 11 GB. Three superseded rehearsal databases take 11.6 GB (audit F6) and `pg_wal` 784 MB (`max_wal_size` 1 GB). | `du`, `pg_database_size` |
| Local backups | 1.7 GB | `du` |
| API cost (earlier dated benchmarks, `ENGINEERING_METRICS.md`) | Mixed load at concurrency 8 during ingestion: 100–114 req/s, p95 330–374 ms, host load 9–12 on 8 cores. One in-stock `price_asc` search: 141–179 ms. | recorded benchmarks |
| `GET /api/cards/stats?market=ALL` | **Exceeds the 15 s statement timeout** on full data (HTTP 500); `market=US` takes 286 ms. This is pre-existing and not used by the frontend. | timed on the restore |
| Placeholder guard trigger | 4.2–5.0 µs per price-changing row (208–248 ms per 50,000), 3–6% of that statement. It is not called on routine `last_checked_at` refreshes or on deactivations. | `EXPLAIN ANALYZE` on the restore |

### Evaluation: can everything run on 2 vCPU, 8–12 GB RAM and 30–50 GB SSD?

| Dimension | Verdict | Reasoning |
|---|---|---|
| **CPU, 2 vCPU** | **Yes for refresh plus low API traffic, with conditions.** | Refresh plus database used about 0.15 of an M1 core. That is roughly 0.2–0.3 of a cloud vCPU (**estimate**: one vCPU is a hyperthread, about 0.5–0.7 of an M1 performance core). The API measured about 100 req/s on 8 M1 cores at full load, about 70–80 ms of CPU per mixed request. Two vCPUs therefore cap at roughly **12–18 mixed req/s** (**estimate**, needs a cloud load test). Each call to `stats?market=ALL` holds a core for 15 s, so that endpoint must be fixed or blocked first. |
| **RAM, 8 GB** | **Borderline, but workable.** | Suggested split: `shared_buffers` 2 GB, about 4.5 GB of OS cache, about 0.5 GB for the Node processes, and the rest for the OS. The search hot set (items, variants, rollups, search indexes) fits. The refresh pass streams the 7.4 GB `listings` table through cache, so expect more disk reads and higher search p95 during refresh. |
| **RAM, 12 GB** | **Recommended.** | `shared_buffers` 3 GB, effective cache about 8 GB, and the same Node footprint. Today the database runs on 128 MB of `shared_buffers` with heavy host contention, so 12 GB is a strict improvement. |
| **Disk, 30 GB** | **No.** | Today: database 11 GB + WAL 1–2 GB + OS and runtime about 6 GB + headroom to rebuild `listings` (about 7.4 GB, needed for REINDEX or a repack) + a 0.5 GB dump stage ≈ 27 GB, which is 90% on day one. That is above the 85% alert before any growth. |
| **Disk, 50 GB** | **Yes for about 12 months** (**estimate**). | Add 7–11 GB of history growth (0.6–0.9 GB/month) plus about 1 GB of bloat: about 35–38 GB, or 70–76% full. This holds only if backups and the WAL archive live off the VM. At the measured 2.5 GB/h, PITR archives about 60 GB/day of WAL, so archiving must go to object storage. New retailers add about 1 KB per active listing. |
| **Disk I/O** | Fine. | WAL averages about 0.7 MB/s and listing updates about 90 rows/s at T = 20 h; any SSD volume handles this. |

**Overall: 2 vCPU, 12 GB RAM and 50 GB SSD can run the database, API and refresh daemon for a low-traffic launch, provided that:**

1. `stats?market=ALL` is fixed or rejected;
2. PostgreSQL is tuned (`shared_buffers`, `effective_cache_size`, `work_mem` 8–16 MB, `max_connections` about 40 behind a pooler);
3. backups and the WAL archive are off the VM;
4. API rate limits stay on;
5. a cloud load test confirms the estimated API ceiling.

The soak and freshness monitor should still run outside this VM so that it can detect the VM failing. 8 GB works but leaves no room for traffic growth; 30 GB does not work.

## 2. Refresh throughput and the 18–20 h target

Let r be the request rate needed for a refresh interval T, and C the measured capacity. Then r = pages per pass ÷ T, with about 11,098 pages per pass.

| Interval T | Requests/h needed | Headroom at C = 850 req/h | Recovery time after a D-hour outage, R = D·r/(C − r) |
|---|---|---|---|
| 24 h | 462 | 1.84× | 1.19 × D |
| 20 h | 555 | 1.53× | 1.88 × D |
| 18 h | 617 | 1.38× | 2.65 × D |

- **Recommendation: T = 20 h.** That leaves 4 h of slack inside the 24-hour freshness window, which the current 24 h interval does not. A 7.5 h outage, like the 2026-12-19 host sleep, takes about 14 h to recover at T = 20 h and about 20 h at T = 18 h.
- **Per-retailer ceiling.** The ceiling comes from the existing request limits: 5 pages per job and re-entry 5 minutes after a partial run. That is about 60 pages per retailer per hour. These limits were not raised.
  - Flipside needs 2,507 sub-feed pages per pass (1,209 overlapping collections), about 41.8 h. Its 306,312 listings are 4.68% of the total, so at any moment roughly 2% of all listings would be stale.
  - Constellation needs 1,220 pages, about 20.3 h, which fits within 24 h but not 20 h.
  - Both need collection-overlap reduction, which means fetching fewer, non-overlapping collections. More requests is not the fix.
- **Per-retailer pass length.** The unit is sub-feed pages per pass, with each collection capped at Shopify's 100-page depth and blocked or beyond-25k feeds excluded. At the existing limit of about 60 pages/h per retailer (5 pages per job, 5-minute partial re-entry, unchanged):

  | Retailer | Sub-feeds | Pages per pass | Hours at 60 pages/h | Fits 20 h? | Share of active US/USD listings |
  |---|---|---|---|---|---|
  | flipside-gaming | 1,209 | 2,507 | 41.8 | **no** | 4.68% |
  | constellation-collective | 73 | 1,220 | 20.3 | **no** (fits 24 h) | 1.86% |
  | larrys-game-store | 197 | 595 | 9.9 | yes | — |
  | baxters-cards-games | 234 | 549 | 9.2 | yes | — |
  | gamers-grove | 252 | 535 | 8.9 | yes | — |
  | many-realms | 126 | 518 | 8.6 | yes | — |
  | tier-1-games | 29 | 375 | 6.3 | yes | — |
  | darkhold-games | 19 | 335 | 5.6 | yes | — |
  | stomping-grounds | 155 | 177 (root head: 100 pages, about 197k listings) | 3.0 | yes | 3.04% |
  | all 17 sub-feed retailers | — | 8,427 | — | — | — |

  The scheduler runs each retailer's jobs one at a time (lease plus `scan_generation` fencing) and runs at most 2 retailers concurrently (5 per cycle). Global throughput therefore scales with the number of retailers in flight, not with per-retailer speed.
- **Levers that leave per-retailer limits unchanged:** a shorter backlog pause (60 s → 15 s), and more retailers per cycle. Measure both in the canary before adopting them.

## 3. Growth

| Item | Estimate | Basis |
|---|---|---|
| New `price_history` rows (price or stock changes only) | about 100k–150k per day at the current catalog (**estimate**) | 2026-12-19 partial day: 643,785 history rows against 555,760 first-seen listings. The difference is about 88k change rows in 19 h. |
| `price_history` storage | about 20–30 MB/day, about 0.6–0.9 GB/month (**estimate**) | about 200 B per row |
| `listings` | grows with catalog onboarding, not with time. Each new active listing costs about 1 KB with indexes. | restore |
| WAL | about 2.5 GB/h while refreshing (**one sample**). It dominates backup-archive and replica bandwidth sizing. | live sample |

Disk alerts should fire at 70% and 85% of the database volume, and on a WAL-archive lag of more than 15 minutes.

## 4. Proposed architecture

```
          users ─▶ CDN / static frontend
                       │
                       ▼
               ┌───────────────┐      ┌────────────────────────┐
               │  API service  │◀────▶│  PgBouncer (txn pool)  │
               │ Express, ≥2   │      └───────────┬────────────┘
               │ instances     │                  │
               └───────────────┘                  ▼
                                    ┌──────────────────────────┐
 ┌──────────────────────┐           │ Managed PostgreSQL 18    │
 │ Refresh daemon (1)   │──────────▶│ primary + PITR (WAL      │
 │ supervised worker    │  direct   │ archive), encrypted      │
 └──────────────────────┘  pool ≤10 │ storage, daily snapshot  │
 ┌──────────────────────┐           └────────────┬─────────────┘
 │ Soak/freshness monitor│─────────▶ read-only role│
 │ (separate host/zone)  │                         ▼
 └──────────────────────┘          off-site encrypted logical dumps
```

- **PostgreSQL.** Managed PG 18 with point-in-time recovery, encrypted storage and automated daily snapshots.
  - Starting size (estimate): 4 vCPU, 16 GB RAM, 100 GB SSD, with storage autogrow on, for a split deployment. The smallest viable single-VM option is 2 vCPU, 12 GB and 50 GB, under the conditions in §1a.
  - That gives about 10× headroom over 9.4 GB and leaves about 2 GB/day of history growth plus vacuum bloat far below the alert line.
  - WAL retention must cover about 60 GB/day while refreshing. Confirm with a 24 h `pg_stat_wal` measurement after migration.
- **API service.** Two or more stateless instances behind a load balancer. Health checks use `/ready`. Connections go through PgBouncer in transaction mode with `default_pool_size` about 20. Recorded API figures: p95 335–624 ms at concurrency 8 under live ingestion, on the M1 host.
- **Refresh daemon.** Exactly one instance; job leases and `scan_generation` fencing already prevent overlapping work.
  - Supervisor restart policy is "on failure", matching the launchd `KeepAlive SuccessfulExit=false`.
  - Graceful shutdown: SIGTERM, then the existing drain.
  - Its own pool holds at most 10 connections. It connects directly rather than through PgBouncer, so long ingestion transactions never compete with API traffic for pooled server connections. The code uses no session-level features (no advisory locks, LISTEN or session SET), so transaction pooling would also work.
  - Limits: 1 vCPU, 1 GB RAM.
- **Soak and freshness monitor.** Runs on a separate host or availability zone from the daemon and database, with a read-only database role. It writes JSONL evidence to durable storage and alerts on:
  - a `monitor_gap`;
  - `sample_error`;
  - freshness below 95%;
  - a heartbeat older than 60 minutes.

  A cloud host does not sleep, which removes the root cause of F1.
- **Backups.**
  - PITR on the managed service.
  - A nightly `pg_dump -Fc` encrypted with age or GPG, with a SHA-256 sidecar, copied to an object store in another region with versioning and object lock. Keep 7 daily, 4 weekly and 3 monthly.
  - A monthly restore drill into a disposable instance that runs `integrity.sql` and compares fingerprints. The current restore takes 158 s.
- **Logging and alerts.** Ship JSON logs centrally. Alert on:
  - daemon down for more than 10 minutes;
  - a consecutive-failure cap reached;
  - `BODY_TOO_LARGE` at the minimum page size;
  - any retailer entering `UNSUPPORTED` or `REQUIRES_AUTHORIZED_ACCESS`;
  - freshness below 95%;
  - disk above 70%;
  - backup older than 26 h;
  - replication or WAL-archive lag above 15 minutes.
- **Secrets.** Store them in the platform secret manager. `.env` stays local only.

## 5. Not yet decided (needs owner input)

- **Provider and region:** not chosen. Any managed PG 18 with PITR meets the requirements above.
- **Read replica for API traffic:** wait until API load is measured in the cloud.
