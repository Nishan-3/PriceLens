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
| Daemon throughput before the outage | 790–920 requests/h, 335k–402k offers/h, about 24 active minutes per hour | daemon logs |
| WAL while the daemon runs | 123.5 MB in 180 s, about **2.5 GB/h** (one 3-minute sample) | `pg_stat_wal`, read-only |
| HOT updates on `listings` | 9 of 7,134,387 updates | `pg_stat_user_tables` |
| Full dump | 487,457,989 bytes in 52.8 s | `pg_dump -Fc`, read-only |
| Full restore | 157.6 s | `pg_restore` into a disposable cluster |
| Migration 016 | 55 ms on the full restore; its down migration took 61 ms | rehearsal |

Each refresh rewrites every listing it checks, because `last_checked_at` is the freshness signal. Almost no `listings` update is HOT, so every refresh also writes new index entries. That is the main reason WAL volume is high. A follow-up worth measuring is to give `listings` a lower fillfactor (for example 85) and drop `last_checked_at` from any index that does not need it. Either change needs its own migration and benchmark. Neither is part of this change.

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
  - Starting size (estimate): 4 vCPU, 16 GB RAM, 100 GB SSD, with storage autogrow on.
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
