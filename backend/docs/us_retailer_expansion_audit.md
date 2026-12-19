# PriceLens US retailer expansion audit

Run date 2026-12-17. The [NotebookLM export](trading_card_retailer_sites.md) contained 88,215 bytes and 320 lines. The consolidated table supplied 218 numbered rows and 218 distinct normalized hostnames. The earlier 30-row table and the separate marketplace table were excluded. The [existing 142-retailer directory](retailer_source.md) was used as the audited baseline.

## Candidate dispositions

| Disposition | Candidates |
| --- | ---: |
| Registered | 41 |
| Existing retailer | 5 |
| Same retailer as another candidate | 2 |
| Access restricted | 7 |
| US location unverified | 82 |
| Ineligible | 46 |
| Catalog unverified | 35 |

The first pass used public storefront pages, public Shopify shop metadata and first-party postal addresses. Published location pages resolved selected address and domain discrepancies. A US shipping destination or USD price alone did not establish retailer location. The source homepage, canonical hostname, normalized slug, verified store aliases and available Shopify shop identifiers were checked for duplicates. Trading Card Market's Arnold location was consolidated with its primary store. The Arizona Sports Cards domain redirected to the Monmouth Cards storefront and was counted with Monmouth. Retailers without an independent usable card catalog, including marketplace-only sellers and accessories-only stores, were skipped.

The first pass used 533 HTTP requests. The catalog preview sent 406 requests for 81 stores, followed by 25 requests for seven narrower catalog checks. An inaccessible site or an unresolved location remains eligible for later review if first-party evidence becomes available. A catalog preview verifies the sampled feed only.

## Registry and backup

The [verified retailer batch](retailer_us_verified.md) is compatible with the existing directory importer. It includes the original candidate row number, canonical URLs, verified US location and supporting source. PostgreSQL stores the verification method and timestamp. Existing registry entries were compared with the 142-entry baseline before the merged snapshot was published.

The custom-format database backup was taken before any expansion writes. Its archive listing was readable, and a full restore into a temporary local database matched all baseline inventory, scrape-job and integrity counts. The temporary database was dropped after verification.

- Archive `backend/backups/pricelens_pre_us_expansion_20261217T195436828Z.dump`
- Size 40,185,432 bytes
- SHA-256 `0cc750a9c2e7949b72f9a6c55711a680b6f2b62619dcd63cc4406c779d39ffc2`

## Controlled ingestion

The runner was configured for one adapter batch per approved store and a page size of 20 products. Sitemap adapters could fetch several documents to assemble that batch. One product can produce several variant offers. The four-store canary preceded batches of at most eight stores, with up to four concurrent stores and one request at a time per host. The runner respected robots and endpoint restrictions. It used a 500-request cap. The resumed run sent 87 requests, all successful, after recovering the first canary. A logging error followed the first canary write. The completed result was recovered from its PostgreSQL checkpoint before the other stores ran.

Stores with persisted listings 41 of 41. Checkpoints by status CAPPED 35, EXHAUSTED 6. A capped checkpoint represents a partial catalog.

| Inventory / quality measure | Before | After | Change |
| --- | ---: | ---: | ---: |
| Registered retailers | 142 | 183 | +41 |
| Verified US retailers | 57 | 98 | +41 |
| Retailers with stored card listings | 78 | 119 | +41 |
| US retailers with stored card listings | 55 | 96 | +41 |
| Canonical card items | 32,513 | 32,557 | +44 |
| Canonical card variants | 47,210 | 47,260 | +50 |
| Stored card listings | 513,315 | 514,734 | +1,419 |
| Active in-stock listings | 76,431 | 76,877 | +446 |
| Active matched listings | 316,382 | 317,035 | +653 |
| Active pending listings | 172,091 | 172,584 | +493 |
| Inactive listings | 24,842 | 25,115 | +273 |
| Price observations | 513,743 | 515,162 | +1,419 |
| Scrape jobs | 666 | 707 | +41 |
| Catalog checkpoints | 88 | 129 | +41 |
| Duplicate retailer offer-key groups | 0 | 0 | 0 |
| Listings without a retailer | 0 | 0 | 0 |
| Non-null listing variants without a variant record | 0 | 0 | 0 |

All approved rows were active and recorded as US with country verification evidence. The final readback found zero duplicate offer-key groups and zero orphan listing or variant references. Active matched offers for the new retailers were checked for positive USD prices, linked variants, price observations and selected non-card title patterns. There were no violations in those checks.

## Regression testing

Passed `typecheck`, `test`, `test:tcg`, `test:repo:retailers`, `test:tcg:db`, `test:tcg:comparison`, `test:api:cards` and `test:scheduler`. The PostgreSQL suites used disposable schemas. The existing engineering metrics document was not regenerated. No commit or push was made.

## Candidate-level results

| Source row | Retailer | Domain | Disposition | Result and evidence |
| ---: | --- | --- | --- | --- |
| 1 | Steel City Collectibles | steelcitycollectibles.com | Access restricted | Storefront returned an anti-bot restriction. [White Oak, PA 15131](https://www.steelcitycollectibles.com/retail-locations) |
| 2 | Dave & Adam's Card World | dacardworld.com | Access restricted | Storefront returned an anti-bot restriction. [Williamsville, NY 14221](https://www.dacardworld.com/retail-stores) |
| 3 | Blowout Cards | blowoutcards.com | US location unverified | Could not verify the supplied storefront. FORBIDDEN |
| 4 | COMC (Check Out My Cards) | comc.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 5 | Topps Direct (Fanatics) | topps.com | US location unverified | Could not verify the supplied storefront. ANTI_BOT_BLOCKED |
| 6 | CardsHQ | cardshq.com | Registered | 20 stored, 2 actively matched, 7 available, CAPPED. [Atlanta, Georgia](https://cardshq.com/meta.json) |
| 7 | BuySportsCards (BSC) | buysportscards.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 8 | SportsCards.com | sportscards.com | Registered | 24 stored, 0 actively matched, 4 available, CAPPED. [Phoenix, Arizona](https://sportscards.com/meta.json) |
| 9 | TCGplayer | tcgplayer.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 10 | Midwest Cards | midwestcards.com | Existing retailer | midwest-cards |
| 11 | CardVault by Tom Brady | cardvaultbytombrady.com | Registered | 20 stored, 0 actively matched, 9 available, CAPPED. [Boston, Massachusetts](https://cardvaultbytombrady.com/meta.json) |
| 12 | Go Sports Cards | gosportscards.com | Registered | 20 stored, 0 actively matched, 14 available, CAPPED. [Downingtown, Pennsylvania](https://www.gosportscards.com/meta.json) |
| 13 | Fanatics Collect | fanaticscollect.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 14 | Mojo Breaks / Mojobreak Shop | mojobreakshop.com | Registered | 11 stored, 0 actively matched, 9 available, EXHAUSTED. [Santa Clara, California](https://mojobreakshop.com/meta.json) |
| 15 | Strictly Mint Card Co. | strictlymint.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 16 | Fritsch Cards | fritschcards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Stevens Point WI 54481](https://fritschcards.com/) |
| 17 | HotCardboard | hotcardboard.com | Registered | 10 stored, 0 actively matched, 10 available, EXHAUSTED. [Fargo, North Dakota](https://www.hotcardboard.com/meta.json) |
| 18 | Cajun Breaker Sports Cards | cajunbreaker.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Youngsville, LA 70592](https://cajunbreaker.com/) |
| 19 | MyTradingCards.com | mytradingcards.com | Ineligible | Custom-printing service |
| 20 | Leaf Trading Cards Direct | leaftradingcards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [The Colony TX 75056](https://www.leaftradingcards.com/) |
| 21 | NCASE Cards | ncasecards.com | Ineligible | Custom card production |
| 22 | CollectibleXchange | collectiblexchange.com | Catalog unverified | A focused sample returned signed sports equipment, with no confirmed card offers. [Irvington, New York](https://collectiblexchange.com/meta.json) |
| 23 | RL Sports Cards | rlsportscards.com | Registered | 16 stored, 0 actively matched, 13 available, EXHAUSTED. [Fullerton, California](https://rlsportscards.com/meta.json) |
| 24 | PC Sports Cards | pcsportscards.com | Ineligible | Grading and consignment service. [Westbury NY 11590](https://pcsportscards.com/) |
| 25 | Dan's Sports Cards & Games | danscardz.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Jacksonville FL 32205](https://www.danscardz.com/) |
| 26 | Trademark Sports Cards | trademarksportscards.com | Registered | 21 stored, 0 actively matched, 16 available, CAPPED. [Killeen, Texas](https://trademarksportscards.com/meta.json) |
| 27 | Trading Card Solutions | tradingcardsolutions.com | Ineligible | Card accessories and dispensing equipment. [Royse City, Texas](https://tradingcardsolutions.com/meta.json) |
| 28 | Cardboard Legacy | cardboardlegacy.com | Catalog unverified | Detected WOOCOMMERCE storefront (https://cardboardlegacy.com/) — requires dedicated adapter. [Oshkosh, WI 54902](https://cardboardlegacy.com/) |
| 29 | Supreme Sports Cards | supremesportscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 30 | Monmouth Cards | monmouthcards.com | Registered | 20 stored, 0 actively matched, 19 available, CAPPED. [Perth Amboy, New Jersey](https://monmouthcards.com/meta.json) |
| 31 | Grandad's Cards | grandadscards.shop | Registered | 20 stored, 19 actively matched, 17 available, CAPPED. [Lexington, Kentucky](https://grandadscards.shop/meta.json) |
| 32 | Sportsamerica Sports Cards | sportsamericasportscards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Mechanicsburg , PA 17050](https://sportsamericasportscards.com/) |
| 33 | Gameday Sports Cards | gamedaylr.com | Registered | 20 stored, 0 actively matched, 20 available, CAPPED. [Little Rock, Arkansas](https://www.gamedaylr.com/meta.json) |
| 34 | Liquid Sports Cards | homebasecardshop.com | Catalog unverified | The root feed mixes break spots with card inventory. Tested category feeds yielded no eligible sample. [Sharonville, OH](https://homebasecardshop.com/pages/contact) |
| 35 | PVB Cards and Comics | pvbcardsandcomics.com | Registered | 1 stored, 0 actively matched, 0 available, CAPPED. [Ponte Vedra Beach Fl 32082](https://pvbcardsandcomics.com/) |
| 36 | Kryptonite Kollectibles | kryptonitekollectibles.com | Registered | 20 stored, 2 actively matched, 13 available, CAPPED. [Janesville, Wisconsin](https://kryptonitekollectibles.com/meta.json) |
| 37 | Collectible Tags | collectibletagsshop.com | Catalog unverified | No confirmed card offers in the sampled Shopify feed. [Manchester, New Hampshire](https://collectibletagsshop.com/meta.json) |
| 38 | Poke-Collect | poke-collect.com | Registered | 20 stored, 8 actively matched, 20 available, CAPPED. [Madison, Alabama](https://poke-collect.com/meta.json) |
| 39 | Card Pop Route 30 & Jefferson | cardpop.com | Registered | 20 stored, 0 actively matched, 0 available, CAPPED. [Joliet, Illinois](https://cardpop.com/meta.json) |
| 40 | King Kong Comics and Games | kingkongcomicsandgames.company.site | US location unverified | No first-party US location evidence found |
| 41 | GEEK'd Orlando | geekdorlando.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Orlando, FL 32828](https://geekdorlando.com/) |
| 42 | The Happy Skeleton | thehappyskeleton.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Longwood FL 32750-3068](https://www.thehappyskeleton.com/) |
| 43 | Big Nate's Trading Cards | visitgigharbor.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 44 | T2 Trading Cards & Collectibles | t2tcgshop.com | Catalog unverified | Detected UNKNOWN storefront (https://t2tcgshop.com/) — requires dedicated adapter. [Tigard OR 97223](https://t2tcgshop.com/) |
| 45 | AZ Sports Cards | azsportscards.com | Same retailer as another candidate | Redirects to Monmouth Cards (#30) |
| 46 | Packsmith (1Stop Card Shop) | 1stopcardshopandgames.com | Catalog unverified | Detected UNKNOWN storefront (https://1stopcardshopandgames.com/) — requires dedicated adapter. [Lake Oswego, Oregon 97035](https://1stopcardshopandgames.com/) |
| 47 | The Bullpen 2.0 | bullpensportscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 48 | Jaspy's Hobbyland | jaspyshobbyland.com | US location unverified | Could not verify the supplied storefront. TIMEOUT |
| 49 | Lucky 7 Cards & Collectibles | lucky7cardshop.com | US location unverified | No first-party US location evidence found. NOT_FOUND |
| 50 | TCG Stadium | tcg-stadium.com | Registered | 20 stored, 0 actively matched, 6 available, CAPPED. [Nashville, Tennessee](https://tcg-stadium.com/meta.json) |
| 51 | The Vault & Co. | callthevault.com | Ineligible | The sampled WooCommerce catalog returned collectible coins. [St. Augustine FL 32084](https://callthevault.com/) |
| 52 | Card Gorilla | cardgorilla.com | Registered | 2 stored, 0 actively matched, 1 available, EXHAUSTED. [Groveland, Florida](https://cardgorilla.com/meta.json) |
| 53 | The Sports Card Vault | thesportscardvault.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Coral Springs, FL 33065](https://thesportscardvault.com/) |
| 54 | Replay Sports Cards | replaysportscards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Charlotte, NC 28203](https://www.replaysportscards.com/nc-charlotte) |
| 55 | Trading Card Market | tradingcardmarket.com | Registered | 20 stored, 0 actively matched, 11 available, CAPPED. [Manchester, Missouri](https://tradingcardmarket.com/meta.json) |
| 56 | State Line Sports Cards | statelinesportscards.com | US location unverified | No first-party US location evidence found |
| 57 | Kingslayer Games | kingslayergames.com | Catalog unverified | Detected TCGPLAYER_PRO storefront (https://www.kingslayergames.com/singles/pokemon-singles/) — requires dedicated adapter. [Fountain Valley, CA 92708](https://www.kingslayergames.com/service/store-locations/) |
| 58 | Main Street Cards | mainstreetcards.com | US location unverified | No first-party US location evidence found. NOT_FOUND |
| 59 | Hidden Gems Card Shop | hiddengemscardshop.com | Registered | 20 stored, 0 actively matched, 11 available, CAPPED. [Shelby Twp, Michigan](https://www.hiddengemscardshop.com/meta.json) |
| 60 | AtlantaTCG | atlantatcg.com | Existing retailer | atlantatcg |
| 61 | Bull City Slabs | bullcityslabs.com | Ineligible | Grading and consignment service, no identified direct card catalog. [Durham, NC 27713](https://www.bullcityslabs.com/) |
| 62 | Burbank Sportscards | burbankcards.com | Registered | 34 stored, 4 actively matched, 23 available, CAPPED. [Burbank, California](https://burbankcards.com/meta.json) |
| 63 | American Legends | americanlegends.com | US location unverified | No first-party US location evidence found |
| 64 | Hall of Fame Cards & Collectibles | hofcards.com | US location unverified | Could not verify the supplied storefront. ROBOTS_DISALLOWED |
| 65 | Dugout Dreams | dugoutdreamsct.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 66 | RBICRU7 | rbicru7.com | Registered | 20 stored, 0 actively matched, 20 available, CAPPED. [O'Fallon, Missouri](https://rbicru7.com/meta.json) |
| 67 | FP Trading Cards | fptradingcards.com | US location unverified | Possible address needs identity/location review |
| 68 | Tradewinds TCGs | tradewindstcg.com | US location unverified | Could not verify the supplied storefront. DISALLOWED_HOST |
| 69 | Darkside Sales | darksidesales.com | US location unverified | No first-party US location evidence found |
| 70 | Grade Plus Trade | gradeplustrade.com | Registered | 20 stored, 0 actively matched, 0 available, CAPPED. [Naperville, Illinois](https://gradeplustrade.com/meta.json) |
| 71 | Cardquest | cardquest.com | Ineligible | Domain is an access-control supplier |
| 72 | The Card House | cardhouse.com | Ineligible | Domain is unrelated to the named retailer |
| 73 | Round Table Games | roundtablegames.com | Ineligible | Redirects to a domain-sales site |
| 74 | Oinkers Island | oinkersisland.com | Catalog unverified | Detected UNKNOWN storefront (https://oinkersisland.com/) — requires dedicated adapter. [Broken Arrow, OK 74012](https://oinkersisland.com/) |
| 75 | Trading Card Market - Arnold | tradingcardmarketarnold.com | Same retailer as another candidate | Trading Card Market (#55) lists Arnold as its second location on the same retail site |
| 76 | Mountaintop Games | mountaintopgames.com | Access restricted | ROBOTS_DISALLOWED: Disallowed by robots.txt: /products.json. [Spruce Pine AL 35585](https://mountaintopgames.com/) |
| 77 | The Hobby Hub | thehobbyhub.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 78 | Minted TCG | mintedtcg.com | Registered | 20 stored, 1 actively matched, 14 available, CAPPED. [Dacula, Georgia](https://www.mintedtcg.com/meta.json) |
| 79 | XPstore | xpstore.com | Ineligible | Redirects to a domain-sales site |
| 80 | Next Level Games | nextlevelgames.store | Catalog unverified | Detected UNKNOWN storefront (https://www.nextlevelgames.store/) — requires dedicated adapter. [Muncie, IN](https://www.nextlevelgames.store/) |
| 81 | The TCG Dojo | tcgdojo.com | US location unverified | Could not verify the supplied storefront. ROBOTS_DISALLOWED |
| 82 | Showtime Cards And Games | showtimecards.com | Registered | 1 stored, 0 actively matched, 1 available, CAPPED. [Tucson AZ 85712](https://www.showtimecards.com/) |
| 83 | Kingdom Cards | kingdomcards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 84 | Top Deck Keep Warehouse | topdeckkeep.com | US location unverified | Could not verify the supplied storefront. TIMEOUT |
| 85 | KCS Nerd Shack | kcsnerdshack.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Yuma AZ 85365](https://www.kcsnerdshack.com/) |
| 86 | BOSCO'S Comics Cards & Games | boscos.com | Catalog unverified | Detected WOOCOMMERCE storefront (https://boscos.com/) — requires dedicated adapter. [Anchorage, Alaska 99503](https://boscos.com/) |
| 87 | Murph's Trading Cards & Collectibles | murphscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 88 | NWA Sports Cards | nwasportscards.com | Registered | 20 stored, 0 actively matched, 0 available, CAPPED. [Bentonville, Arkansas](https://nwasportscards.com/meta.json) |
| 89 | Cards in the Land | cardsintheland.com | Registered | 20 stored, 0 actively matched, 17 available, CAPPED. [Chagrin Falls, Ohio](https://cardsintheland.com/meta.json) |
| 90 | Collector's Connection | collectorsconnection.com | US location unverified | Could not verify the supplied storefront. ROBOTS_DISALLOWED |
| 91 | Legacy Comics and Cards | legacycomics.com | Catalog unverified | Request timed out after 9000 ms. [Glendale, CA 91203](https://legacycomics.com/about/) |
| 92 | Baseball 17 | baseball17.com | US location unverified | No first-party US location evidence found |
| 93 | T206 Cards | t206cards.com | US location unverified | Could not verify the supplied storefront. ANTI_BOT_BLOCKED |
| 94 | Chris's Cards & Comics | chrisscards.com | Ineligible | Shopify storefront displays an opening-soon screen and the location does not match the named shop. [Charlotte, North Carolina](https://chrisscards.com/meta.json) |
| 95 | Carter's Cards | carterscards.com | US location unverified | No first-party US location evidence found |
| 96 | Ryno's Sports Cards | rynosportscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 97 | Impact Sports Cards & Collectibles | impactsportscards.com | Registered | 20 stored, 0 actively matched, 19 available, CAPPED. [Colorado Springs, Colorado](https://impactsportscards.com/meta.json) |
| 98 | Vortex Card and Games | vortexcardandgames.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 99 | Cherry Capital Sports Cards | ccsportscards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Traverse City, MI 49684](https://www.ccsportscards.com/) |
| 100 | Michiana Sports Cards | michianasportscards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Granger, IN 46530](https://www.michianasportscards.com/) |
| 101 | Card Stadium | cardstadium.com | Ineligible | Redirects to a domain-sales site |
| 102 | Lucky Breaks Sportscards | luckybreakssportscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 103 | Arrowhead Sports Cards | arrowheadsportscards.com | US location unverified | Could not verify the supplied storefront. NOT_FOUND |
| 104 | Card Kings Sports Cards | cardkings.com | US location unverified | No first-party US location evidence found |
| 105 | Kulshan Cards | kulshancards.com | Ineligible | Storefront specializes in card protection and display accessories. [Bellingham, Washington](https://kulshancards.com/meta.json) |
| 106 | Hall of Fame Baseball Cards | hofbc.com | Registered | 20 stored, 0 actively matched, 16 available, CAPPED. [Monrovia, California](https://www.hofbc.com/meta.json) |
| 107 | Valleywide Sports Cards | vwsportscards.com | Registered | 21 stored, 0 actively matched, 10 available, CAPPED. [Scottsdale, AZ 85258](https://www.vwsportscards.com/pages/contact) |
| 108 | Murph's Card Town & Sports Shop | murphscardtown.com | Catalog unverified | The sampled root feed misclassified branded apparel and no clean card-specific feed was found. [Chepachet, Rhode Island](https://murphscardtown.com/meta.json) |
| 109 | Baseball Cards of Rhode Island | baseballcardsfri.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 110 | Central Sports Cards | centralsportscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 111 | Sports Heroes | sportsheroesri.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 112 | Matt's Sportscards And Comics | mattssportscards.com | US location unverified | Could not verify the supplied storefront. TIMEOUT |
| 113 | Born To Game | borntogame.com | US location unverified | Could not verify the supplied storefront. TIMEOUT |
| 114 | Vault Thirteen | vault13tcg.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 115 | Critical Hit Games | criticalhitgames.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 116 | Kazon Cards And Games | kazoncards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 117 | At Ease Games | ateasegames.com | Catalog unverified | Detected UNKNOWN storefront (https://ateasegames.com/) — requires dedicated adapter. [San Diego, CA, 92126](https://ateasegames.com/) |
| 118 | Brute Force Games | bruteforcegames.com | US location unverified | Could not verify the supplied storefront. TIMEOUT |
| 119 | TC's Rockets | tcsrockets.com | Access restricted | Blocked by anti-bot challenge (HTTP 403). [San Diego, CA 92120](https://tcsrockets.com/) |
| 120 | Rare and Sleeveless | rareandsleeveless.com | Catalog unverified | The public event, sealed-card and root feeds yielded no eligible card sample. [San Diego, California](https://rareandsleeveless.com/meta.json) |
| 121 | On-Board Gaming | onboardgaming.com | Existing retailer | on-board-gaming |
| 122 | Stacked Pax | stackedpax.com | Registered | 20 stored, 0 actively matched, 1 available, CAPPED. [El Cajon, California](https://www.stackedpax.com/meta.json) |
| 123 | Tubbys TCG | tubbystcg.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 124 | GameZone | gamezonesandiego.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 125 | MCollectibles | mcollectibles.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 126 | Fastbreak Sports | fastbreaksports.com | Ineligible | Domain is a New York youth-sports program. [New York NY 10028](https://fastbreaksports.com/) |
| 127 | Centerfield Sports Cards | centerfieldsportscards.com | Registered | 20 stored, 0 actively matched, 14 available, CAPPED. [Springfield, Missouri](https://www.centerfieldsportscards.com/meta.json) |
| 128 | Field of Dreams | fieldofdreams.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 129 | The Dugout | dugoutpigeonforge.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 130 | Champs Sports Cards | champssportscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 131 | Wes' Baseball Cards | wesbaseballcards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 132 | Laramie and Sons Sports Cards | laramieandsons.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 133 | J & S Sports Cards | jssportscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 134 | Dalton Stamp and Coin | daltonstampandcoin.com | US location unverified | No first-party US location evidence found |
| 135 | 314 Sports Cards and Collectibles | 314sportscards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Olivette, MO 63132](https://www.314sportscards.com/) |
| 136 | Baseball Plus | baseballplusstl.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 137 | Collectors Corner | collectorscorner.com | Ineligible | Domain is a third-party collectibles marketplace |
| 138 | Rainbow Comics, Cards and Collectibles | rainbowcomicsandcards.com | US location unverified | Could not verify the supplied storefront. DISALLOWED_HOST |
| 139 | Triple Play Sports Cards | tripleplaysportscardssd.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 140 | CardCollector2 | cardcollector2.com | Registered | 20 stored, 2 actively matched, 15 available, CAPPED. [Grove City, Ohio](https://www.cardcollector2.com/meta.json) |
| 141 | Sportscardsquare | sportscardsquare.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 142 | Breaking Mad Cards | breakingmadcards.com | US location unverified | Could not verify the supplied storefront. NOT_FOUND |
| 143 | Dash Live Cards | dashlivecards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 144 | Daley Sports Cards | daleysportscards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 145 | Atrip Hits | atripphits.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 146 | We The Hobby | wethehobby.com | Catalog unverified | The sampled root feed misclassified card storage accessories and no clean card-specific feed was found. [Rochester, New York](https://wethehobby.com/meta.json) |
| 147 | Backyard Rips / Backyard Buzz | backyardrips.com | US location unverified | No first-party US location evidence found |
| 148 | Dizlo Cards | dizlocards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 149 | Lil Pullman Cards | lilpullmancards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 150 | Swish Breaks | swishbreaks.com | US location unverified | No first-party US location evidence found |
| 151 | Bazooka Breaks | bazookabreaks.com | US location unverified | Could not verify the supplied storefront. ROBOTS_DISALLOWED |
| 152 | Bleacher Hits | bleacherhits.com | Ineligible | Redirects to a domain-sales site |
| 153 | One of One Slammer | oneofoneslammer.com | US location unverified | No first-party US location evidence found |
| 154 | AC Breakz | acbreakz.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 155 | Overtime Breakerz | overtimebreakerz.com | US location unverified | No first-party US location evidence found |
| 156 | A Dude Hits | adudehits.com | Ineligible | Redirects to a domain-sales site |
| 157 | Fresh Wax Breaks | freshwaxbreaks.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 158 | The Hobby House | thehobbyhouse.com | US location unverified | No first-party US location evidence found |
| 159 | Cancelled Hoops | cancelledhoops.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 160 | Ice Breakz | icebreakz.com | US location unverified | No first-party US location evidence found |
| 161 | VIP Breaks | vipbreaks.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 162 | Backyard Baseball | backyardbaseball.com | US location unverified | No first-party US location evidence found |
| 163 | Goldin Auctions | goldin.co | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 164 | Heritage Auctions | ha.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 165 | Robert Edward Auctions (REA) | robertedwardauctions.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 166 | Kevin Savage Cards | kevinsavagecards.com | US location unverified | Could not verify the supplied storefront. FORBIDDEN |
| 167 | Alt Auctions | alt.xyz | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 168 | MySlabs | myslabs.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 169 | Sportslots | sportslots.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 170 | Arena Club | arenaclub.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 171 | Veriswap | veriswap.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 172 | Mercari US Trading Card Hub | mercari.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 173 | Frank J's Boxes | frankjsboxes.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 174 | Bards and Cards | bardsandcards.com | Registered | 73 stored, 0 actively matched, 5 available, CAPPED. [San Diego, California](https://bardsandcards.com/meta.json) |
| 175 | San Ysidro Games Too | sanysidrogamestoo.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 176 | ONE PIECE Card Game Official Shop | bandai-tcg-plus.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 177 | Warhammer Oceanside | warhammer.com | Ineligible | Miniatures storefront |
| 178 | HobbyTown Santee | hobbytown.com | US location unverified | Could not verify the supplied storefront. ANTI_BOT_BLOCKED |
| 179 | Card Shop Near Me US Hub | cardshopnearme.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 180 | USA Trading Card Exchange Hub | tradingcards.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 181 | Upper Deck e-Pack Retailers Network | upperdeckepack.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 182 | Panini America Official Storefront | paniniamerica.net | US location unverified | No first-party US location evidence found |
| 183 | CGC Cards Authorized Dealer Network | cgccards.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 184 | PSA Authorized Dealer Network Portal | psacard.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 185 | Beckett Media Marketplace | beckett.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 186 | SGC Authorized Dealer Portal | gosgc.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 187 | Zion Cases Retail Direct | zioncases.com | Ineligible | Card storage and protection accessories. [Danville, Illinois](https://zioncases.com/meta.json) |
| 188 | Barr Display Retail Store Planning Hub | barrdisplay.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 189 | PackMate Collectibles Store | packmate.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 190 | M2 Machines Retail Direct | m2machines.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 191 | Games Workshop US Direct | games-workshop.com | Ineligible | Miniatures storefront |
| 192 | Skybox / Upper Deck Direct Storefront | upperdeck.com | US location unverified | No first-party US location evidence found |
| 193 | Sage Collectibles Storefront | sagecards.com | US location unverified | Could not verify the supplied storefront. NETWORK |
| 194 | Trace 'n Chase USA | tracenchase.us | Access restricted | Blocked by anti-bot challenge (HTTP 403). [Totowa New Jersey 07512](https://tracenchase.us/) |
| 195 | VSM Sports Card Outlet | ceea5b-7e.myshopify.com | Registered | 20 stored, 0 actively matched, 20 available, CAPPED. [Lancaster, Pennsylvania](https://ceea5b-7e.myshopify.com/meta.json) |
| 196 | RS Sports Cards | rssportscardsstore.com | Catalog unverified | Detected UNKNOWN storefront (https://rssportscardsstore.com/) — requires dedicated adapter. [Lawrenceburg IN 47025](https://rssportscardsstore.com/) |
| 197 | Medina Sportscards & Collectibles | visitmedinacounty.com | Ineligible | marketplace, auction, directory, or out-of-scope business |
| 198 | Ignition Sports Cards | ignitionsportscards.com | US location unverified | No first-party US location evidence found |
| 199 | Sportsville Cards & Collectibles | sportsvillecards910.com | Catalog unverified | Detected UNKNOWN storefront (https://sportsvillecards910.com/) — requires dedicated adapter. [Fayetteville NC 28311](https://sportsvillecards910.com/) |
| 200 | Black Gold Cards & Collectibles | blackgoldcards.com | Access restricted | Published terms prohibit automated access (https://www.blackgoldcards.com/policies/terms-of-service). [Pewaukee, Wisconsin](https://www.blackgoldcards.com/meta.json) |
| 201 | Anubis Games and Hobby | anubisgamehobby.com | Registered | 230 stored, 230 actively matched, 3 available, CAPPED. [Lafayette, Louisiana](https://anubisgamehobby.com/meta.json) |
| 202 | Dragon Egg Games | dragon-egg-games.com | Registered | 191 stored, 190 actively matched, 25 available, CAPPED. [Billings, Montana](https://www.dragon-egg-games.com/meta.json) |
| 203 | Arkham Games and Comics | arkhamgamesandcomics.com | Registered | 7 stored, 0 actively matched, 7 available, EXHAUSTED. [Bainbridge, Georgia](https://arkhamgamesandcomics.com/meta.json) |
| 204 | Iron Lion Collectibles | ironlioncollectibles.com | Existing retailer | iron-lion-collectibles |
| 205 | Gamers Grove | gamersgrove.com | Existing retailer | gamers-grove |
| 206 | Webway Games | webwaygames.com | Registered | 195 stored, 195 actively matched, 20 available, CAPPED. [Marlborough, Massachusetts](https://www.webwaygames.com/meta.json) |
| 207 | CCGPrime | ccgprime.com | Registered | 120 stored, 0 actively matched, 15 available, CAPPED. [Ionia, Michigan](https://ccgprime.com/meta.json) |
| 208 | Johnny B's Cards and Comics | johnnybcardsandcomics.com | US location unverified | No first-party US location evidence found |
| 209 | Oak City Sports Cards | oakcitycards.com | Catalog unverified | The Shopify root feed returned zero products and no usable card collection feed was found. [Raleigh, North Carolina](https://oakcitycards.com/meta.json) |
| 210 | East West Sports Cards & Collectibles | eastwestnaples.com | US location unverified | Could not verify the supplied storefront. SERVER |
| 211 | All-Star Sports GR | allstarsportsgr.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Wyoming, MI 49509](https://allstarsportsgr.com/contact-us/) |
| 212 | Gamers Paradise | gamersparadisela.com | Registered | 1 stored, 0 actively matched, 0 available, EXHAUSTED. [Baton Rouge, Louisiana](https://gamersparadisela.com/meta.json) |
| 213 | Lost Levels Arcade & Card Shop | lostlevelsarcade.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Claremont, CA 91711](https://www.lostlevelsarcade.com/) |
| 214 | 216 Sports Cards | 216sportscards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Parma, OH 44134](https://www.216sportscards.com/) |
| 215 | T-Roy's Card Shaq | troyscardshaq.com | Registered | 1 stored, 0 actively matched, 1 available, CAPPED. [Galax, VA 24333](https://troyscardshaq.com/) |
| 216 | The Shoppe Sports Cards & Collectibles | theshoppesportscards.com | Catalog unverified | Adapter found, but the sampled page yielded no positive-price USD card offer. [Colorado Springs CO 80920](https://theshoppesportscards.com/) |
| 217 | Grand Slam Idaho | grandslamidaho.com | Access restricted | ANTI_BOT_BLOCKED: Blocked by anti-bot challenge (HTTP 429). [Nampa ID 83651](https://www.grandslamidaho.com/) |
| 218 | Just Collect | justcollect.com | US location unverified | No first-party US location evidence found |
