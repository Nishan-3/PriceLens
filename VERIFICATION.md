# Local verification · December 22, 2026

The demonstration uses a fixed, checksum-verified PostgreSQL 18 snapshot captured at 11:33 Central. Counts below describe that input and the resulting local preview. Recheck live eligibility before any publication.

| Stage | Observation |
| --- | --- |
| Private compact input | 1,243 active rows including 1,213 pending matches and 284 sub-dollar prices. Restored size 12,214,799 bytes. |
| Publication | Four reviewed public API origins. Two sellers contributed 29 matched products. One suspect single classified as sealed remained private pending review. |
| Stock and comparisons | 16 in stock. Single seller for each product. Zero cross-store groups. No price floor. |
| Serving database | 10,376,895 bytes including indexes. 29 linked historical observations. First publish wrote 181 data rows. Replay wrote zero data rows. |
| UI and API | Production builds, lint, 59 unit tests, 25 mock browser tests (five mobile-only cases skipped on desktop), Chromium browse/search/detail/offer checks and a 390 px detail overflow check passed. Each offer summary agreed with the corresponding catalog price. |
| Synthetic synchronization | Two compatible sellers formed one group. Unknown shipping produced no delivered winner. Expiry removed a cheaper offer from ranking. A 25-cent change wrote one row. Withdrawals, rollback, repeated sync and denied API writes passed. |

## Warm API sample

One local client, one warm-up then 30 sequential HTTP requests per endpoint. Timings include JSON parsing. The nearest-rank p50 and p95 use observations 15 and 29. The two runs used the same compact input. The first run supplies the video numbers. Concurrent host activity varied.

| Endpoint | 11:48 p50 / p95 ms | 11:51 p50 / p95 ms |
| --- | ---: | ---: |
| Union Arena search | 2.74 / 4.30 | 3.60 / 6.73 |
| Detail | 3.10 / 3.55 | 3.87 / 4.51 |
| Offers | 2.52 / 2.95 | 2.92 / 8.16 |
| Price history | 2.98 / 3.33 | 3.64 / 5.92 |

The historical full-system price-sorted search took 717 ms before vacuum, 396 ms after vacuum and 141 ms after the cheapest-first query. The historical parity run recorded zero differences in 377 comparisons. That workload and the preview timings are not comparable.

The browser rehearsal in frontend/rehearsal.mjs expects the specific private beta_demo test fixture, its local read-only role, and a production-format frontend build with a same-origin proxy. It deliberately asserts this dated cohort and writes new screenshots. Use the synthetic test for a public checkout. No live hosted latency, cold-start or provider signup was tested.
