# Frontend handoff: PriceLens card API

This is a short guide for building the UI. The full contracts (TypeScript shapes, every parameter) are in [API.md](API.md). This page lists the rules the UI must follow. The backend is read-only from the frontend's point of view: no endpoint triggers scraping.

## Endpoints

| Purpose | Request | Notes |
|---|---|---|
| Search and browse | `GET /api/cards` | Filters below; `page` + `limit` (1–100, default 20); response `{ success, data: CardSummary[], pagination: { page, limit, total, totalPages } }` |
| Autocomplete | `GET /api/cards/suggestions?q=&limit=8` | Returns `query`, `normalizedQuery`, `didYouMean`, `suggestions`. Drop responses for superseded keystrokes |
| Card detail | `GET /api/cards/:id` | Metadata, variants, offer summary by currency |
| Variants | `GET /api/cards/:id/variants` | `language`, `finish`, `inStockOnly`, `sort` |
| Price comparison | `GET /api/cards/:id/offers` | Returns `{ card, freshnessPolicyHours, summary, groups[] }` |
| Price history | `GET /api/cards/:id/price-history` | Returns `{ card, summary, observations[] }`; `from`/`to` ISO-8601 with offset |
| Catalog stats | `GET /api/cards/stats?market=US` | Counts only; not a comparison metric |
| Liveness / readiness | `GET /health`, `GET /ready` | `/ready` returns 503 when the database is unavailable |

## Search filters

`q`, `market` (`US` default, or `ALL`), `domain`, `game`, `franchise`, `category` (`SINGLE`/`SEALED`), `set`, `collectorNumber`, `rarity`, `edition`, `condition`, `language`, `finish`, `isGraded`, `gradingCompany`, `grade`, `retailer`, `inStockOnly`, `minPriceCents`, `maxPriceCents`, `currency`, `isPromo`, `sort`.

- Unknown parameters return `400`, so the UI should not send arbitrary query keys.
- Without `q`, the default sort is `available_first`.

## Data rules

- IDs (product, variant, listing, retailer) are **strings**; never parse them as numbers (they are 64-bit).
- Money is **integer cents** or `null`. Format with the returned currency, and never assume USD under `market=ALL`.
- `null` means unknown or unavailable. Never render it as `0` or "Free".

## Comparison rules

- Only show a "cheapest" recommendation from `groups[].offers` where `eligibility.eligibleForItemComparison` is true and `freshness.isFresh` is true.
- Show a cross-retailer comparison only when `group.summary.retailerCount >= 2`.
- Groups are strict: the same printing, variant, condition (or grader and grade) and currency. Do not merge groups in the UI.
- Use `includeIneligible=false&includeUnavailable=false` for a compact view. `excludedOffers[].exclusionReasons` explains every exclusion, and can feed a "why not shown" tooltip.

## Shipping and delivered price (must not be overstated)

- `itemPriceCents` and `deliveredPriceCents` are separate. `deliveredPriceCents` is exact and present only when shipping is known.
- Unknown shipping (`shippingStatus: "UNKNOWN"`, `shippingCents: null`) produces `deliveredPriceCents: null`, and that offer is not in `deliveredOffers`.
- `comparisonBasis: "DELIVERED"` appears only when **every** comparable offer in the group has known shipping. Otherwise it is `"ITEM"`. Label the cheapest price accordingly: "lowest item price" vs "lowest delivered price". **Do not claim "cheapest delivered" when the basis is `ITEM`.**
- `estimatedDeliveredPriceCents` (`shippingBasis: "ESTIMATED"`) must be labelled as an estimate.
- `UNKNOWN`, `UNSUPPORTED` and `MINIMUM_NOT_MET` each need their own message. Checkout always determines the final amount.

## Freshness indicators

- The policy is 24 hours (`freshnessPolicyHours`). Each offer carries `freshness` (`isFresh`, last checked time). Show "checked N h ago". Stale offers are listed as excluded, never recommended.
- Search `inStockOnly=true` and price sorts use only offers checked within 24 hours.

## Errors and limits

| Status | Meaning | UI action |
|---|---|---|
| 400 | Invalid input (`{ success: false, message }`) | Show a validation message; fix the request |
| 404 | Card not found in the requested market | Empty state |
| 413 | Body over 100 KiB | Not expected for GET requests |
| 429 | Rate limited (default 600 requests per minute per client) | Wait `Retry-After` seconds; do not hammer |
| 500 / 503 | Server error / database unavailable | Retry with backoff; show a degraded state |

## Deployment notes for the frontend

- CORS: serve through a same-origin proxy, or set `API_ALLOWED_ORIGINS` to the exact frontend origins. Credentials are not supported.
- Typical sequential latency under live ingestion (4.1M listings): detail, offers and history under 10 ms; name search about 30 ms; filtered price-sorted search about 150–180 ms; deep pages about 100–200 ms. At 8 concurrent clients the p95 is 335–624 ms. Debounce typing (suggestions) and avoid firing a price-sorted search on every keystroke.
