# Hosted catalog: deployment

Live since Dec 28, 2026: https://pricelens-beta.onrender.com, API https://pricelens-beta-api.onrender.com.

| Part | Host | Free limits |
|---|---|---|
| Website | Render static site | Shares Render's free outbound allowance |
| API | Render free web service | 512 MB RAM; sleeps after 15 idle minutes; one measured wake-up took 13.8 s, Render says about 1 minute |
| Database | Prisma Postgres Free | 2 GB and 200,000 statements a month per workspace, PostgreSQL 17, no card |

## What it contains
- Every eligible product of the six stores in `publicRetailers` (`backend/config/compact-catalog-policy.json`), with prices. **No product is sold by two of these stores, so there are no comparisons**, and the site offers no comparison controls until there are. Store photos are not published.
- Magic cards and sealed products and Pokémon cards from MTGJSON and TCGdex (MIT License, `frontend/public/licenses.txt`): names, sets, numbers and rarity only. These cards carry no price, say so, and rank after every priced product.

About 131,000 products and 99 MB once the catalog of the evening of Dec 28, 2026 is uploaded.
- `frontend/public/saved/` is a copy of the same catalog. The website searches it in the browser while the API wakes up, then switches to live answers. Prices in it stop counting as current 24 hours after they were checked, so an old copy is safe. It is made with `npm run static:export` on the private computer, which also checks that it answers like the API.

## Homepage comparisons
- `summary.compare` holds up to 8 products, one per game in turn, with the lowest US dollar price of each store that had the same condition in stock when last seen. `summary.spreads` holds up to 6 with the largest difference: three or more stores, at least $5 apart, and no price far from the middle one. Both are empty while no two published stores sell the same product.
- A larger build stores `stock_rank` and names its candidates in `summary.data.stocked`. Smaller builds need neither.

## Main price
Tiles, the price sort and the headline lead with the lowest price in stock when last seen, and with a sold-out one only when no store had it. The table of past prices is ordered by amount, marks the lowest recorded price and gives every price its date.

## How search answers
- **Order:** whole-word matches first, then priced products, then the closest name. `charizard 4/102` finds that card before longer numbers.
- **Typing mistakes:** when nothing matches, the closest known name (one letter off, two for longer names) is searched instead, and the page says so. Finding it costs no database statement.
- **Memory:** finished answers are kept 10 minutes (at most 2,000, or 32 million characters), and identical requests that overlap share one search.
- **Variants:** offers are grouped only with the same condition, grade, finish, language, edition and artwork. Unclear matches are not compared.
- The saved copy follows the same rules in `frontend/src/lib/savedCatalog.ts`. Change both together.

## Release
1. Push to `deploy/hosted-beta` and wait for CI. Render applies changed settings in `render.yaml` by itself, and a changed API setting restarts the API on the new code. **Other code changes wait for a manual deploy**: in Render, open each service, then Manual Deploy > Deploy latest commit.
2. Upload data only after the API runs the new code. An API that does not know a store in the database refuses to serve it.

## Set up
Both accounts are free. If either asks for a card, stop.

**1. Prisma Postgres**
1. Create a workspace on the Free plan and one database in it, region `us-east-1` (next to Render's Virginia region; it cannot be changed later). Put nothing else in the workspace: the limits are shared.
2. Copy the **direct** connection string (`db.prisma.io`, `sslmode=require`), not the pooled one.
3. On the private computer, put it in `backend/.env.prisma`, then `chmod 600` that file:
   ```
   CATALOG_ADMIN_DATABASE_URL=postgres://...@db.prisma.io:5432/postgres?sslmode=require
   ```
4. There, run `npm run compact:publish` to check the local copy, then `npm run compact:publish -- --upload`.

**2. Render**
1. New > Blueprint > this repository > branch `deploy/hosted-beta`. It lists two free services. Turn the Blueprint's auto sync off.
2. Create a second credential for the database in Prisma and paste its direct connection string as `DATABASE_URL`, so it can be revoked on its own.
3. Apply. If Render gave a host another name, change `API_ALLOWED_ORIGINS`, `VITE_API_BASE_URL` and the Content-Security-Policy in `render.yaml`, push, and sync the Blueprint by hand.
4. Run `npm run hosted:check -- <API URL> <website URL>`. All checks must pass before the link is shared.
   - "Rate limit counts each visitor once" fails and the counts jump between several values: visitors are grouped under proxy addresses; raise `TRUST_PROXY_HOPS` by 1.
   - It fails and requests with an invented address start again at the full allowance: lower it by 1.

## Read-only access
Prisma has no read-only logins, so the API's password could change data if it leaked. Safeguards:
- each database session is set to read-only before its first use;
- only GET catalog routes exist, and every value is a bound parameter;
- the API refuses to serve a database that holds a store outside `publicRetailers`, or any store photo;
- the database holds only published data, and the private computer can replace it in seconds.

## Statement limit
At 200,000 statements in a month Prisma stops the database until the next month (one 24-hour grace period). The API therefore answers repeated requests from memory for 10 minutes and spreads 180,000 statements over the month, about 246 an hour plus a reserve of 3,000. When that is used up, new searches return "busy" (503) while cached pages keep working. The count restarts when the API restarts, so also watch Prisma's dashboard.

## What visitors see first
- Browsing opens on products with a store price (`minStores=1`); "Full catalog" (`view=all`) shows everything. A typed search always looks at everything, with priced products first.
- The homepage rows come from `shop` in `/api/catalog/summary`: two extra statements at most every 15 minutes. They leave out products the store showed as sold out.
- `printing` filters by foil, borderless, extended art, showcase, full art, serialized or promo. Foil is read from the store's title. An older API answers 400 to this filter, so deploy the API before the website.
- **Pictures (off by default):** `CARD_IMAGE_SOURCES=scryfall` on the API adds `image` to Magic cards: addresses at Scryfall in three sizes, plus the credit. Which sources may be used, why and under which conditions is in `backend/config/image-sources.json`; the API refuses any other. Nothing is copied: visitors' browsers load the files from `cards.scryfall.io`. `config/images/scryfall.bin` holds the matches and is rebuilt with `src/scripts/buildImageIndex.ts` after the card list changes. To remove all pictures at once, delete the setting and restart the API. `CARD_IMAGE_INDEX_DIR` points a private catalog with other product ids to its own index.
- No product photos are published, because no source has clearly given permission. `ProductArt.tsx` draws a PriceLens illustration from the game, number and product type. To use permitted photos later, fill `imageUrl`, change the Content-Security-Policy in `render.yaml` and the photo check in the API.

## What a list says about stock
A tile says "In stock" only for an offer checked in the last 24 hours. Any other price is dated and in the past tense: "Was in stock", "Sold out" or, when the store did not say, "Seen". The API reads this from the offers it already stores (`price.stock`), at no extra statement.

## Prices expire after 24 hours
Only prices checked in the last 24 hours count as in stock. Older ones stay visible with their date. Publish again after each daily store check. The upload is one transaction, so visitors keep the previous catalog until it succeeds, and the running API picks up the new one by itself (within about 15 minutes).

## Undo
- Take the site down: suspend both services in Render.
- Bad data: fix the local copy and upload again.
- Leaked password: revoke that credential in Prisma and update `DATABASE_URL` in Render.
