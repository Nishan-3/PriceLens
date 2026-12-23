# PriceLens frontend

React 19 + TypeScript (strict) + Vite, React Router, TanStack Query and CSS Modules with global design tokens. The UI reads the PriceLens API only. No frontend action triggers scraping.

## Install and run

```bash
cd frontend
npm install
npm run dev            # http://localhost:5173, proxies /api to http://127.0.0.1:4000
npm run dev:mock       # explicit mock data (yellow "Mock data mode" banner)
```

Start the API first (`cd backend && npm run build && npm start`; it listens on `PORT`, default 4000).

## Configuration

| Variable | Where | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | build time | API origin for production builds. Leave empty to serve the API from the same origin through a reverse proxy (recommended). |
| `VITE_USE_MOCKS` | build/dev time | `true` enables typed fixtures with a visible banner. Never set it in production. The app never falls back to mocks silently. |
| `VITE_DEV_API_TARGET` | dev only | Proxy target for `/api`, `/health` and `/ready` (default `http://127.0.0.1:4000`). |
| `VITE_DEV_PORT` | dev only | Dev server port (default 5173). |

`VITE_*` values are compiled into public JavaScript, so never put secrets in them. The API needs no credentials.

## Architecture

```
src/
  api/          client.ts (fetch, timeout, abort, Retry-After, ApiError), queries.ts (TanStack Query hooks,
                bounded retry policy), types.ts (API contracts), fixtures.ts + mock.ts (explicit mock mode/tests)
  lib/          searchState.ts (URL ⇄ filters, exact backend parameter names), comparison.ts (group rules),
                shipping.ts (shipping copy), history.ts (series/stats), money.ts (integer cents), format.ts
  components/   Layout (header nav, compact search, footer), SearchBox (combobox autocomplete), ProductCard,
                CardImage (real images + branded fallback), Pagination, States (loading/empty/error)
  pages/        HomePage, SearchPage (+ search/FilterPanel), CardPage (+ card/GroupPicker, LowestPricePanel,
                OffersTable, PriceHistoryChart), NotFoundPage, all lazy-loaded per route
  styles/       tokens.css (design tokens), global.css
```

Accuracy rules are enforced in `lib/` and covered by tests:

- **Comparisons:** backend comparison groups are never merged. A recommendation needs a fresh (≤ 24 h), item-eligible offer, and stale offers are listed separately. "Delivered" is claimed only when `comparisonBasis` is `DELIVERED`. "Compared across N retailers" appears only when N ≥ 2.
- **Shipping:** unknown, unsupported and minimum-not-met shipping are never shown as $0 or free. Estimates are labelled.
- **Price history:** the chart is filtered to the selected group (variant, currency, condition or grade). It shows actual observations only, with no interpolation, and labels its statistics as partial when not every page was loaded.
- **Outbound links:** retailer links are rendered only for valid `http(s)` URLs.

The full field mapping is in [docs/API_MAPPING.md](docs/API_MAPPING.md); decisions on unsupported features are in [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

## Tests

```bash
npm run typecheck
npm run lint
npm test                 # Vitest + React Testing Library
npx playwright install chromium   # once
npm run test:e2e         # Playwright (desktop + mobile) with axe WCAG 2.1 A/AA checks, mock mode
E2E_LIVE_BASE_URL=http://localhost:5173 npx playwright test --project=live   # read-only live smoke
npm run build
```

## Deployment notes

- Serve `dist/` as a static single-page app with a history fallback to `index.html`, so `/search` and `/cards/:id` deep links work.
- Proxy `/api` to the backend on the same origin, or set `VITE_API_BASE_URL` and the backend's `API_ALLOWED_ORIGINS` to the exact frontend origin.
- Cache `dist/assets/*` (content-hashed) long-term. Do not cache `index.html`.
- The API rate limit is 600 requests per minute per client. The UI debounces autocomplete, cancels superseded requests, caches responses for 60 s and does not refetch on window focus.
