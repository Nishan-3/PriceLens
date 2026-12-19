# PriceLens US catalog continuation

Run date 2026-12-17. Scope is the 41 retailers in the [verified expansion batch](retailer_us_verified.md). The six catalogs initially marked exhausted kept their original checkpoint state. The 35 partial catalogs resumed from the saved page and feed endpoint. Completion in this report means exhaustion of the configured feed scope, which can be a single retailer collection.

## Inventory before and after

| Measure | Before | After | Change |
| --- | ---: | ---: | ---: |
| Completed catalog scopes | 6 | 38 | +32 |
| Partial catalog scopes | 35 | 3 | −32 |
| Active USD listings at active US retailers | 399,260 | 764,298 | +365,038 |
| US canonical items | 28,609 | 51,866 | +23,257 |
| US canonical variants | 43,103 | 81,808 | +38,705 |
| Fresh in-stock matched US listings | 562 | 29,673 | +29,111 |
| Matched US listings | 287,626 | 583,707 | +296,081 |
| Pending US listings | 111,634 | 180,591 | +68,957 |
| Products with competing fresh US retailer offers | 0 | 203 | +203 |
| US historical USD observations | 418,829 | 813,877 | +395,048 |
| Historical observations across all markets | 515,162 | 910,210 | +395,048 |
| Total stored listings across all markets | 514,734 | 909,782 | +395,048 |
| PostgreSQL database size in bytes | 808,179,391 | 1,680,987,839 | −872,808,448 |

PostgreSQL size moved from 770.7 to 1603.1 MiB. Fresh prices follow the API’s 24-hour window along with positive USD pricing, an active match, in-stock status, and quantity above zero when known. Competing products have two or more active US retailers in a compatible fresh USD offer group. Before and after observations were taken at 2026-12-17T20:14:17.349Z and 2026-12-17T21:20:57.356Z.

All 514,734 pre-existing listing IDs and 515,162 prior observations were retained. A fingerprint of the historical prices, stock and timestamps below the initial observation ID watermark matched. The continuation performed zero missing-offer delistings and created no duplicate retailer/offer keys.

## Checkpoint and HTTP results

Requests ran in waves capped at 180 total requests. The shared client used at most one concurrent request per host, a 1.25-second minimum host delay, robots rules and bounded retries. 4,757 outbound requests produced 4,712 successful responses and 29 not-modified responses. There were 0 access-block errors, 0 transient HTTP errors and 0 retries in client telemetry. Redirects and other response statuses account for the remaining request attempts.

The runner paused unfinished work at shared-budget boundaries and resumed it in the next wave. The wave error labels were BUDGET_EXCEEDED 22, NOT_FOUND 3, NETWORK 4, HTTP 12. The execution timer can produce an aborted network result for a request already in flight.

| Wave | Stores attempted | Checkpoints advanced | Terminal scopes in wave | Actual requests |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 20 | 20 | 8 | 180 |
| 2 | 16 | 16 | 5 | 180 |
| 3 | 16 | 15 | 3 | 180 |
| 4 | 16 | 15 | 3 | 180 |
| 5 | 15 | 15 | 1 | 180 |
| 6 | 14 | 14 | 1 | 180 |
| 7 | 13 | 13 | 0 | 180 |
| 8 | 13 | 13 | 3 | 163 |
| 9 | 10 | 10 | 2 | 134 |
| 10 | 8 | 8 | 0 | 112 |
| 11 | 8 | 8 | 1 | 110 |
| 12 | 7 | 7 | 0 | 98 |
| 13 | 7 | 7 | 0 | 80 |
| 14 | 8 | 8 | 1 | 174 |
| 15 | 8 | 8 | 1 | 153 |
| 16 | 7 | 7 | 0 | 150 |
| 17 | 7 | 7 | 0 | 150 |
| 18 | 7 | 7 | 0 | 150 |
| 19 | 7 | 7 | 1 | 135 |
| 20 | 6 | 6 | 0 | 128 |
| 21 | 6 | 6 | 0 | 128 |
| 22 | 6 | 6 | 0 | 128 |
| 23 | 6 | 6 | 0 | 128 |
| 24 | 6 | 6 | 1 | 114 |
| 25 | 5 | 5 | 0 | 110 |
| 26 | 5 | 5 | 0 | 110 |
| 27 | 5 | 5 | 0 | 110 |
| 28 | 5 | 5 | 0 | 110 |
| 29 | 5 | 5 | 0 | 110 |
| 30 | 5 | 5 | 0 | 110 |
| 31 | 5 | 5 | 0 | 100 |
| 32 | 5 | 5 | 0 | 15 |
| 33 | 5 | 5 | 1 | 50 |
| 34 | 4 | 4 | 0 | 48 |
| 35 | 4 | 4 | 0 | 48 |
| 36 | 4 | 4 | 0 | 48 |
| 37 | 4 | 4 | 1 | 40 |
| 38 | 3 | 3 | 0 | 36 |
| 39 | 3 | 3 | 0 | 36 |
| 40 | 3 | 3 | 0 | 36 |
| 41 | 3 | 3 | 0 | 36 |
| 42 | 3 | 3 | 0 | 36 |
| 43 | 3 | 3 | 0 | 36 |
| 44 | 3 | 3 | 0 | 28 |
| 45 | 3 | 0 | 0 | 3 |
| 46 | 3 | 0 | 0 | 3 |
| 47 | 3 | 0 | 0 | 3 |

Shopify page-size changes preserved the absolute product offset and cleared validators keyed to the old page boundaries.

| Store | Old page × size | New page × size | Saved product offset |
| --- | --- | --- | ---: |
| anubis-games-and-hobby | 551 × 20 | 111 × 100 | 11,000 |
| go-sports-cards | 546 × 20 | 110 × 100 | 10,900 |
| burbank-sportscards | 556 × 20 | 112 × 100 | 11,100 |
| dragon-egg-games | 551 × 20 | 111 × 100 | 11,000 |
| cardshq | 556 × 20 | 112 × 100 | 11,100 |
| anubis-games-and-hobby | 251 × 100 | 1251 × 20 | 25,000 |
| dragon-egg-games | 251 × 100 | 1251 × 20 | 25,000 |
| go-sports-cards | 251 × 100 | 1251 × 20 | 25,000 |

One intermediate snapshot compared live PostgreSQL Date objects with timestamp strings from the saved baseline. Normalizing the readback fixed the check. The affected scan had already committed its checkpoints. A stale product URL stopped the T-Roy’s sitemap at page 5. The adapter now skips a missing or gone product URL and preserves errors on the sitemap itself. Showtime was incorrectly marked empty by a batch of 304 responses. Its checkpoint was made resumable at the same offset, page 74, after correcting the adapter’s handling of unchanged sitemap pages.

Three Shopify feeds repeatedly rejected the 25,000-product offset with HTTP 400 at both 100 and 20 products per page. Their saved checkpoints retain the absolute offset. Further coverage requires a retailer-supported feed or catalog partitions that can be verified independently. [Shopify pagination limits](https://shopify.dev/docs/storefronts/themes/best-practices/performance/limit-pagination-depth)

| Remaining scope | Status | Next page | Page size | Reason |
| --- | --- | ---: | ---: | --- |
| anubis-games-and-hobby | INTERRUPTED | 1251 | 20 | HTTP 400 at absolute product offset 25,000 |
| dragon-egg-games | INTERRUPTED | 1251 | 20 | HTTP 400 at absolute product offset 25,000 |
| go-sports-cards | INTERRUPTED | 1251 | 20 | HTTP 400 at absolute product offset 25,000 |

## Pending-offer recovery and US API

The scoped recovery checked 69,450 pending listings from 41 retailers and recovered 0 matches. It preserved pending or unclassifiable rows when the available metadata did not establish a match.

Live API testing used a read-only PostgreSQL connection. Default search and explicit US search returned the same Pikachu results. The availability sort placed 8 items with fresh offers ahead of 92 without fresh offers. SQL verified US retailer and USD eligibility for all 100 ranked results. The in-stock-only endpoint returned 30 rows with USD availability.

Passed `typecheck`, `test:tcg`, `test:tcg:db`, `test:tcg:comparison`, `test:api:cards` and `test:scheduler`. The added regressions cover an additive checkpoint resume, previously stored prices, missing sitemap product pages and unchanged sitemap slices.

## The 177 deferred or excluded candidates

| Reason | Count | Detail |
| --- | ---: | --- |
| US location unverified | 82 | 45 network failures or timeouts, 9 access denials before location could be established, 5 missing or failed sites, 2 unresolved redirects and 21 without dependable first-party location evidence |
| Ineligible | 46 | Marketplaces, directories, unrelated or parked domains, non-card merchandise, grading or consignment services, and other non-retailer results |
| Catalog unverified | 35 | 10 required a different adapter, 24 yielded no trustworthy card sample on a recognized feed or needed a narrower feed, and 1 timed out |
| Access restricted | 7 | Location established but the site restricted automated access, returned an access challenge or disallowed automated use |
| Duplicates | 7 | 5 registry matches and 2 overlapping candidates in the discovery table |

Dragon Egg Games publishes priced inventory for in-store pickup. Its FAQ says online checkout is currently unavailable. [Dragon Egg Games FAQ](https://www.dragon-egg-games.com/pages/copy-of-wishlist)

The [original candidate audit](us_retailer_expansion_audit.md) contains individual dispositions. The unsupported or inaccessible inventory is substantial in specific storefronts:

- Kingslayer Games’ storefront displayed 1,162 pages of Magic singles and 16 pages of Pokémon singles. The public storefront uses Lightspeed-hosted assets and links separately to a TCGplayer Pro store. The current adapter did not extract the first-party catalog. The pagination measures displayed storefront pages and can include out-of-stock items. [Magic singles](https://www.kingslayergames.com/singles/magic-singles/), [Pokémon singles](https://www.kingslayergames.com/singles/pokemon-singles/)
- All-Star Sports’ BigCommerce catalog displayed 146 results in one baseball sealed category. The generic sitemap preview did not return a qualifying offer even though the category exposes product prices. [Baseball sealed catalog](https://allstarsportsgr.com/sports/baseball/live-sealed-product/)
- Steel City Collectibles displayed 1,556 results for its White Oak store, including listed out-of-stock items and categories outside cards. Its automation challenge remains an access restriction. [White Oak catalog](https://www.steelcitycollectibles.com/shop-in-store?page=17)

Engineering metrics documentation was not regenerated. No commit or push was made.
