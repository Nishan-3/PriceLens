# PriceLens frontend: API mapping

Every UI element maps to a documented backend field ([backend/docs/API.md](../../backend/docs/API.md), [FRONTEND_HANDOFF.md](../../backend/docs/FRONTEND_HANDOFF.md)). Status values:

- **S** (supported): the field is rendered directly.
- **D** (derivable): computed client-side from documented fields, without inventing data.
- **M** (missing): omitted from the UI.

All IDs stay strings. All money stays integer cents until it is formatted with `Intl.NumberFormat` in the returned currency.

## Global

| UI | Endpoint / field | Status |
|---|---|---|
| Nav: TCG, Sports, Non-Sports | `GET /api/cards?domain=TCG\|SPORTS\|NON_SPORTS` | S |
| Nav: Sealed | `GET /api/cards?category=SEALED` (independent of domain; can be combined) | S |
| Compact header search | `GET /api/cards/suggestions` → `/search?q=` | S |
| Mock-mode banner | `VITE_USE_MOCKS=true` only | n/a |

## Autocomplete (`GET /api/cards/suggestions?q=&limit=8`)

| UI | Field | Status |
|---|---|---|
| Suggestion text | `suggestions[].text` | S |
| Game label | `suggestions[].game` | S |
| Matching item count ("67 items") | `suggestions[].itemCount` | S |
| "Did you mean" | `didYouMean` | S |
| Select suggestion | navigates to `/search?q=<text>&game=<game>`. Not to `sampleProductId`, which is one example item, not a unique printing | D |
| Set, number, image, price in suggestions | not returned | M (omitted) |

## Search results (`GET /api/cards`)

| UI | Parameter / field | Status |
|---|---|---|
| Query | `q` | S |
| Domain | `domain` (single value) | S |
| Game | `game` (single value). Options come from `GET /api/cards/stats` → `games[]` with real item counts per game | S |
| Singles / Sealed | `category=SINGLE\|SEALED` | S |
| Set | `set` (free text, single) | S |
| Condition | `condition` (`NM LP MP HP DMG SEALED UNKNOWN`, single) | S |
| Edition / Language / Finish | `edition`, `language`, `finish` (free text, single) | S |
| Grading | `isGraded` (true/false), `gradingCompany` (enum), `grade` (text) | S |
| Price range | `minPriceCents`, `maxPriceCents` (dollar inputs converted to integer cents) | S |
| Availability | `inStockOnly=true` | S |
| Sort | `sort` (`relevance` only with `q`; `available_first` default without `q`; `price_asc`, `price_desc`, `name_asc`, `name_desc`, `offers_desc`, `newest`) | S |
| Pagination | `page`, `limit`; `pagination.total/totalPages` | S |
| Card image | `imageUrl` (fallback when null or broken) | S |
| Name, game, set, collector number, rarity, edition | same-named fields | S |
| "From $X" | `lowestInStockPriceCents` + `lowestInStockCurrency`: the lowest fresh (≤24 h), in-stock item price across all variants and conditions. Labelled "lowest in-stock item price, any condition" | S |
| "In stock at N retailers" | `retailerCount` (distinct retailers with a fresh, priced, in-stock offer) | S |
| Facet counts per filter value | not returned | M (omitted) |
| Multi-select filters | API accepts one value | M (single-select controls) |
| "Recently checked" sort or section | not documented | M (omitted) |

## Card detail (`GET /api/cards/:id`, `/variants`, `/offers`)

| UI | Field | Status |
|---|---|---|
| Identity block | `name`, `game`, `setName`, `setCode`, `collectorNumber`, `rarity`, `edition`, `artworkVariant`, `isPromo`; sports fields when present | S |
| Image | `imageUrl`, else the selected variant's `imageUrl`, else a fallback | S |
| Variant selector | `groups[].compatibility` tuples (variantId, language, finish, edition, artworkVariant, series, rarity, currency), de-duplicated | D |
| Condition / grade selector | `compatibility.condition` / `gradingCompany` + `grade` of the groups within the selected variant | D |
| Lowest price panel | one group only. Basis `DELIVERED`: min `deliveredPriceCents` over fresh offers eligible for delivered comparison. Basis `ITEM`: min `itemPriceCents` over fresh, item-eligible offers. Basis `NONE`: no recommendation | D |
| "Compared across N retailers" | only when the group's distinct eligible fresh retailers ≥ 2 (and `summary.retailerCount ≥ 2`) | D |
| Comparison table | `groups[i].offers` in backend order | S |
| Shipping cell | `shippingBasis` + `shippingCents` / `estimatedShippingCents` / `deliveredPriceCents` / `estimatedDeliveredPriceCents` | S |
| Availability | `inStock`, `availableQuantity` | S |
| Last checked | `freshness.lastCheckedAt`, `freshness.isFresh` | S |
| Buy link | `productUrl`, rendered only if it parses as http(s) | D |
| Excluded / stale offers | `groups[i].excludedOffers[].eligibility.exclusionReasons` | S |
| Shipping policy source | `shippingPolicySourceUrl`, `shippingPolicyVerifiedAt` | S |

## Price history (`GET /api/cards/:id/price-history`)

| UI | Field | Status |
|---|---|---|
| Series | `observations[]` filtered to the selected group's `variantId` and `currency` (server) and condition or grade (client). One line per retailer listing | D |
| Range buttons | `from` (7 d / 30 d / 90 d / all); `sort=observed_asc` | S |
| Low / high / latest | computed from the filtered, loaded observations. Labelled complete only if every page in the range was loaded; otherwise "based on the latest N observations" | D |
| Server `summary.historicalMin/Max` | not used for the chart, because it can mix conditions within a variant | M |
| Interpolation or smoothing | never | n/a |

## Home

| UI | Source | Status |
|---|---|---|
| Shop-by-game tiles | `GET /api/cards/stats` → `games[]` (TCG, by item count) | S |
| Widely stocked cards | `GET /api/cards?inStockOnly=true&sort=offers_desc&limit=8` | S |
| Recently price-checked cards | no documented endpoint or sort | M (omitted) |
| Catalog counts | from `/stats` only, never hard-coded | S |
