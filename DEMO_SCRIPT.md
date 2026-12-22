# PriceLens · Engineering walkthrough

Recorded December 22, 2026. Allow about four minutes. Read the paragraphs aloud. Italic lines are camera directions. Use only the three reviewed screenshots in demo/ and the synthetic test below. The recording shows a dated local rehearsal.

## 01 · A catalog with a clear scope

*Open on the catalog preview. Point out the banner.*

PriceLens helps a collector answer a simple question. What would I pay for this particular card or sealed product, and when did the store last confirm that price? This December twenty-second preview has twenty-nine products and sixteen in stock. Every product has one seller, so there's no cross-store winner to announce.

## 02 · Search by product

*Show search.png. Select Union Arena and point to the booster box and the individual packs.*

Here are five Union Arena results. Look at the large price difference between a box and a single pack. A search for the game should find both. A comparison should keep them separate. The default search shows recently checked inventory, and each result tells us how many stores actually have stock.

## 03 · Read the offer

*Show offer.png. Trace language, sealed condition, price, check time and history. Stay on this page.*

Open the English booster pack. At capture time, one store listed it for nine dollars and fifty cents. Shipping was unknown, so this is an item price. Below it, one historical observation cannot establish a trend. Once a check is older than twenty-four hours, the offer loses its current price ranking.

## 04 · Two separate paths

*Trace the read path from the browser, then the private collection path.*

The React client asks an Express API for search results, details, offers and price history. TypeScript describes what those endpoints return. The hosted design gives that API a read-only database login. A separate worker on the private machine collects approved data. Browsing a page never starts a retailer request.

## 05 · From listing to printing

*Show the product, variant, listing and observation records.*

PostgreSQL separates a product from its variants and each store's listing. Normalization makes spelling and spacing searchable while preserving set, collector number, language, finish and edition. Condition and grading further divide the comparison groups. A pending match stays private. A new price observation belongs to the listing that produced it.

## 06 · Watch the worker

*Show the actual output from tools/demo-worker.sh. This is a synthetic synchronization test.*

Watch the publisher repeat an unchanged snapshot. Zero data rows change. Now a test store lowers one price to twenty-five cents. Exactly one listing changes. The next test ages the check beyond a day, and the offer disappears. A suspended store also disappears, even if that leaves the catalog empty.

## 07 · Recovery and reliability

*Show lease recovery, rate limits and transaction rollback.*

The original engineering system had to survive interruptions and respect request limits. A historical crash test recovered two expired leases. Checkpoints let the worker resume, and cooldowns slow further requests. During synchronization, a failed database write rolls back the batch. The test also verifies that the serving login cannot change listings.

## 08 · Historical performance

*Show the three timings from the historical in-stock search test. Label this as the original database.*

On an earlier full database, an in-stock search sorted by price took seven hundred seventeen milliseconds. Vacuuming brought it to three hundred ninety-six. A cheapest-first query brought it to one hundred forty-one. The team checked three hundred seventy-seven comparisons and found no differences. Those measurements describe the historical workload.

## 09 · A compact serving database

*Show the one-way transfer and the measured database size.*

The master keeps the full local history. A read-only snapshot selects reviewed stores and fresh, matched offers. The publisher compares row fingerprints, transfers changes and removes withdrawn rows in one transaction. This local serving database measured ten point four megabytes, including indexes. There's no need for a minimum price filter.

## 10 · Evidence before expansion

*End on the local measurements and the preview label.*

We checked every product through the offers endpoint. In thirty warm local searches, the ninety-fifth percentile was four point three milliseconds. Hosted cold starts remain untested. The next milestone is a second verified seller for the same printing and condition. Until then, PriceLens is a catalog preview.

---

## Safe recording commands

Run from the public beta checkout with dependencies installed and PostgreSQL 18 tools available. The test uses a fresh socket-only cluster, synthetic records and a temporary directory. It stops its own cluster on exit. It never starts ingestion. Show only the lines printed by the test.

```sh
bash tools/demo-worker.sh
```

For an offline frontend tour, open the reviewed screenshots in order. Do not open a checkout, a database console, raw logs, credentials, or private reports. The full project also has a scheduled ingestion daemon. Its current state is outside the scope of this fixture test.
