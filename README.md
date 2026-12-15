# PriceLens

PriceLens compares offers for the same product variant by adding shipping to the item price. The demo uses five saved retailer pages for new black Sony WH-1000XM5 headphones.

## Current status

The [command-line demo](backend/src/scripts/demoComparison.ts) runs offline after installation. It reads [local HTML fixtures](backend/fixtures/) and uses sample prices. The separate [Express server](backend/src/server.ts) exposes only `GET /health`. Live retailer data and an HTTP comparison endpoint are proposed.

## Implemented features

- Extract JSON-LD from HTML and find Schema.org Product records.
- Normalize offers into a [validated listing](backend/src/schemas/productListingSchema.ts) with monetary amounts in integer cents.
- Rank new, in-stock USD offers with known shipping and a safe integer total. Preserve input order for ties and return every offer tied for the lowest total.
- Report all applicable reasons for excluding each offer. Unknown shipping never counts as free.

## Technology stack

| Purpose | Tools |
| --- | --- |
| Runtime and language | Node.js, TypeScript, ES modules |
| HTML parsing and validation | parse5, Zod |
| HTTP server and configuration | Express, dotenv |
| Scripts and tests | npm, tsx, Node.js strict assertions |

## Architecture

The demo checks that each fixture describes the expected variant. The [comparison service](backend/src/services/priceComparison.ts) assumes its inputs already refer to one variant.

```mermaid
flowchart TD
    A[Local HTML files] --> B[Extract JSON-LD]
    B --> C[Find products]
    C --> D[Normalize and validate listings]
    D --> E[Compare offers]
    E --> F[Rank by price plus shipping]
    E --> G[List exclusions and reasons]
    F --> H[Print demo results]
    G --> H
```

## Installation

Use Node.js with npm. The demo was tested with Node.js 22.12.0. From the repository root, install the locked dependencies and stay in `backend/` for the remaining commands.

```sh
cd backend
npm ci
```

## Running the demo

The demo runs without starting the server.

```sh
npm run demo
```

### Expected comparison results

**Driftwave Sound has the lowest eligible total at $295.00.** Baytone Audio ranks ahead of Aspen Dial because its free shipping offsets the higher item price.

| Rank | Retailer | Price | Shipping | Total |
| ---: | --- | ---: | ---: | ---: |
| 1 | Driftwave Sound | $290.00 | $5.00 | $295.00 |
| 2 | Baytone Audio | $305.00 | $0.00 | $305.00 |
| 3 | Aspen Dial | $299.00 | $15.00 | $314.00 |

| Excluded retailer | Price | Shipping | Reason |
| --- | ---: | ---: | --- |
| Alderwave Audio | $299.99 | Unknown | `UNKNOWN_SHIPPING` |
| Cedar Loop | $250.00 | $0.00 | `OUT_OF_STOCK` |

## Testing

Run these commands from `backend/`. The first checks types without emitting files. The second runs the extraction, product discovery, normalization and comparison scripts, then verifies the demo results.

```sh
npm run typecheck
npm test
```

## Project structure

```text
PriceLens/
├── README.md
└── backend/
    ├── fixtures/       Sample retailer pages
    ├── src/
    │   ├── extractors/  JSON-LD extraction and product discovery
    │   ├── normalizers/ Offer conversion
    │   ├── schemas/     Runtime validation
    │   ├── scripts/     Demo and tests
    │   ├── services/    Price comparison
    │   ├── types/       TypeScript listing definitions
    │   └── server.ts    Health endpoint
    ├── package.json
    ├── package-lock.json
    └── tsconfig.json
```

## Proposed roadmap

- Add retailer integrations to retrieve current offers.
- Match product variants across retailers before ranking offers.
- Expose ranked offers and exclusion reasons through an HTTP endpoint.
