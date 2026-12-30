# Card pictures: sources, permission and coverage

Checked December 29, 2026 against the providers' own pages. This is a reading of published terms, not legal advice.

## Result
Only Magic pictures through Scryfall can be shown today: **89,908 of 131,000 products (68.6%)**. **None of the products with a store price** gets one, so the homepage and the default lists still show illustrations.

## Permission
A licence for card data (MIT at MTGJSON and TCGdex) says nothing about the pictures, which belong to the game's publisher.

| Source | Products it could picture | Permission for the picture | Used |
|---|---|---|---|
| Scryfall (Magic) | 104,481 exact; 89,908 after exclusions | Yes, with conditions: Wizards' Fan Content Policy and Scryfall's image rules | Yes |
| TCGdex (Pokémon) | 19,808 | None found. MIT covers the database only | No |
| Pokémon TCG API | 19,966 | None found. Closed to new accounts, ends March 1, 2027 | No |
| Scrydex, its successor | not measured | Says content stays its owners' property; from $29 a month | No |
| Wizards Play Network product shots | Magic sealed, not measured | Member stores only, not transferable | No |
| YGOPRODeck | 0 singles in our catalog | None from Konami found; linking to its files is forbidden | No |
| hololive, Union Arena | 121 and 3 singles | hololive excludes unchanged content; Union Arena's site forbids copying | No |
| Neopets, Haikyu!!, My Little Pony | 295, 290 and 191 singles | No policy found | No |

## Conditions for Magic
- The site stays free, without a paywall or forced sign-up. The notice in `config/image-sources.json` is on every page.
- Whole card only: no crop, cover, recolouring or watermark; no Wizards or Scryfall logos.
- Wizards can withdraw permission at any time. The policy also says it does not cover plain copying of its work. A search and price site around the pictures is our reading of "fan content", and the owner has to accept that risk.
- Left out: Universes Beyond, Godzilla and Secret Lair (14,001 cards, other companies' brands), 570 without a real picture, 7 without a certain match.

## How a picture is matched
Product number, MTGJSON card ID, Scryfall ID; then set, collector number and name must all agree. Anything else keeps its illustration. Store products have no confirmed printing and never get one.

## Loading and storage
- Browsers load WebP files from `cards.scryfall.io` (no rate limit on files; kept by the browser for a year) in 146, 488 or 672 pixels width, only when near the screen. A failed picture becomes the illustration. Visitors' browsers therefore contact Scryfall.
- We store only the match list: 1.8 MB. Own copies would take about 0.8, 5.4 and 8.2 GB for the three sizes, so there are none.

| Throttled phone, median of 5 | Without | With |
|---|---|---|
| Search: text visible / largest item, ms | 953 / 512 | 958 / 1,292 |
| Product: text visible / largest item, ms | 944 / 480 | 943 / 1,152 |
| Search / product page, KB | 220 / 211 | 690 / 353 |
| API answer, ms (uncompressed KB) | 26.1 (7.6) | 26.2 (14.9) |

API memory rose from about 70 to 85 MB in one reading. While the API sleeps, the saved copy shows illustrations.

## Switch on or off
`CARD_IMAGE_SOURCES=scryfall` on the API, and the `img-src` entry in `render.yaml`. Deleting the setting removes every picture.
