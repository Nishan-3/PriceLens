# PriceLens HTTP API Reference

Base URL: `http://localhost:4000` (configured via `PORT` in `backend/.env`).

All monetary amounts are represented as **non-negative integer cents** (`priceCents`, `shippingCents`, `deliveredPriceCents`, `minPriceCents`, `maxPriceCents`). PostgreSQL `BIGINT` identifiers are serialized as **decimal strings** to preserve full 64-bit precision.

Standard JSON envelopes:
- Success: `{ "success": true, "data": ..., "pagination": { ... } }`
- Error: `{ "success": false, "message": "..." }` (`400` validation error, `404` not found, `413` body over 100 KiB, `500` sanitized server error)

---

## Health & Legacy Product Routes

- `GET /health` — Service liveness check (no database access).
- `GET /ready` — Readiness: `200 { "success": true }`, or `503` when the database query fails. Not cached.
- `GET /api/products` — Legacy electronics catalog search (`search`, `brand`, `page`, `limit`).
- `GET /api/products/:id` — Legacy electronics product lookup.

### Rate limiting

Every `/api/*` route is limited per client address to `API_RATE_LIMIT_PER_MINUTE` requests per fixed 60-second window (default 600; `0` disables it). `/health` and `/ready` are never limited. Limited responses carry `RateLimit-Limit` and `RateLimit-Remaining`. Requests over the limit receive `429 { "success": false, "message": "Too many requests" }` with `Retry-After` in seconds; the frontend should back off for that long rather than retry immediately. Counts are kept in memory per API process, and the client key is the socket address. Behind a reverse proxy, configure Express `trust proxy` for that proxy and keep edge rate limiting in place: this limiter protects the database pool, and it is not a substitute for infrastructure controls.

---

## Universal Card Search API

### `GET /api/cards`

Searches canonical collectible items (`tcg_items`) across `TCG`, `SPORTS`, and `NON_SPORTS` domains directly from PostgreSQL without triggering scraping.

**Query parameters (strictly validated via Zod; unknown parameters return `400`):**
- `q` / `search` (`string`, 1–200 chars): Case-insensitive literal token search across card name, set name, set code, collector number, and player name (`%` and `_` are treated literally).
- `market`: `US | ALL` (default `US`: active US retailers and USD listings; also accepted by every `/api/cards` route)
- `domain`: `TCG | SPORTS | NON_SPORTS`
- `game`: Canonical uppercase game label (e.g. `POKEMON`, `MTG`, `LORCANA`, `ONE_PIECE`, `YUGIOH`, `SOCCER`, `ANIME_CARDS`)
- `franchise` / `series`: Series or franchise filter
- `category`: `SINGLE | SEALED`
- `set`: Set code or set name
- `collectorNumber`: Collector number (leading `#` and zeros normalized)
- `rarity`: Rarity label
- `edition`: Edition label
- `condition`: `NM | LP | MP | HP | DMG | SEALED | UNKNOWN`
- `language`: Variant language (e.g. `English`, `Japanese`)
- `finish`: Variant finish (e.g. `Normal`, `Holofoil`, `Foil`)
- `isGraded`: `true | false`
- `gradingCompany`: `PSA | BGS | CGC | SGC | TAG | ACE | OTHER` (requires `isGraded` not `false`)
- `grade`: Slab grade (e.g. `10`, `9.5`)
- `retailer` / `retailerId`: Retailer `BIGINT` ID string or `slug`
- `inStockOnly` / `inStock`: `true | false`
- `minPriceCents`, `maxPriceCents`: Non-negative integer cents (`minPriceCents <= maxPriceCents`)
- `currency`: 3-letter ISO currency code (`USD`, `CAD`, `GBP`, `AUD`, `MXN`)
- `isPromo`: `true | false`
- `page`: Positive integer (default `1`, bounded offset `<= 1,000,000`)
- `limit`: Positive integer `1..100` (default `20`)
- `sort`: `relevance | available_first | name_asc | name_desc | price_asc | price_desc | offers_desc | newest | id_asc | id_desc`. The default is `relevance` when `q` is supplied, else `available_first` (items with a fresh in-stock US offer first, then by name). `price_asc`/`price_desc` rank by the lowest fresh (≤24 h), in-stock, positive item price; items without one sort last. All sorts end with deterministic `product_id` tie-breakers.

---

### `GET /api/cards/:id`

Returns canonical card metadata, aggregated active/in-stock offer summary grouped by currency, and associated `tcg_item_variants`.

- `:id`: Positive 64-bit integer string (`1..9223372036854775807`). Returns `400` if invalid, `404` if not found.

---

### `GET /api/cards/:id/variants`

Returns paginated variants (`tcg_item_variants`) for a canonical card with per-variant active offer counts and lowest in-stock item prices per currency.

**Query parameters:**
- `language`, `finish`, `inStockOnly` (`true | false`)
- `page` (default `1`), `limit` (`1..100`, default `50`)
- `sort`: `id_asc | language_asc | price_asc | offers_desc` (default `id_asc`)

---

## Price Comparison API

### `GET /api/cards/:id/offers`

Evaluates active retailer listings for a canonical card, groups strictly **compatible** offers (matching variant, edition, artwork variant, series, rarity, sports/copy flags, condition or grading company + grade, and currency), and enforces the 24-hour freshness policy.

**Query parameters:**
- `variantId`, `language`, `finish`, `edition`
- `condition`: `NM | LP | MP | HP | DMG | SEALED`
- `isGraded`, `gradingCompany`, `grade`
- `currency`: 3-letter ISO currency code
- `includeIneligible` (`true | false`, default `true`)
- `includeUnavailable` (`true | false`, default `true`)

**Comparison & shipping policy:**
- Inactive retailers (`retailers.is_active = false`) and inactive listings (`listings.is_active = false`) are excluded.
- Stale observations (`last_checked_at` null or older than 24 hours), out-of-stock/unknown-availability listings, unmatched/mismatched offers, missing/zero prices, and non-matching currencies are excluded from cheapest-price recommendations and returned in `excludedOffers` with explicit `exclusionReasons`.
- **Item vs Delivered Price:** `itemPriceCents` and `deliveredPriceCents` are always separated. Unknown shipping (`shippingCents = null`, `shippingStatus = "UNKNOWN"`) yields `deliveredPriceCents = null` — **never `$0` free shipping** — and is excluded from `deliveredOffers` with `UNKNOWN_SHIPPING`.
- When all comparable offers in a group have known shipping, `comparisonBasis` is `"DELIVERED"` and `offers` are sorted by `deliveredPriceCents ASC`; otherwise `comparisonBasis` is `"ITEM"` and `offers` are sorted by `itemPriceCents ASC`.

---

## Historical Price API

### `GET /api/cards/:id/price-history`

Returns persisted `price_history` observations for a card along with per-currency historical minimum, historical maximum, latest observed price, and adjacent observed price changes (computed via SQL `LAG()` over actual observations on each listing; no fabricated or interpolated data points).

**Query parameters:**
- `from`, `to`: ISO-8601 timestamps with timezone offset (`from <= to`)
- `variantId`
- `retailerId` / `retailer` (ID or slug)
- `currency`: 3-letter ISO code or `UNKNOWN`
- `page` (default `1`), `limit` (`1..100`, default `50`, bounded offset `<= 100,000`)
- `sort`: `observed_desc | observed_asc` (default `observed_desc`)

## Frontend integration

The default card market is US (active US retailers and USD listings). Pass `market=ALL` to browse other markets and format each total in its returned currency. Treat product, variant and listing IDs as strings. All prices are integer cents or null. Search and history use separate pagination limits. Keep canceled or superseded autocomplete responses out of the UI.

- `GET /api/cards/suggestions?q=char&limit=8` returns `query`, `normalizedQuery`, `didYouMean` and `suggestions` inside `data`. It accepts market, game, category and domain filters.
- `GET /api/cards/stats?market=US` returns catalog and retailer counts. A listing count is an inventory count. Use the offer groups to determine how many retailers can actually be compared on a given card.
- Use `group.summary.retailerCount >= 2` for cross-retailer comparisons. The API can also return groups with one retailer. Check `freshness.isFresh` and `eligibility` before showing a price recommendation. For a compact list, pass `includeIneligible=false&includeUnavailable=false`.
- Render `deliveredPriceCents` as exact. Label `estimatedDeliveredPriceCents` as an estimate when `shippingBasis=ESTIMATED`. Preserve nulls as unavailable. `UNKNOWN`, `UNSUPPORTED` and `MINIMUM_NOT_MET` have different explanations. Policy source and verification time are available when recorded. Checkout determines the final amount. Exact delivered sorting uses exact totals only.
- A 400 indicates invalid input, 404 indicates a missing resource in the requested market, and 413 indicates a body above 100 KiB. `GET /health` checks liveness. `GET /ready` returns 503 if its database query fails. Serve through a same-origin proxy or set `API_ALLOWED_ORIGINS` to comma-separated, exact frontend origins. The API does not enable credentialed CORS.

## Frontend response contracts

TypeScript shapes for `data`, taken from the service types and a captured local response set. `Cents` is an integer or `null`; IDs are decimal strings; timestamps are ISO-8601 UTC strings. Fields can be added over time, so ignore unknown keys.

```ts
type Cents = number | null;
interface Envelope<T> { success: true; data: T; pagination?: Pagination }
interface ErrorEnvelope { success: false; message: string }
interface Pagination { page: number; limit: number; total: number; totalPages: number }

interface CurrencyPrice {
  currency: string; lowestInStockPriceCents: Cents; highestInStockPriceCents: Cents;
  inStockOfferCount: number; retailerCount: number;
}

// GET /api/cards (array, paginated) and the `card` field of offers/history
interface CardSummary {
  id: string; collectibleDomain: "TCG" | "SPORTS" | "NON_SPORTS"; game: string;
  category: "SINGLE" | "SEALED"; name: string;
  setCode: string | null; setName: string | null; collectorNumber: string | null;
  rarity: string | null; series: string | null; edition: string | null; artworkVariant: string | null;
  isPromo: boolean; imageUrl: string | null;
  // sports/non-sports attributes, null for TCG
  sport: string | null; league: string | null; playerName: string | null; team: string | null;
  releaseYear: number | null; parallelName: string | null; serialNumbered: string | null;
  isRookie: boolean; isAutograph: boolean; isMemorabilia: boolean;
  packCount: number | null; cardsPerPack: number | null;
  variantCount: number; activeOfferCount: number; inStockOfferCount: number; retailerCount: number;
  lowestInStockPriceCents: Cents; lowestInStockCurrency: string | null;
  priceByCurrency: CurrencyPrice[]; createdAt: string; updatedAt: string;
}

// GET /api/cards/:id  -> CardSummary & { variants: VariantSummary[] }
// GET /api/cards/:id/variants -> VariantSummary[] (paginated)
interface VariantSummary {
  variantId: string; productId: string; language: string | null; finish: string | null; imageUrl: string | null;
  activeOfferCount: number; inStockOfferCount: number; retailerCount: number;
  lowestInStockPriceCents: Cents; lowestInStockCurrency: string | null; priceByCurrency: CurrencyPrice[];
  createdAt: string; updatedAt: string;
}

// GET /api/cards/suggestions
interface Suggestions {
  query: string; normalizedQuery: string; didYouMean: string | null;
  suggestions: { text: string; normalizedText: string; sampleProductId: string; collectibleDomain: string;
    game: string; itemCount: number; matchType: "EXACT" | "PREFIX" | "CONTAINS" | "FUZZY"; similarity: number }[];
}

// GET /api/cards/stats
interface CatalogStats {
  totalItems: number; totalVariants: number; registeredRetailers: number; stockedRetailers: number;
  activeListings: number; inStockListings: number;
  domains: { domain: string; itemCount: number }[];
  games: { domain: string; game: string; itemCount: number }[];
  retailers: { id: string; name: string; slug: string }[];
}

// GET /api/cards/:id/offers
interface RetailerRef { id: string; name: string; slug: string }
interface Offer {
  listingId: string; variantId: string; retailer: RetailerRef; offerKey: string; title: string;
  productUrl: string; imageUrl: string | null; currency: string;
  itemPriceCents: Cents; shippingCents: Cents; shippingStatus: "KNOWN" | "UNKNOWN";
  shippingBasis: "EXACT" | "ESTIMATED" | "UNKNOWN" | "UNSUPPORTED" | "MINIMUM_NOT_MET";
  deliveredPriceCents: Cents;            // exact only
  estimatedShippingCents: Cents; estimatedDeliveredPriceCents: Cents; // label as estimates
  shippingPolicySourceUrl: string | null; shippingPolicyVerifiedAt: string | null;
  inStock: boolean | null; availableQuantity: number | null;
  language: string | null; finish: string | null; edition: string | null;
  isGraded: boolean; condition: string | null; gradingCompany: string | null; grade: string | null; certNumber: string | null;
  freshness: { observedAt: string; lastCheckedAt: string | null; lastSeenAt: string; ageSeconds: number;
    isFresh: boolean; freshnessPolicyHours: number };
  eligibility: { eligibleForItemComparison: boolean; eligibleForDeliveredComparison: boolean;
    exclusionReasons: string[] };   // e.g. STALE_OBSERVATION, OUT_OF_STOCK, UNKNOWN_SHIPPING, MISSING_PRICE, *_MISMATCH
}
interface OfferGroup {
  groupKey: string;
  compatibility: { variantId: string; language: string | null; finish: string | null; edition: string | null;
    artworkVariant: string | null; series: string | null; rarity: string | null; isGraded: boolean;
    condition: string | null; gradingCompany: string | null; grade: string | null; currency: string };
  comparisonBasis: "DELIVERED" | "ITEM" | "NONE";
  summary: { availableOfferCount: number; deliveredComparableCount: number; excludedOfferCount: number;
    retailerCount: number; lowestItemPriceCents: Cents; highestItemPriceCents: Cents; lowestDeliveredPriceCents: Cents;
    cheapestItemRetailer: RetailerRef | null; cheapestDeliveredRetailer: RetailerRef | null };
  offers: Offer[]; deliveredOffers: Offer[]; excludedOffers: Offer[];
}
interface OffersComparison {
  card: CardSummary; freshnessPolicyHours: number;
  summary: { totalActiveCandidates: number; comparableGroupCount: number; totalGroupCount: number;
    availableOfferCount: number; deliveredComparableCount: number; excludedOfferCount: number;
    lowestItemPriceCents: Cents; lowestItemCurrency: string | null;
    lowestDeliveredPriceCents: Cents; lowestDeliveredCurrency: string | null };
  groups: OfferGroup[];
}

// GET /api/cards/:id/price-history (paginated over observations)
interface PriceHistory {
  card: CardSummary;
  summary: { totalObservations: number; mixedCurrencies: boolean;
    historicalMinPriceCents: Cents; historicalMaxPriceCents: Cents; historicalMinDeliveredPriceCents: Cents;
    latestObservedPriceCents: Cents; latestObservedCurrency: string | null; latestObservedAt: string | null;
    observedPriceChanges: number;
    byCurrency: { currency: string; observationCount: number; historicalMinPriceCents: Cents;
      historicalMaxPriceCents: Cents; historicalMinDeliveredPriceCents: Cents; latestObservedPriceCents: Cents;
      latestObservedShippingCents: Cents; latestObservedDeliveredPriceCents: Cents; latestObservedInStock: boolean | null;
      latestObservedAt: string; observedPriceChanges: number; observedPriceDrops: number; observedPriceIncreases: number }[] };
  observations: { observationId: string; listingId: string; scrapeJobId: string; retailerId: string;
    retailerName: string; retailerSlug: string; variantId: string; language: string | null; finish: string | null;
    cardCondition: string | null; isGraded: boolean; gradingCompany: string | null; grade: string | null;
    priceCents: Cents; shippingCents: Cents; deliveredPriceCents: Cents; currency: string; inStock: boolean | null;
    observedAt: string; previousPriceCents: Cents; priceDeltaCents: Cents; isPriceChange: boolean }[];
}
```

Client rules: when `mixedCurrencies` is true, chart history per currency rather than on one axis. `comparisonBasis = "NONE"` means the group has no eligible offer to recommend. A history query that returns 404 means the card is not in the requested `market`; retry with `market=ALL` only if your UI offers other markets.

## Refresh worker supervision

Run `node dist/scripts/runPriceRefresh.js --execute --daemon` as a separate foreground process under the existing process supervisor. Start with the CLI's conservative limits (five retailers per cycle, two workers, five pages, 15 requests per retailer and a 300-second pause). Use the same database configuration and approved migrations. For a read-only rehearsal, substitute `--dry-run --cycles 2 --interval-seconds 0`.

Collect one JSON `refresh_cycle` record per completed cycle. Track the last sample time, 24-hour US/USD freshness, overdue retailers, expired leases, failed/rate-limited jobs and HTTP failure rate. Alert when fresh coverage stays below 95%, leases remain expired across cycles, or the heartbeat disappears for longer than the configured interval plus the longest expected cycle. Configure restart-on-failure with backoff, send SIGTERM for draining, and allow time for pending requests and database writes to finish. Multi-day production throughput and freshness are still unverified.

In `--daemon` mode a failing cycle (for example, a database restart) is logged as one JSON `refresh_cycle_error` line on stderr (`cycle`, `consecutiveFailures`, `backoffMs`, `message`) and retried after a linear backoff of max(interval, 1 s) × failures, capped at 15 minutes. After `--max-consecutive-failures` (default 3) the process exits nonzero so the supervisor restarts it; on start, expired leases from the old process are returned to PENDING. Each statement is bounded by `REFRESH_STATEMENT_TIMEOUT_MS` (default 300000) so a lock wait surfaces as a failed cycle rather than a silent stall. Idle-connection errors are logged as `refresh_pool_error`. Per-cycle HTTP volume stays bounded by `--max-retailers × --max-requests` (75 by default).

### macOS supervision with launchd

Templates live in `ops/launchd/`. Replace `__BACKEND_DIR__`, `__NODE__` and `__SOAK_OUT__`, copy the files to `~/Library/LaunchAgents/`, then run:

```sh
npm run build                                   # the agents run dist/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.pricelens.refresh-daemon.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.pricelens.freshness-soak.plist
launchctl print gui/$(id -u)/com.pricelens.refresh-daemon | grep -E 'state|pid|runs|last exit'
launchctl kickstart -k gui/$(id -u)/com.pricelens.refresh-daemon   # drain (SIGTERM) and restart, e.g. after a rebuild
launchctl bootout gui/$(id -u)/com.pricelens.refresh-daemon        # stop; in-flight work drains within ExitTimeOut (120 s)
```

launchd restarts the daemon after a crash or a nonzero exit, with at most one restart every 60 s. A drained SIGTERM exits 0 and the daemon stays stopped. Logs are written to `logs/refresh-daemon.{out,err}` and `logs/freshness-soak.{out,err}`, which are git-ignored. Each `refresh_cycle` line records `requestsSent`, `failedRequests`, `http304`, `priceHistoryWritten`, `unchangedSnapshotsSkipped`, `jobErrorCodes` (`FORBIDDEN`/`ANTI_BOT_BLOCKED` ≈ 403, `RATE_LIMITED` = 429), `rssMb` and the freshness snapshot. The soak agent runs under `caffeinate -i`, which prevents idle sleep. Closing the lid or a power loss still suspends both processes.

### 72-hour freshness soak

The soak sampler is read-only and runs as its own process beside the daemon:

```sh
nohup npm run soak:freshness -- --hours 72 --interval-minutes 15 > soak.log 2>&1 &
npm run soak:freshness -- --summarize .metrics/soak/freshness-<start>.jsonl
```

Pass `--daemon-log logs/refresh-daemon.out,logs/refresh-daemon.err` to add daemon activity since the previous sample. Each sample's `extended` field also records in-stock freshness, fresh matched in-stock listings, SQL-approximated comparable products and groups (at least two distinct retailers), the 25 stalest retailers, price-history growth and host load and memory. These diagnostics never affect the pass decision. Start the sampler after the daemon. Every daemon start it then observes counts as a restart.

It appends one snapshot per interval to `.metrics/soak/` (private, git-ignored) with US/USD 24-hour freshness, overdue retailers, expired leases and heartbeat age (time since the last finished scrape job). The run passes when the samples span at least 72 hours, every sample has at least 95% fresh coverage, no two consecutive samples show expired leases and the heartbeat age never exceeds `--heartbeat-limit-seconds` (default 3600).

A run passes only when every sample in it meets the thresholds. A soak that starts below 95% while freshness is still recovering therefore fails by design. In that case, start a fresh 72-hour run once freshness holds at 95% or above. Never summarize a hand-picked sub-window.

**Arming gate.** `--arm-at-pct 95 --arm-consecutive 3 --arm-max-hours 48` starts the official run automatically. The sampler first writes samples to `<out>.prearm.jsonl` until three consecutive samples are at or above 95%. The sample that completes the streak becomes the first sample of `<out>`, and the 72-hour window starts at its timestamp. The gate only decides when the run starts: every sample in `<out>` is still judged by the unchanged pass rules. If the sampler restarts while `<out>` already holds samples, it resumes that run with the original deadline and does not re-arm. If arming has not happened within `--arm-max-hours`, the sampler exits. The template `ops/launchd/com.pricelens.freshness-soak-clean.plist` runs this mode under launchd and logs to `logs/freshness-soak-clean.{out,err}`.

**Refresh pacing.** The daemon waits `--interval-seconds` (300) between cycles only when no due retailer was left unselected. While the queue holds more due retailers than `--max-retailers`, it waits `--backlog-interval-seconds` (default 60) instead. Each `refresh_cycle` line records `dueRetailers` and `selectedRetailers`. The load on any single retailer is unchanged: each visit is capped at `--max-requests` pages, and a partially refreshed retailer is not due again for 5 minutes.
