# PriceLens Engineering Metrics

## 1. Project Overview

PriceLens extracts retailer offers, normalizes product identity, persists observations in PostgreSQL and compares compatible offers. This ledger separates permanent data, synthetic workloads, live extraction reports and code inventory.

[Dashboard](#2-latest-verified-dashboard) · [Optimizations](#13-performance-optimization-history) · [Interview stories](#15-technical-interview-stories) · [Resume](#16-role-specific-resume-bullets) · [Snapshots](#17-historical-snapshots)

From backend run `npm run metrics` to inspect, `npm run metrics:snapshot` to append, and `npm run metrics:validate` to check locally. Only the explicitly invoked `npm run benchmark:tcg -- --metrics` generates offline timing evidence. Use a disposable PostgreSQL instance for that command. Collection never starts ingestion.

## 2. Latest Verified Dashboard

<!-- dashboard -->
2026-12-17T16:22:27.199Z · PostgreSQL 180007 · 5637849228b2d47a68d88235a3e1711454533671 + uncommitted changes

| Stores | With inventory | Items | Variants | Listings | History | Comparisons |
|---|---|---|---|---|---|---|
| 142 | 78 | 32513 | 47210 | 513315 | 513332 | 2858 |

| Metric | Value |
|---|---|
| completed | 42 |
| partial | 46 |
| completionPct | 29.58 |
| jobSuccessPct | 100 |
| matchCoveragePct | 61.64 |
| classificationPct | 96.36 |
| competingProducts | 2404 |
| cards2 | 2403 |
| cards3 | 375 |
| cards5 | 0 |
| maxStores | 4 |
| canonicalGames | 23 |
| canonicalCombinations | 39 |
| observedCombinations | 120 |

<details><summary>Scale, inventory, quality and history</summary>

| Metric | Value |
|---|---|
| retailers | 142 |
| products | 32581 |
| items | 32513 |
| variants | 47210 |
| promo_items | 434 |
| all_listings | 513315 |
| observations | 513332 |
| succeeded | 661 |
| failed | 0 |
| cancelled | 0 |
| jobs | 661 |
| unlinked_tcg_products | 68 |
| unlinked_tcg_variants | 0 |
| duplicate_offers | 0 |
| duplicate_observations | 0 |
| duplicate_items | 0 |
| duplicate_variants | 0 |
| orphan_observations | 0 |
| orphan_listings | 0 |
| orphan_jobs | 0 |
| orphan_variants | 0 |
| database_bytes | 802264767 |
| listings | 513315 |
| stocked_retailers | 78 |
| active | 488473 |
| inactive | 24842 |
| in_stock | 88604 |
| out_of_stock | 424711 |
| unknown_stock | 0 |
| available | 76431 |
| available_matched | 36706 |
| available_pending | 39725 |
| matched | 316382 |
| pending | 196933 |
| rejected | 0 |
| uncertain | 0 |
| excluded | 24842 |
| missing_game | 24834 |
| missing_category | 18690 |
| missing_card_name | 0 |
| missing_set | 46616 |
| missing_number | 79135 |
| missing_finish | 27500 |
| missing_condition | 30972 |
| missing_grade | 0 |
| missing_language | 149155 |
| missing_currency | 0 |
| unknown_shipping | 513315 |
| graded_listings | 3193 |
| stale_available | 0 |
| price_changes | 17 |
| price_drops | 17 |
| restocks | 0 |

</details>

<details><summary>Storefronts</summary>

| Platform | Registered | Stocked | Complete | Partial |
|---|---|---|---|---|
| CRYSTALCOMMERCE | 2 | 0 | 0 | 0 |
| JSON_LD_SITEMAP | 16 | 7 | 0 | 16 |
| SHOPIFY | 71 | 71 | 42 | 29 |
| UNKNOWN | 52 | 0 | 0 | 0 |
| WOOCOMMERCE | 1 | 0 | 0 | 1 |

</details>

<details><summary>All catalog and listing combinations</summary>

| Domain | Game | Category | Items | Variants | Listings | Stores | Available | Match | Pending | Groups |
|---|---|---|---|---|---|---|---|---|---|---|
| NON_SPORTS | ANIME_CARDS | ACCESSORY | 0 | 0 | 8 | 3 | 0 | 0 | 8 | 0 |
| NON_SPORTS | ANIME_CARDS | SEALED | 59 | 59 | 235 | 19 | 125 | 59 | 176 | 0 |
| NON_SPORTS | ANIME_CARDS | SINGLE | 0 | 0 | 396 | 4 | 219 | 0 | 396 | 0 |
| NON_SPORTS | ANIME_CARDS | UNKNOWN | 0 | 0 | 108 | 10 | 0 | 0 | 108 | 0 |
| NON_SPORTS | COMIC_CARDS | SEALED | 0 | 0 | 5 | 3 | 3 | 0 | 5 | 0 |
| NON_SPORTS | COMIC_CARDS | SINGLE | 0 | 0 | 28 | 2 | 24 | 0 | 28 | 0 |
| NON_SPORTS | COMIC_CARDS | UNKNOWN | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | SEALED | 0 | 0 | 4 | 2 | 1 | 0 | 4 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | SINGLE | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | UNKNOWN | 0 | 0 | 2 | 2 | 0 | 0 | 2 | 0 |
| SPORTS | BASEBALL | ACCESSORY | 0 | 0 | 7 | 3 | 0 | 0 | 7 | 0 |
| SPORTS | BASEBALL | SEALED | 0 | 0 | 95 | 8 | 28 | 0 | 95 | 0 |
| SPORTS | BASEBALL | SINGLE | 0 | 0 | 728 | 2 | 122 | 0 | 728 | 0 |
| SPORTS | BASEBALL | UNKNOWN | 0 | 0 | 33 | 5 | 0 | 0 | 33 | 0 |
| SPORTS | BASKETBALL | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| SPORTS | BASKETBALL | SEALED | 0 | 0 | 98 | 7 | 38 | 0 | 98 | 0 |
| SPORTS | BASKETBALL | SINGLE | 0 | 0 | 672 | 5 | 175 | 0 | 672 | 0 |
| SPORTS | BASKETBALL | UNKNOWN | 0 | 0 | 117 | 4 | 0 | 0 | 117 | 0 |
| SPORTS | FOOTBALL | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| SPORTS | FOOTBALL | SEALED | 0 | 0 | 78 | 6 | 34 | 0 | 78 | 0 |
| SPORTS | FOOTBALL | SINGLE | 0 | 0 | 401 | 4 | 111 | 0 | 401 | 0 |
| SPORTS | FOOTBALL | UNKNOWN | 0 | 0 | 22 | 6 | 0 | 0 | 22 | 0 |
| SPORTS | FORMULA_1 | SEALED | 0 | 0 | 8 | 3 | 1 | 0 | 8 | 0 |
| SPORTS | FORMULA_1 | SINGLE | 0 | 0 | 133 | 2 | 74 | 0 | 133 | 0 |
| SPORTS | FORMULA_1 | UNKNOWN | 0 | 0 | 11 | 2 | 0 | 0 | 11 | 0 |
| SPORTS | HOCKEY | ACCESSORY | 0 | 0 | 3 | 1 | 0 | 0 | 3 | 0 |
| SPORTS | HOCKEY | SEALED | 0 | 0 | 51 | 5 | 35 | 0 | 51 | 0 |
| SPORTS | HOCKEY | SINGLE | 0 | 0 | 489 | 4 | 34 | 0 | 489 | 0 |
| SPORTS | HOCKEY | UNKNOWN | 0 | 0 | 9 | 2 | 0 | 0 | 9 | 0 |
| SPORTS | SOCCER | SEALED | 3 | 3 | 65 | 6 | 17 | 3 | 62 | 0 |
| SPORTS | SOCCER | SINGLE | 0 | 0 | 347 | 3 | 237 | 0 | 347 | 0 |
| SPORTS | SOCCER | UNKNOWN | 0 | 0 | 54 | 6 | 0 | 0 | 54 | 0 |
| SPORTS | UFC | SEALED | 0 | 0 | 14 | 3 | 3 | 0 | 14 | 0 |
| SPORTS | UFC | SINGLE | 0 | 0 | 19 | 1 | 18 | 0 | 19 | 0 |
| SPORTS | UFC | UNKNOWN | 0 | 0 | 14 | 1 | 0 | 0 | 14 | 0 |
| SPORTS | WRESTLING | SEALED | 0 | 0 | 13 | 2 | 4 | 0 | 13 | 0 |
| SPORTS | WRESTLING | SINGLE | 0 | 0 | 499 | 3 | 110 | 0 | 499 | 0 |
| SPORTS | WRESTLING | UNKNOWN | 0 | 0 | 4 | 3 | 0 | 0 | 4 | 0 |
| TCG | ALTERED | SEALED | 2 | 2 | 28 | 4 | 10 | 2 | 26 | 0 |
| TCG | ALTERED | UNKNOWN | 0 | 0 | 7 | 2 | 0 | 0 | 7 | 0 |
| TCG | CARDFIGHT_VANGUARD | SEALED | 4 | 4 | 27 | 7 | 18 | 4 | 23 | 0 |
| TCG | CARDFIGHT_VANGUARD | SINGLE | 2 | 2 | 582 | 7 | 398 | 10 | 572 | 0 |
| TCG | CARDFIGHT_VANGUARD | UNKNOWN | 0 | 0 | 25 | 8 | 0 | 0 | 25 | 0 |
| TCG | CYBERPUNK | ACCESSORY | 0 | 0 | 2 | 1 | 0 | 0 | 2 | 0 |
| TCG | CYBERPUNK | SEALED | 5 | 5 | 22 | 8 | 14 | 5 | 17 | 0 |
| TCG | CYBERPUNK | SINGLE | 0 | 0 | 730 | 5 | 124 | 0 | 730 | 0 |
| TCG | CYBERPUNK | UNKNOWN | 0 | 0 | 226 | 8 | 0 | 0 | 226 | 0 |
| TCG | DIGIMON | ACCESSORY | 0 | 0 | 4 | 1 | 0 | 0 | 4 | 0 |
| TCG | DIGIMON | SEALED | 45 | 45 | 459 | 17 | 78 | 304 | 155 | 0 |
| TCG | DIGIMON | SINGLE | 117 | 117 | 1481 | 10 | 147 | 904 | 577 | 0 |
| TCG | DIGIMON | UNKNOWN | 0 | 0 | 763 | 10 | 0 | 0 | 763 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | SEALED | 2 | 2 | 31 | 8 | 9 | 2 | 29 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | SINGLE | 154 | 164 | 1759 | 8 | 72 | 1650 | 109 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | UNKNOWN | 0 | 0 | 4 | 2 | 0 | 0 | 4 | 0 |
| TCG | DRAGON_BALL_SUPER | ACCESSORY | 0 | 0 | 2 | 2 | 0 | 0 | 2 | 0 |
| TCG | DRAGON_BALL_SUPER | SEALED | 1 | 1 | 18 | 10 | 8 | 1 | 17 | 0 |
| TCG | DRAGON_BALL_SUPER | SINGLE | 179 | 179 | 2980 | 8 | 54 | 2769 | 211 | 0 |
| TCG | DRAGON_BALL_SUPER | UNKNOWN | 0 | 0 | 21 | 5 | 0 | 0 | 21 | 0 |
| TCG | FINAL_FANTASY_TCG | SEALED | 1 | 1 | 12 | 6 | 6 | 1 | 11 | 0 |
| TCG | FINAL_FANTASY_TCG | UNKNOWN | 0 | 0 | 8 | 3 | 0 | 0 | 8 | 0 |
| TCG | FLESH_AND_BLOOD | ACCESSORY | 0 | 0 | 95 | 4 | 0 | 0 | 95 | 0 |
| TCG | FLESH_AND_BLOOD | SEALED | 57 | 57 | 1152 | 13 | 109 | 267 | 885 | 0 |
| TCG | FLESH_AND_BLOOD | SINGLE | 1068 | 1115 | 14204 | 12 | 1582 | 5138 | 9066 | 0 |
| TCG | FLESH_AND_BLOOD | UNKNOWN | 0 | 0 | 49 | 5 | 0 | 0 | 49 | 0 |
| TCG | GRAND_ARCHIVE | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | GRAND_ARCHIVE | SEALED | 2 | 2 | 32 | 7 | 18 | 2 | 30 | 0 |
| TCG | GRAND_ARCHIVE | UNKNOWN | 0 | 0 | 9 | 4 | 0 | 0 | 9 | 0 |
| TCG | GUNDAM | ACCESSORY | 0 | 0 | 36 | 6 | 0 | 0 | 36 | 0 |
| TCG | GUNDAM | SEALED | 58 | 58 | 145 | 17 | 65 | 58 | 87 | 0 |
| TCG | GUNDAM | SINGLE | 88 | 88 | 530 | 15 | 307 | 90 | 440 | 1 |
| TCG | GUNDAM | UNKNOWN | 0 | 0 | 345 | 16 | 0 | 0 | 345 | 0 |
| TCG | LORCANA | ACCESSORY | 0 | 0 | 90 | 10 | 0 | 0 | 90 | 0 |
| TCG | LORCANA | SEALED | 25 | 25 | 275 | 22 | 152 | 25 | 250 | 0 |
| TCG | LORCANA | SINGLE | 2479 | 4442 | 56484 | 24 | 3719 | 55258 | 1226 | 880 |
| TCG | LORCANA | UNKNOWN | 0 | 0 | 1033 | 17 | 0 | 0 | 1033 | 0 |
| TCG | MTG | ACCESSORY | 0 | 0 | 953 | 26 | 0 | 0 | 953 | 0 |
| TCG | MTG | SEALED | 389 | 390 | 3053 | 39 | 996 | 1485 | 1568 | 1 |
| TCG | MTG | SINGLE | 17340 | 29681 | 254068 | 36 | 46888 | 189737 | 64331 | 1962 |
| TCG | MTG | UNKNOWN | 0 | 0 | 1482 | 19 | 0 | 0 | 1482 | 0 |
| TCG | ONE_PIECE | ACCESSORY | 0 | 0 | 157 | 19 | 0 | 0 | 157 | 0 |
| TCG | ONE_PIECE | SEALED | 254 | 254 | 2157 | 34 | 244 | 1468 | 689 | 0 |
| TCG | ONE_PIECE | SINGLE | 1050 | 1059 | 12391 | 29 | 1587 | 5322 | 7069 | 9 |
| TCG | ONE_PIECE | UNKNOWN | 0 | 0 | 3353 | 29 | 0 | 0 | 3353 | 0 |
| TCG | POKEMON | ACCESSORY | 0 | 0 | 314 | 23 | 0 | 0 | 314 | 0 |
| TCG | POKEMON | SEALED | 447 | 447 | 3819 | 36 | 1319 | 785 | 3034 | 0 |
| TCG | POKEMON | SINGLE | 5267 | 5328 | 59671 | 28 | 10337 | 23834 | 35837 | 0 |
| TCG | POKEMON | UNKNOWN | 0 | 0 | 924 | 30 | 0 | 0 | 924 | 0 |
| TCG | RIFTBOUND | ACCESSORY | 0 | 0 | 133 | 11 | 0 | 0 | 133 | 0 |
| TCG | RIFTBOUND | SEALED | 20 | 20 | 78 | 15 | 34 | 22 | 56 | 0 |
| TCG | RIFTBOUND | SINGLE | 90 | 91 | 21104 | 17 | 268 | 100 | 21004 | 0 |
| TCG | RIFTBOUND | UNKNOWN | 0 | 0 | 262 | 19 | 0 | 0 | 262 | 0 |
| TCG | SHADOWVERSE_EVOLVE | SEALED | 4 | 4 | 9 | 3 | 4 | 4 | 5 | 0 |
| TCG | SHADOWVERSE_EVOLVE | SINGLE | 556 | 556 | 2780 | 1 | 0 | 2780 | 0 | 0 |
| TCG | SHADOWVERSE_EVOLVE | UNKNOWN | 0 | 0 | 6 | 1 | 0 | 0 | 6 | 0 |
| TCG | SORCERY | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | SORCERY | SEALED | 0 | 0 | 3 | 3 | 1 | 0 | 3 | 0 |
| TCG | SORCERY | SINGLE | 1 | 1 | 1215 | 2 | 0 | 10 | 1205 | 0 |
| TCG | STAR_TREK | ACCESSORY | 0 | 0 | 55 | 5 | 0 | 0 | 55 | 0 |
| TCG | STAR_TREK | SEALED | 0 | 0 | 20 | 4 | 11 | 0 | 20 | 0 |
| TCG | STAR_TREK | SINGLE | 0 | 0 | 16 | 2 | 4 | 0 | 16 | 0 |
| TCG | STAR_TREK | UNKNOWN | 0 | 0 | 16 | 6 | 0 | 0 | 16 | 0 |
| TCG | STAR_WARS_UNLIMITED | ACCESSORY | 0 | 0 | 48 | 4 | 0 | 0 | 48 | 0 |
| TCG | STAR_WARS_UNLIMITED | SEALED | 5 | 5 | 79 | 12 | 12 | 51 | 28 | 0 |
| TCG | STAR_WARS_UNLIMITED | SINGLE | 967 | 969 | 8165 | 8 | 110 | 7938 | 227 | 0 |
| TCG | STAR_WARS_UNLIMITED | UNKNOWN | 0 | 0 | 26 | 4 | 0 | 0 | 26 | 0 |
| TCG | UNION_ARENA | SEALED | 13 | 13 | 73 | 12 | 29 | 13 | 60 | 0 |
| TCG | UNION_ARENA | SINGLE | 34 | 34 | 144 | 4 | 33 | 34 | 110 | 0 |
| TCG | UNION_ARENA | UNKNOWN | 0 | 0 | 19 | 6 | 0 | 0 | 19 | 0 |
| TCG | UNKNOWN | ACCESSORY | 0 | 0 | 4202 | 31 | 0 | 0 | 4202 | 0 |
| TCG | UNKNOWN | SEALED | 0 | 0 | 1020 | 30 | 567 | 0 | 1020 | 0 |
| TCG | UNKNOWN | SINGLE | 0 | 0 | 10030 | 30 | 4167 | 0 | 10030 | 0 |
| TCG | UNKNOWN | UNKNOWN | 0 | 0 | 9582 | 36 | 0 | 0 | 9582 | 0 |
| TCG | WEISS_SCHWARZ | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | WEISS_SCHWARZ | SEALED | 28 | 28 | 54 | 11 | 24 | 28 | 26 | 0 |
| TCG | WEISS_SCHWARZ | SINGLE | 644 | 644 | 8262 | 4 | 11 | 8249 | 13 | 0 |
| TCG | WEISS_SCHWARZ | UNKNOWN | 0 | 0 | 26 | 6 | 0 | 0 | 26 | 0 |
| TCG | YUGIOH | ACCESSORY | 0 | 0 | 38 | 8 | 0 | 0 | 38 | 0 |
| TCG | YUGIOH | SEALED | 132 | 132 | 1027 | 22 | 239 | 890 | 137 | 0 |
| TCG | YUGIOH | SINGLE | 921 | 1183 | 13905 | 15 | 1242 | 7080 | 6825 | 5 |
| TCG | YUGIOH | UNKNOWN | 0 | 0 | 129 | 18 | 0 | 0 | 129 | 0 |

</details>

<details><summary>Overlapping graded and promotional segments</summary>

| Domain | Game | Category | Items | Variants | Listings | Stores | Available | Match | Pending | Groups |
|---|---|---|---|---|---|---|---|---|---|---|
| NON_SPORTS | ANIME_CARDS | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| NON_SPORTS | COMIC_CARDS | GRADED | 0 | 0 | 3 | 1 | 1 | 0 | 3 | 0 |
| SPORTS | BASKETBALL | GRADED | 0 | 0 | 13 | 1 | 2 | 0 | 13 | 0 |
| SPORTS | FORMULA_1 | GRADED | 0 | 0 | 7 | 1 | 6 | 0 | 7 | 0 |
| SPORTS | SOCCER | GRADED | 0 | 0 | 4 | 1 | 4 | 0 | 4 | 0 |
| SPORTS | UFC | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| SPORTS | WRESTLING | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | GRADED | 0 | 0 | 7 | 4 | 4 | 0 | 7 | 0 |
| TCG | DRAGON_BALL_SUPER | GRADED | 0 | 0 | 24 | 4 | 17 | 0 | 24 | 0 |
| TCG | FLESH_AND_BLOOD | PROMO | 74 | 74 | 377 | 7 | 46 | 377 | 0 | 0 |
| TCG | GUNDAM | GRADED | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | LORCANA | GRADED | 0 | 0 | 12 | 4 | 8 | 0 | 12 | 0 |
| TCG | LORCANA | PROMO | 90 | 92 | 872 | 9 | 15 | 872 | 0 | 0 |
| TCG | MTG | GRADED | 0 | 0 | 28 | 3 | 13 | 0 | 28 | 0 |
| TCG | MTG | PROMO | 88 | 155 | 822 | 12 | 58 | 822 | 0 | 1 |
| TCG | ONE_PIECE | GRADED | 1 | 1 | 240 | 9 | 116 | 1 | 239 | 0 |
| TCG | ONE_PIECE | PROMO | 2 | 2 | 2 | 2 | 1 | 2 | 0 | 0 |
| TCG | POKEMON | GRADED | 4 | 4 | 2611 | 13 | 853 | 4 | 2607 | 0 |
| TCG | POKEMON | PROMO | 153 | 154 | 905 | 9 | 25 | 905 | 0 | 0 |
| TCG | RIFTBOUND | GRADED | 0 | 0 | 7 | 3 | 4 | 0 | 7 | 0 |
| TCG | SHADOWVERSE_EVOLVE | PROMO | 26 | 26 | 130 | 1 | 0 | 130 | 0 | 0 |
| TCG | UNION_ARENA | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| TCG | UNKNOWN | GRADED | 0 | 0 | 204 | 8 | 116 | 0 | 204 | 0 |
| TCG | WEISS_SCHWARZ | GRADED | 0 | 0 | 11 | 1 | 11 | 0 | 11 | 0 |
| TCG | WEISS_SCHWARZ | PROMO | 1 | 1 | 15 | 2 | 0 | 15 | 0 | 0 |
| TCG | YUGIOH | GRADED | 0 | 0 | 17 | 3 | 12 | 0 | 17 | 0 |

</details>

<details><summary>Schema, storage and scans</summary>

| Table | Bytes | Index bytes |
|---|---|---|
| catalog_scan_checkpoints | 25231360 | 32768 |
| listings | 350576640 | 266493952 |
| pokemon_card_prints | 8192 | 32768 |
| pokemon_card_variants | 8192 | 16384 |
| price_history | 51978240 | 55132160 |
| product_variants | 8544256 | 4521984 |
| products | 3219456 | 1843200 |
| retailers | 106496 | 49152 |
| scrape_jobs | 229376 | 352256 |
| tcg_item_variants | 4743168 | 3350528 |
| tcg_items | 6676480 | 8658944 |

| Index | Bytes | Scans |
|---|---|---|
| catalog_scan_checkpoints_pkey | 16384 | 0 |
| idx_listings_active_matched | 5210112 | 2588076 |
| idx_listings_pending_queue | 2088960 | 2 |
| idx_listings_pending_review | 1998848 | 9 |
| idx_listings_pokemon_active_matched | 8192 | 0 |
| idx_listings_reference | 4087808 | 10 |
| idx_listings_retailer_scope_active | 5341184 | 53 |
| idx_listings_retailer_url | 111935488 | 4462 |
| idx_listings_search_active_match | 21037056 | 6 |
| idx_listings_tcg_active_matched | 17661952 | 953510 |
| idx_listings_tcg_in_stock_priced | 2187264 | 114 |
| idx_listings_tcg_pending_review | 2408448 | 1 |
| idx_listings_variant | 6488064 | 4047 |
| idx_pokemon_card_prints_name | 8192 | 0 |
| idx_pokemon_card_prints_number | 8192 | 0 |
| idx_price_history_job_retailer | 4366336 | 27 |
| idx_price_history_latest | 22003712 | 488 |
| idx_products_model | 8192 | 0 |
| idx_retailers_refresh_due | 16384 | 0 |
| idx_scrape_jobs_pending | 16384 | 661 |
| idx_scrape_jobs_retailer | 49152 | 66 |
| idx_scrape_jobs_running | 16384 | 525 |
| idx_tcg_items_domain_game_num | 909312 | 682 |
| idx_tcg_items_name | 1736704 | 48084 |
| idx_tcg_items_name_sort | 1777664 | 170 |
| idx_tcg_items_number | 614400 | 0 |
| idx_tcg_items_player | 8192 | 0 |
| listings_pkey | 13721600 | 1 |
| pokemon_card_prints_pkey | 8192 | 35 |
| pokemon_card_variants_pkey | 8192 | 0 |
| price_history_pkey | 11550720 | 3 |
| product_variants_pkey | 1081344 | 7 |
| products_pkey | 770048 | 25 |
| retailers_pkey | 16384 | 8918462 |
| scrape_jobs_pkey | 40960 | 257993 |
| tcg_item_variants_pkey | 1073152 | 6474 |
| tcg_items_pkey | 745472 | 3290189 |
| uq_catalog_scan_retailer | 16384 | 971 |
| uq_listings_id_retailer | 19111936 | 513722 |
| uq_listings_retailer_offer | 53084160 | 592069 |
| uq_pokemon_card_prints_identity | 8192 | 0 |
| uq_pokemon_card_variants_identity | 8192 | 0 |
| uq_price_history_listing_job | 17211392 | 527026 |
| uq_product_variants_electronics_identity | 8192 | 0 |
| uq_product_variants_id_product_type | 1933312 | 1574804 |
| uq_product_variants_id_type | 1499136 | 7 |
| uq_products_electronics_identity | 8192 | 0 |
| uq_products_id_type | 1056768 | 126963 |
| uq_retailers_slug | 16384 | 710 |
| uq_scrape_jobs_active_retailer_target | 8192 | 1 |
| uq_scrape_jobs_id_retailer | 65536 | 258869 |
| uq_scrape_jobs_schedule | 155648 | 661 |
| uq_tcg_item_variants_identity | 2277376 | 2627918 |
| uq_tcg_items_sealed_identity | 212992 | 1561 |
| uq_tcg_items_single_identity | 2654208 | 31070 |

</details>

<details><summary>Engineering inventory</summary>

| Metric | Value |
|---|---|
| repositories | 7 |
| services | 8 |
| adapters | 3 |
| routes | 7 |
| health | 1 |
| migrations | 8 |
| workflows | 1 |
| scripts | 22 |
| sqlSuites | 5 |
| integrationSuites | 17 |
| namedCases | 152 |
| integrationCases | 131 |
| concurrency | 12 |
| transaction | 10 |
| integrity | 21 |
| regression | 1 |
| tables | 11 |
| indexes | 55 |

</details>

<details><summary>USD potential spreads and anonymous store scores</summary>

| Basis | Groups | Mean cents | Median cents | Max cents | Mean potential % | Products at 10%+ |
|---|---|---|---|---|---|---|
| Item | 2858 | 64.83 | 40 | 3400 | 32.03 | 1938 |
| Delivered | 0 | — | — | — | — | 0 |

| Groups | Lowest including ties | Lowest % |
|---|---|---|
| 1130 | 798 | 70.62 |
| 963 | 151 | 15.68 |
| 847 | 359 | 42.38 |
| 810 | 29 | 3.58 |
| 722 | 572 | 79.22 |
| 674 | 536 | 79.53 |
| 530 | 380 | 71.7 |
| 374 | 207 | 55.35 |
| 29 | 10 | 34.48 |
| 14 | 14 | 100 |
| 8 | 0 | 0 |
| 5 | 0 | 0 |
| 4 | 4 | 100 |
| 4 | 2 | 50 |
| 2 | 1 | 50 |
| 1 | 1 | 100 |
| 1 | 0 | 0 |

</details>

<details><summary>Offline benchmark · 2026-12-16T19:53:02.640Z · c1002131c1dc061f0492a56aba3a62521c33d087 + edits</summary>

darwin / Node v22.12.0 / peak process RSS 151696 KiB

| Phase | Unit | Before | After | Saved | Reduction % | Speedup |
|---|---|---|---|---|---|---|
| Initial | ms | 1327 | 143 | 1184 | 89.22 | 9.28 |
| Initial | requests | 36 | 14 | 22 | 61.11 | — |
| Initial | calls | 5815 | 69 | 5746 | 98.81 | — |
| Initial | estimatedSQL | 6006 | 43 | 5963 | 99.28 | — |
| Initial | writes | 1200 | 1200 | 0 | 0 | — |
| Initial | bytes | 270588 | 270279 | 309 | 0.11 | — |
| Refresh | ms | 1155 | 64 | 1091 | 94.46 | 18.05 |
| Refresh | requests | 33 | 5 | 28 | 84.85 | — |
| Refresh | calls | 4815 | 64 | 4751 | 98.67 | — |
| Refresh | estimatedSQL | 6006 | 35 | 5971 | 99.42 | — |
| Refresh | writes | 1200 | 100 | 1100 | 91.67 | — |
| Refresh | bytes | 270534 | 43716 | 226818 | 83.84 | — |

| Metric | Legacy initial | Legacy refresh | Optimized initial | Optimized refresh |
|---|---|---|---|---|
| ms | 1327 | 1155 | 143 | 64 |
| products | 600 | 600 | 600 | 100 |
| extracted | 1200 | 1200 | 1200 | 200 |
| unique | 1200 | 1200 | 1200 | 200 |
| revalidated | 0 | 0 | 0 | 1000 |
| handled | 1200 | 1200 | 1200 | 1200 |
| writes | 1200 | 1200 | 1200 | 100 |
| requests | 36 | 33 | 14 | 5 |
| http304 | 0 | 0 | 0 | 2 |
| bytes | 270588 | 270534 | 270279 | 43716 |
| avgBytes | 7516.33 | 8198 | 19305.64 | 8743.2 |
| successPct | 100 | 100 | 100 | 100 |
| failurePct | 0 | 0 | 0 | 0 |
| retryPct | 0 | 0 | 0 | 0 |
| conditionalHitPct | 0 | 0 | 0 | 40 |
| productsSec | 452.15 | 519.48 | 4195.8 | 1562.5 |
| offersSec | 904.3 | 1038.96 | 8391.61 | 3125 |
| perRequest | 33.33 | 36.36 | 85.71 | 40 |
| uniquePer100 | 3333.33 | 3636.36 | 8571.43 | 4000 |
| duplicates | 0 | 0 | 0 | 0 |
| reusedPct | 0 | 0 | 0 | 83.33 |
| estimatedSQL | 6006 | 6006 | 43 | 35 |
| calls | 5815 | 4815 | 69 | 64 |
| callsPer1000 | 4845.83 | 4012.5 | 57.5 | 53.33 |
| estimatedPer1000 | 5005 | 5005 | 35.83 | 29.17 |
| deadlocks | 0 | 0 | 0 | 0 |
| maxBusy | 1 | 1 | 1 | 1 |
| initialListingsPerWriteSecond | 2469.47 | — | 25753.31 | — |

| Phase | Sample ms | n | p50 | p95 | p99 |
|---|---|---|---|---|---|
| LEGACY_INITIAL | query | 5815 | 0.1653 | 0.4138 | 0.5035 |
| LEGACY_INITIAL | transaction | 3 | 431.1104 | — | — |
| LEGACY_INITIAL | listingWrite | 1200 | 0.3929 | 0.4834 | 0.5635 |
| LEGACY_REFRESH | query | 4815 | 0.1738 | 0.4199 | 0.51 |
| LEGACY_REFRESH | transaction | 3 | 439.4172 | — | — |
| LEGACY_REFRESH | listingWrite | 1200 | 0.3908 | 0.4756 | 0.612 |
| OPTIMIZED_INITIAL | query | 69 | 0.3199 | 14.043 | — |
| OPTIMIZED_INITIAL | transaction | 8 | 1.5482 | — | — |
| OPTIMIZED_INITIAL | listingWrite | 3 | 19.0806 | — | — |
| OPTIMIZED_REFRESH | query | 64 | 0.2963 | 3.265 | — |
| OPTIMIZED_REFRESH | transaction | 8 | 1.4992 | — | — |
| OPTIMIZED_REFRESH | listingWrite | 1 | — | — | — |

</details>
<!-- /dashboard -->

## 3. Strongest Resume Achievements

<!-- peaks -->
**Verified peaks for this source** · listings 513315 [859f28fec679] · items 32513 [859f28fec679] · variants 47210 [859f28fec679] · observations 513332 [859f28fec679] · stocked_retailers 78 [859f28fec679]

- Consolidated 513315 PostgreSQL listings from 78 retailers for inventory comparison. [3c3c31034b31]

- Preserved 513332 price observations with zero duplicate listing/job keys in the database audit. [3c3c31034b31]
<!-- /peaks -->

Top three as verified on December 16, 2026. See §16 for the complete inventory.

1. **BE1** Built a PostgreSQL ingestion pipeline serving 513,315 persistent listings across 78 stocked retailers. [D1]
2. **DB1** Reduced database calls from 4,815 to 64 per 1,200-offer refresh using batched persistence in a controlled offline run. [B1]
3. **DS1** Prevented duplicate job claims with PostgreSQL row locks and leases, verified with six simultaneous workers and six distinct claims. [T1]

## 4. Database Scale

**D1** · 2026-12-16 · PostgreSQL 18 · working tree at c100213 + edits. The first verified capture also establishes the initial historical peak. Use the dated snapshots for subsequent observations.

| Measure | Reported R1 | Verified D1 |
|---|---:|---:|
| Registered / stocked retailers | 142 / 78 | 142 / 78 |
| Catalog items / variants | 32,513 / 47,210 | 32,513 / 47,210 |
| Listings / historical observations | 513,315 / 513,332 | 513,315 / 513,332 |
| Match / pending | 316,382 / 196,933 | 316,382 / 196,933 |
| Active / inactive | 488,473 / 24,842 | 488,473 / 24,842 |
| Latest in stock, all statuses | 88,604 | 88,604 |
| Active in stock matched / pending | 36,706 / 39,725 | 36,706 / 39,725 |
| Successful jobs | 661 | 661 |
| Database size | 761 MB | 797,693,631 bytes, about 761 MiB |
| Game/category combinations | 23 | 23 game labels, 39 canonical combinations, 120 observed |

D1 counted 32,581 product rows including 68 TCG products without catalog links. These are a data quality issue. No cleanup was attempted. Zero duplicate identity groups or broken references were found in the specific checks in §18.

## 5. Retailer Coverage

D1 found 42 completed and 46 partial catalogs. A partial catalog may have zero persisted listings. Shopify supplied 71 stocked retailers and JSON-LD sitemaps supplied seven. WooCommerce is implemented and mock tested. Platform detection alone does not establish adapter support. See the dashboard for the complete platform distribution.

## 6. Trading Card Coverage

All observed domains, games and categories are discovered from catalog and listing data. Expand the dashboard for singles, sealed products, sports, games, non-sports collectibles, accessories and unresolved groups. Graded and promotional segments overlap those categories. D1 included 3,193 graded listings and 434 canonical promotional items. Segment item counts require a linked variant.

## 7. Ingestion Performance

| Evidence | Storage and method | Raw results |
|---|---|---|
| L1 reported live | Disposable, bounded | 167,790 unique offers, 180 requests, 34.4 seconds, 1,315 reported statements |
| L2 reported pilot | Persistent, five stores | 19,509 offers, 19,472 eligible, 37 pending, 9,802 ms, 24 requests, 105 estimated statements |
| L2 repeated store | Persistent | 1,380 ms, two requests, 140 historical writes skipped |
| B1 reproduced offline | Temporary PostgreSQL, three mock stores | 600 products, 1,200 offers per pass, 200 extracted and 1,000 revalidated on optimized refresh |

Never sum runs into inventory. L1 implies 4,877.62 unique offers/s and 932.17 per request. No live ingestion was run for this audit.

## 8. PostgreSQL Performance

B1 counted actual pg client query calls with a pool connection proxy. The benchmark's internal logical estimates were 6,006 → 43 initially and 6,006 → 35 on refresh. A query call can include multiple statements. Neither metric measures wire packets. Read-back counts are outside the timed stages. Per-stage latency distributions, process RSS, sampled busy connections, index scans and storage are in §2 and §17. D1 found 11 tables and 51 indexes.

## 9. Matching and Data Quality

D1 matched 61.64% of stored TCG listings. Category classification was 96.36%. These describe coverage only. Missing fields overlap. Unresolved or accessory categories (24,842) can also be inactive or pending. Stored listings are the normalized inventory proxy. Extraction failures never persisted are outside this denominator.

## 10. Cross-Retailer Comparison Coverage

D1 found 2,858 compatible USD groups across 2,404 products. Of these products, 2,403 singles had two or more sellers, 375 had three or more and none had five. Maximum coverage was four. Item-price spreads averaged 64.83 cents with a 40-cent median and a $34 maximum. Mean potential difference was 32.03%, with 1,938 products reaching 10% in at least one group. All 513,315 shipping prices were unknown. Delivered comparisons were unavailable. No customer savings were observed.

## 11. API Performance

Five universal card endpoints (`GET /api/cards`, `GET /api/cards/:id`, `GET /api/cards/:id/variants`, `GET /api/cards/:id/offers`, `GET /api/cards/:id/price-history`) alongside two product routes and `/health` pass isolated PostgreSQL HTTP integration tests [T1, T4]. Controlled local read-only benchmarks (`cd backend && npm run benchmark:api`, December 17, 2026, n=25 iterations after 3 warmups, Apple M1 MacBook Pro, 16 GB RAM, PostgreSQL 18.7, Node.js v22.12.0, local socket, 513,315 listings, 32,513 canonical items) measured [B2]:

| Endpoint / Workload | DB queries/req | p50 (ms) | p95 (ms) | Mean (ms) |
|---|---:|---:|---:|---:|
| `GET /api/cards?q=charizard&game=POKEMON&limit=20&page=1` | 1 | 10.60 | 52.98 | 16.68 |
| `GET /api/cards?domain=TCG&category=SINGLE&inStockOnly=true&currency=USD&sort=price_asc` | 1 | 170.40 | 216.46 | 172.41 |
| `GET /api/cards?limit=20&page=1` | 1 | 6.61 | 16.54 | 11.18 |
| `GET /api/cards?limit=20&page=100` | 1 | 8.21 | 12.96 | 8.80 |
| `GET /api/cards?limit=20&page=1000` | 1 | 28.03 | 32.31 | 28.15 |
| `GET /api/cards/:id` | 2 | 4.45 | 6.46 | 4.62 |
| `GET /api/cards/:id/variants` | 2 | 3.35 | 5.15 | 3.33 |
| `GET /api/cards/:id/offers` | 2 | 8.00 | 18.88 | 8.76 |
| `GET /api/cards/:id/price-history?limit=50&page=1` | 3 | 12.82 | 18.24 | 13.49 |

Before vs. after query optimization (set-based pre-pagination `sort_metrics` CTE in `cardRepository.ts` replacing 18,255 per-row lateral probes, plus additive `008_search_indexes.sql` with partial covering index `idx_listings_tcg_in_stock_priced` and `idx_tcg_items_name_sort`):

| Search Workload | Before p50 | After p50 | p50 Reduction | p50 Speedup | Before p95 | After p95 | p95 Reduction | p95 Speedup |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Filtered price search | 771.54 ms | 170.40 ms | 77.91% | 4.53× | 1245.97 ms | 216.46 ms | 82.63% | 5.76× |
| Default search (page 1) | 44.53 ms | 6.61 ms | 85.16% | 6.74× | 65.23 ms | 16.54 ms | 74.64% | 3.94× |
| Search page 100 | 63.28 ms | 8.21 ms | 87.03% | 7.71× | 77.06 ms | 12.96 ms | 83.18% | 5.95× |
| Search page 1000 | 66.81 ms | 28.03 ms | 58.05% | 2.38× | 87.61 ms | 32.31 ms | 63.12% | 2.71× |

Observed regressions and variance: `GET /api/cards?q=charizard&game=POKEMON` increased from `5.76 ms` p50 (`8.14 ms` p95) to `10.60 ms` p50 (`52.98 ms` p95) after adding `idx_tcg_items_name_sort` because PostgreSQL's planner switched from a `game = 'POKEMON'` Bitmap Heap Scan (`3.11 ms` EXPLAIN execution) to scanning `idx_tcg_items_name_sort` with post-index filtering (`17.24 ms` EXPLAIN execution). Minor single-digit millisecond variance was also observed on `GET /api/cards/:id/variants` (`1.84 → 3.35 ms` p50), `offers` (`4.77 → 8.00 ms` p50), and `price-history` (`5.63 → 12.82 ms` p50). `GET /api/cards/:id` query count dropped from `3` to `2` by skipping a redundant `EXISTS` check.

All 25-iteration runs represent single-client local socket latency, not multi-user production load testing. Raw JSON evidence is stored in `.metrics/api-benchmarks/2026-12-17T16-18-03.285Z-api.json`.

## 12. Reliability and Testing

**T1** · 2026-12-16 · Temporary PostgreSQL 18. Migration 001, 22/22 SQL cases, six repository suites, persistence and API suites produced 107 PASS lines including cleanup checks. Offline tests and the eight TCG checks passed. The API error test intentionally exercised a sanitized 500 response. CI evidence [C1] covers two successful runs only.

**T4** · 2026-12-17 · Isolated disposable schemas on PostgreSQL 18 + offline mocked-fetch suites. `test:api:cards` (multi-domain search across TCG/Sports/Non-Sports, BIGINT > `Number.MAX_SAFE_INTEGER`, SQL injection protection, compatible offer grouping, unknown shipping, stale >24h, missing price, inactive retailer exclusion, historical deltas), `test:scheduler` (configurable 12h/24h refresh intervals, dry-run, 304 `last_checked_at` freshness without history duplication, changed price observation, failed request non-freshness, HTTP 429 `Retry-After`, 403 access denial pause, duplicate active job prevention, concurrent claims, expired lease recovery, rollback, graceful abort), `test:tcg:db`, `test:tcg:comparison`, and all existing repository/offline suites passed with schema/pool cleanup verified.

## 13. Performance Optimization History

The date for H1 is the reporting date. Its original execution date, build and environment were not independently recovered. H1 reductions assume the reported pairings. B1 used the same synthetic catalog and update pattern on both paths. Legacy ran first. Single runs include warm-cache and instrumentation effects. Count reductions are separate from elapsed-time speedups.

| Date | Feature | Baseline | Optimized | Absolute improvement | Reduction | Speedup | Dataset | Method | Environment | Commit | Evidence |
|---|---|---:|---:|---:|---:|---:|---|---|---|---|---|
| 2026-12-16 | H1 initial ms | 916 | 129 | 787 | 85.92% | 7.10× | Unconfirmed | Reported offline | Unknown | Unknown | H1 |
| 2026-12-16 | H1 initial estimated SQL | 6006 | 40 | 5966 | 99.33% | — | Unconfirmed | Reported offline | Unknown | Unknown | H1 |
| 2026-12-16 | H1 initial requests | 36 | 14 | 22 | 61.11% | — | Unconfirmed | Reported offline | Unknown | Unknown | H1 |
| 2026-12-16 | H1 refresh ms | 706 | 53 | 653 | 92.49% | 13.32× | Unconfirmed | Reported offline | Unknown | Unknown | H1 |
| 2026-12-16 | H1 refresh estimated SQL | 6006 | 32 | 5974 | 99.47% | — | Unconfirmed | Reported offline | Unknown | Unknown | H1 |
| 2026-12-16 | H1 refresh requests | 33 | 5 | 28 | 84.85% | — | Unconfirmed | Reported offline | Unknown | Unknown | H1 |
| 2026-12-16 | H1 history writes | 1200 | 100 | 1100 | 91.67% | — | Unconfirmed | Reported offline | Unknown | Unknown | H1 |
| 2026-12-16 | B1 initial ms | 1327 | 143 | 1184 | 89.22% | 9.28× | 1,200 | Mock | macOS PG18 | c100213 + edits | B1 |
| 2026-12-16 | B1 initial pg calls | 5815 | 69 | 5746 | 98.81% | — | 1,200 | Mock | macOS PG18 | c100213 + edits | B1 |
| 2026-12-16 | B1 initial requests | 36 | 14 | 22 | 61.11% | — | 1,200 | Mock | macOS PG18 | c100213 + edits | B1 |
| 2026-12-16 | B1 refresh ms | 1155 | 64 | 1091 | 94.46% | 18.05× | 1,200 | Mock | macOS PG18 | c100213 + edits | B1 |
| 2026-12-16 | B1 refresh pg calls | 4815 | 64 | 4751 | 98.67% | — | 1,200 | Mock | macOS PG18 | c100213 + edits | B1 |
| 2026-12-16 | B1 refresh requests | 33 | 5 | 28 | 84.85% | — | 1,200 | Mock | macOS PG18 | c100213 + edits | B1 |
| 2026-12-16 | B1 history writes | 1200 | 100 | 1100 | 91.67% | — | 1,200 | Mock | macOS PG18 | c100213 + edits | B1 |
| 2026-12-17 | B2 filtered price_asc p50 ms | 772 | 170 | 602 | 77.98% | 4.54× | 513,315 | Read-only local API | macOS PG18 | 5637849 + edits | B2 |
| 2026-12-17 | B2 filtered price_asc p95 ms | 1246 | 216 | 1030 | 82.66% | 5.77× | 513,315 | Read-only local API | macOS PG18 | 5637849 + edits | B2 |
| 2026-12-17 | B2 default page 1 p50 ms | 45 | 7 | 38 | 84.44% | 6.43× | 32,513 | Read-only local API | macOS PG18 | 5637849 + edits | B2 |
| 2026-12-17 | B2 deep page 100 p50 ms | 63 | 8 | 55 | 87.30% | 7.88× | 32,513 | Read-only local API | macOS PG18 | 5637849 + edits | B2 |
| 2026-12-17 | B2 deep page 1000 p50 ms | 67 | 28 | 39 | 58.21% | 2.39× | 32,513 | Read-only local API | macOS PG18 | 5637849 + edits | B2 |
| 2026-12-17 | B2 default page 1 p95 ms | 65 | 17 | 48 | 73.85% | 3.82× | 32,513 | Read-only local API | macOS PG18 | 5637849 + edits | B2 |
| 2026-12-17 | B2 deep page 100 p95 ms | 77 | 13 | 64 | 83.12% | 5.92× | 32,513 | Read-only local API | macOS PG18 | 5637849 + edits | B2 |
| 2026-12-17 | B2 deep page 1000 p95 ms | 88 | 32 | 56 | 63.64% | 2.75× | 32,513 | Read-only local API | macOS PG18 | 5637849 + edits | B2 |

## 14. Engineering Milestones

- 2026-12-15 · d31d529 through 71800e5 · Added transactional persistence, worker recovery, immutable observations and PostgreSQL CI. [T1, C1]
- 2026-12-16 · 6e8533e · Added two searchable product API routes. [T1]
- 2026-12-16 · c100213 + uncommitted changes · Audited the universal catalog and added read-only aggregate snapshots and opt-in mock telemetry. [D1, B1]
- 2026-12-16T20:10:24.607Z [859f28fec679] · 513315 listings · 513332 observations · 316382 matched
- 2026-12-16 · c100213 + uncommitted universal ingestion audit · Fresh PostgreSQL 18 migrations 001–006 produced 11 tables and 51 indexes. Seven TCG persistence checks passed, including exact job ownership, stale and tied observations, 304 freshness and identity reset. Offline comparison rejected incompatible parallels and autographs. [T3]
- 2026-12-17T16:22:27.199Z [3c3c31034b31] · 513315 listings · 513332 observations · 316382 matched
- 2026-12-17 · 5637849 + uncommitted card search/comparison/refresh milestone · Applied additive migrations 007–008 (refresh scheduler columns/partial unique job index + search/in-stock covering indexes), launched 5 universal `/api/cards` endpoints and retailer-aware `priceRefreshScheduler.ts` with 429 `Retry-After`, jittered backoff, access-denial pause, dry-run, and graceful shutdown; verified backup restoreability and passed all unit, PostgreSQL integration, and read-only API benchmarks. [B2, T4]
<!-- milestones -->

## 15. Technical Interview Stories

Dates reflect the implementation commit or working-tree verification. Tests establish the safeguard. They do not establish that a production incident occurred. Paths below are relative to src. Technologies for all rows are TypeScript and PostgreSQL unless specified.

| Date / revision | Problem and cause | Solution and tradeoff | Measured result and verification | Related files |
|---|---|---|---|---|
| Dec 15 2026 · 3a93da9 | Two creators can miss the same product | Unique conflict handling and bounded rereads cost extra round trips | One product identity under concurrent creation [T1] | repositories/productRepository.ts |
| Dec 15 2026 · 3a93da9 | Partial acquisition can strand clients | Track acquisitions and settle workers before release, increasing failure latency | All clients returned in injected failure test [T1] | scripts/testProductRepository.ts |
| Dec 15 2026 · 3a93da9 | Brand cleanup could delete unrelated rows | Disposable search paths add setup work | One unrelated control survived [T1] | scripts/testProductRepository.ts |
| Dec 15 2026 · 3a93da9 | Failed statements abort transactions | Roll back before reuse, discard broken clients at reconnect cost | Recovery and duplicate-safe transaction tests passed [T1] | scripts/testProductRepository.ts |
| Dec 15 2026 · 0e62e63 | Changed offer identity could inherit a match | Reset links for review, increasing pending work | Six upserts retained one newest listing [T1] | repositories/listingRepository.ts |
| Dec 15 2026 · 71800e5 | Timestamp ties let price ordering disagree with listing identity | Reject conflicting observations, sacrificing ambiguous history | Older and equal-time conflicts left rankings unchanged [T1] | services/productPersistenceService.ts, scripts/testProductPersistence.ts |
| Dec 15 2026 · 89684b3 | Job replay can duplicate history | Immutable listing/job key permits one observation per pair | Six submissions yielded one row [T1] | repositories/priceHistoryRepository.ts |
| Dec 15 2026 · 8e452d5 | Expired workers can submit after reclaim | Check attempt, owner and lease, adding renewal traffic | Six distinct claims and stale-worker rejection [T1] | repositories/scrapeJobRepository.ts |
| Dec 16 2026 · c100213 + edits | Per-offer SQL dominated database calls | Batch writes require more memory | 5,815 to 69 initial pg calls [B1] | services/tcgPersistenceService.ts |
| Dec 16 2026 · c100213 + edits | Interrupted pagination loses progress | Continue from checkpoints and detect repeats, retaining cursor state | Three scan outcomes tested with mocks [T2] | ingestion/tcgCatalogRunner.ts, scripts/testTcgIngestion.ts |
| Dec 16 2026 · c100213 + edits | Full refresh repeated unchanged writes | Conditional HTTP and change detection retain cache state | 1,100 fewer writes per refresh [B1] | ingestion/tcgHttpClient.ts, services/tcgPersistenceService.ts |
| Dec 17 2026 · 5637849 + edits | Filtered `price_asc` ran 18,255 lateral rollups before `LIMIT 20` | Set-based pre-pagination sort aggregation + partial covering index `idx_listings_tcg_in_stock_priced` | p50 dropped 771.54 ms → 170.40 ms (4.53×), p95 1,245.97 ms → 216.46 ms (5.76×) [B2] | repositories/cardRepository.ts, migrations/008_search_indexes.sql |
| Dec 17 2026 · 5637849 + edits | Mixed unknown/known shipping can mislead cheapest price rankings | Separate `itemPriceCents` from `deliveredPriceCents` (`null` when unknown) and reuse `compareTcgOffers` | Zero false free-shipping rankings; verified across compatible/stale/zero-price cases [T4] | services/cardComparisonService.ts, scripts/testCardApi.ts |
| Dec 17 2026 · 5637849 + edits | Uncoordinated refreshes risk duplicate jobs and host bans | DB partial unique index `uq_scrape_jobs_active_retailer_target`, shared `PoliteHttpClient` budgets, 429 `Retry-After`, jittered backoff, access-denial pause | Duplicate job prevention, 304 freshness, and 429/403 controls verified [T4] | services/priceRefreshScheduler.ts, migrations/007_refresh_scheduler.sql |

## 16. Role-Specific Resume Bullets

# Resume-Ready Engineering Achievements

Complete inventory, including the three entries in §3. Select by ID to avoid repeating a claim.

| Role | Evidence-linked achievement |
|---|---|
| Backend Engineering | BE1 in §3 |
| Software Engineering | SE1 · Validated database and API reliability with 107 passing checks across schema, repository, persistence and API tests, including failure cleanup. [T1] |
| Database Engineering | DB1 in §3 |
| Database Engineering | DB2 · Enforced immutable observation keys in PostgreSQL, collapsing six simultaneous retries into one historical record. [T1] |
| Data Engineering | DE1 · Modeled 47,210 variants across 32,513 catalog items to preserve distinctions across 23 game labels. [D1] |
| Data Engineering | DE2 · Filtered offers by stock, freshness and compatible identity to isolate 2,858 cross-store comparison groups. [D1] |
| Data Engineering | DE3 · Applied change detection to avoid 1,100 of 1,200 history writes in an offline refresh. [B1] |
| Performance Optimization | PO1 · Cut refresh time from 1,155 to 64 ms in a single offline 1,200-offer benchmark using conditional requests and batch writes. [B1] |
| System Design | SD1 · Integrated three storefront adapters behind a normalization pipeline with mock tests spanning games, sports and non-sports collectibles. [T2, S1] |
| Distributed Systems | DS1 in §3 |
| API Development | API1 · Delivered two Express product endpoints with pagination, search and BIGINT-safe IDs, verified through isolated HTTP integration tests. [T1] |
| API Development | API2 · Built five universal trading card REST endpoints (search, detail, variants, offer comparison, price history) using parameterized PostgreSQL queries, Zod validation, and 1–3 queries per request, achieving 3.4–12.8 ms p50 on lookup/comparison/history routes on 513,315 listings. [B2, T4] |
| Performance Optimization | PO2 · Cut filtered price-sorted search p95 latency by 82.63% (1,245.97 ms to 216.46 ms) and default page-1 search p50 by 85.16% (44.53 ms to 6.61 ms) on 513,315 PostgreSQL listings via set-based sort aggregation and additive partial covering indexes. [B2] |
| Distributed Systems | DS2 · Implemented a retailer-aware background refresh scheduler reusing PostgreSQL `SKIP LOCKED` leases, conditional HTTP (`304`), shared per-retailer request budgets, `Retry-After`, jittered backoff, and access-denial pausing. [T4] |

**Top five backend** · DB1, DS1, BE1, API1, DB2

**Top five data** · BE1, DE1, DE2, DE3, PO1

Machine learning remains planned. No verified achievement yet.

## 17. Historical Snapshots

R1, H1 and L1 are reported baselines in §§4, 7 and 13. Archived dashboards below retain original measurements. Each ID references its private JSON file prefix.

<!-- archive -->
<!-- record d70d3ef4dd8aa3d7af768fc4702fc217f7d4b9d1ff7e7cde8fe1b2264db8ab5d -->
<!-- {"id":"859f28fec679b9b9a84ffb6fbd0ec43ddeeecc1d9a38edc8b82251a1aff856e9","source":"v1-a69b589a3e831b3b","date":"2026-12-16T20:10:24.607Z","metrics":{"retailers":142,"products":32581,"items":32513,"variants":47210,"promo_items":434,"all_listings":513315,"observations":513332,"succeeded":661,"failed":0,"cancelled":0,"jobs":661,"unlinked_tcg_products":68,"unlinked_tcg_variants":0,"duplicate_offers":0,"duplicate_observations":0,"duplicate_items":0,"duplicate_variants":0,"orphan_observations":0,"orphan_listings":0,"orphan_jobs":0,"orphan_variants":0,"database_bytes":797693631,"listings":513315,"stocked_retailers":78,"active":488473,"inactive":24842,"in_stock":88604,"out_of_stock":424711,"unknown_stock":0,"available":76431,"available_matched":36706,"available_pending":39725,"matched":316382,"pending":196933,"rejected":0,"uncertain":0,"excluded":24842,"missing_game":24834,"missing_category":18690,"missing_card_name":0,"missing_set":46616,"missing_number":79135,"missing_finish":27500,"missing_condition":30972,"missing_grade":0,"missing_language":149155,"missing_currency":0,"unknown_shipping":513315,"graded_listings":3193,"stale_available":0,"price_changes":17,"price_drops":17,"restocks":0},"raw":"9c777c1c943f2b51ef040110ee3e78164fe43e861dff6ba6dad8c7ca089dbcc8"} -->
<details><summary>2026-12-16T20:10:24.607Z · 859f28fec679</summary>

First comparable capture.

<!-- view -->
2026-12-16T20:10:24.607Z · PostgreSQL 180007 · c1002131c1dc061f0492a56aba3a62521c33d087 + uncommitted changes

| Stores | With inventory | Items | Variants | Listings | History | Comparisons |
|---|---|---|---|---|---|---|
| 142 | 78 | 32513 | 47210 | 513315 | 513332 | 2858 |

| Metric | Value |
|---|---|
| completed | 42 |
| partial | 46 |
| completionPct | 29.58 |
| jobSuccessPct | 100 |
| matchCoveragePct | 61.64 |
| classificationPct | 96.36 |
| competingProducts | 2404 |
| cards2 | 2403 |
| cards3 | 375 |
| cards5 | 0 |
| maxStores | 4 |
| canonicalGames | 23 |
| canonicalCombinations | 39 |
| observedCombinations | 120 |

<details><summary>Scale, inventory, quality and history</summary>

| Metric | Value |
|---|---|
| retailers | 142 |
| products | 32581 |
| items | 32513 |
| variants | 47210 |
| promo_items | 434 |
| all_listings | 513315 |
| observations | 513332 |
| succeeded | 661 |
| failed | 0 |
| cancelled | 0 |
| jobs | 661 |
| unlinked_tcg_products | 68 |
| unlinked_tcg_variants | 0 |
| duplicate_offers | 0 |
| duplicate_observations | 0 |
| duplicate_items | 0 |
| duplicate_variants | 0 |
| orphan_observations | 0 |
| orphan_listings | 0 |
| orphan_jobs | 0 |
| orphan_variants | 0 |
| database_bytes | 797693631 |
| listings | 513315 |
| stocked_retailers | 78 |
| active | 488473 |
| inactive | 24842 |
| in_stock | 88604 |
| out_of_stock | 424711 |
| unknown_stock | 0 |
| available | 76431 |
| available_matched | 36706 |
| available_pending | 39725 |
| matched | 316382 |
| pending | 196933 |
| rejected | 0 |
| uncertain | 0 |
| excluded | 24842 |
| missing_game | 24834 |
| missing_category | 18690 |
| missing_card_name | 0 |
| missing_set | 46616 |
| missing_number | 79135 |
| missing_finish | 27500 |
| missing_condition | 30972 |
| missing_grade | 0 |
| missing_language | 149155 |
| missing_currency | 0 |
| unknown_shipping | 513315 |
| graded_listings | 3193 |
| stale_available | 0 |
| price_changes | 17 |
| price_drops | 17 |
| restocks | 0 |

</details>

<details><summary>Storefronts</summary>

| Platform | Registered | Stocked | Complete | Partial |
|---|---|---|---|---|
| CRYSTALCOMMERCE | 2 | 0 | 0 | 0 |
| JSON_LD_SITEMAP | 16 | 7 | 0 | 16 |
| SHOPIFY | 71 | 71 | 42 | 29 |
| UNKNOWN | 52 | 0 | 0 | 0 |
| WOOCOMMERCE | 1 | 0 | 0 | 1 |

</details>

<details><summary>All catalog and listing combinations</summary>

| Domain | Game | Category | Items | Variants | Listings | Stores | Available | Match | Pending | Groups |
|---|---|---|---|---|---|---|---|---|---|---|
| NON_SPORTS | ANIME_CARDS | ACCESSORY | 0 | 0 | 8 | 3 | 0 | 0 | 8 | 0 |
| NON_SPORTS | ANIME_CARDS | SEALED | 59 | 59 | 235 | 19 | 125 | 59 | 176 | 0 |
| NON_SPORTS | ANIME_CARDS | SINGLE | 0 | 0 | 396 | 4 | 219 | 0 | 396 | 0 |
| NON_SPORTS | ANIME_CARDS | UNKNOWN | 0 | 0 | 108 | 10 | 0 | 0 | 108 | 0 |
| NON_SPORTS | COMIC_CARDS | SEALED | 0 | 0 | 5 | 3 | 3 | 0 | 5 | 0 |
| NON_SPORTS | COMIC_CARDS | SINGLE | 0 | 0 | 28 | 2 | 24 | 0 | 28 | 0 |
| NON_SPORTS | COMIC_CARDS | UNKNOWN | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | SEALED | 0 | 0 | 4 | 2 | 1 | 0 | 4 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | SINGLE | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | UNKNOWN | 0 | 0 | 2 | 2 | 0 | 0 | 2 | 0 |
| SPORTS | BASEBALL | ACCESSORY | 0 | 0 | 7 | 3 | 0 | 0 | 7 | 0 |
| SPORTS | BASEBALL | SEALED | 0 | 0 | 95 | 8 | 28 | 0 | 95 | 0 |
| SPORTS | BASEBALL | SINGLE | 0 | 0 | 728 | 2 | 122 | 0 | 728 | 0 |
| SPORTS | BASEBALL | UNKNOWN | 0 | 0 | 33 | 5 | 0 | 0 | 33 | 0 |
| SPORTS | BASKETBALL | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| SPORTS | BASKETBALL | SEALED | 0 | 0 | 98 | 7 | 38 | 0 | 98 | 0 |
| SPORTS | BASKETBALL | SINGLE | 0 | 0 | 672 | 5 | 175 | 0 | 672 | 0 |
| SPORTS | BASKETBALL | UNKNOWN | 0 | 0 | 117 | 4 | 0 | 0 | 117 | 0 |
| SPORTS | FOOTBALL | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| SPORTS | FOOTBALL | SEALED | 0 | 0 | 78 | 6 | 34 | 0 | 78 | 0 |
| SPORTS | FOOTBALL | SINGLE | 0 | 0 | 401 | 4 | 111 | 0 | 401 | 0 |
| SPORTS | FOOTBALL | UNKNOWN | 0 | 0 | 22 | 6 | 0 | 0 | 22 | 0 |
| SPORTS | FORMULA_1 | SEALED | 0 | 0 | 8 | 3 | 1 | 0 | 8 | 0 |
| SPORTS | FORMULA_1 | SINGLE | 0 | 0 | 133 | 2 | 74 | 0 | 133 | 0 |
| SPORTS | FORMULA_1 | UNKNOWN | 0 | 0 | 11 | 2 | 0 | 0 | 11 | 0 |
| SPORTS | HOCKEY | ACCESSORY | 0 | 0 | 3 | 1 | 0 | 0 | 3 | 0 |
| SPORTS | HOCKEY | SEALED | 0 | 0 | 51 | 5 | 35 | 0 | 51 | 0 |
| SPORTS | HOCKEY | SINGLE | 0 | 0 | 489 | 4 | 34 | 0 | 489 | 0 |
| SPORTS | HOCKEY | UNKNOWN | 0 | 0 | 9 | 2 | 0 | 0 | 9 | 0 |
| SPORTS | SOCCER | SEALED | 3 | 3 | 65 | 6 | 17 | 3 | 62 | 0 |
| SPORTS | SOCCER | SINGLE | 0 | 0 | 347 | 3 | 237 | 0 | 347 | 0 |
| SPORTS | SOCCER | UNKNOWN | 0 | 0 | 54 | 6 | 0 | 0 | 54 | 0 |
| SPORTS | UFC | SEALED | 0 | 0 | 14 | 3 | 3 | 0 | 14 | 0 |
| SPORTS | UFC | SINGLE | 0 | 0 | 19 | 1 | 18 | 0 | 19 | 0 |
| SPORTS | UFC | UNKNOWN | 0 | 0 | 14 | 1 | 0 | 0 | 14 | 0 |
| SPORTS | WRESTLING | SEALED | 0 | 0 | 13 | 2 | 4 | 0 | 13 | 0 |
| SPORTS | WRESTLING | SINGLE | 0 | 0 | 499 | 3 | 110 | 0 | 499 | 0 |
| SPORTS | WRESTLING | UNKNOWN | 0 | 0 | 4 | 3 | 0 | 0 | 4 | 0 |
| TCG | ALTERED | SEALED | 2 | 2 | 28 | 4 | 10 | 2 | 26 | 0 |
| TCG | ALTERED | UNKNOWN | 0 | 0 | 7 | 2 | 0 | 0 | 7 | 0 |
| TCG | CARDFIGHT_VANGUARD | SEALED | 4 | 4 | 27 | 7 | 18 | 4 | 23 | 0 |
| TCG | CARDFIGHT_VANGUARD | SINGLE | 2 | 2 | 582 | 7 | 398 | 10 | 572 | 0 |
| TCG | CARDFIGHT_VANGUARD | UNKNOWN | 0 | 0 | 25 | 8 | 0 | 0 | 25 | 0 |
| TCG | CYBERPUNK | ACCESSORY | 0 | 0 | 2 | 1 | 0 | 0 | 2 | 0 |
| TCG | CYBERPUNK | SEALED | 5 | 5 | 22 | 8 | 14 | 5 | 17 | 0 |
| TCG | CYBERPUNK | SINGLE | 0 | 0 | 730 | 5 | 124 | 0 | 730 | 0 |
| TCG | CYBERPUNK | UNKNOWN | 0 | 0 | 226 | 8 | 0 | 0 | 226 | 0 |
| TCG | DIGIMON | ACCESSORY | 0 | 0 | 4 | 1 | 0 | 0 | 4 | 0 |
| TCG | DIGIMON | SEALED | 45 | 45 | 459 | 17 | 78 | 304 | 155 | 0 |
| TCG | DIGIMON | SINGLE | 117 | 117 | 1481 | 10 | 147 | 904 | 577 | 0 |
| TCG | DIGIMON | UNKNOWN | 0 | 0 | 763 | 10 | 0 | 0 | 763 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | SEALED | 2 | 2 | 31 | 8 | 9 | 2 | 29 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | SINGLE | 154 | 164 | 1759 | 8 | 72 | 1650 | 109 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | UNKNOWN | 0 | 0 | 4 | 2 | 0 | 0 | 4 | 0 |
| TCG | DRAGON_BALL_SUPER | ACCESSORY | 0 | 0 | 2 | 2 | 0 | 0 | 2 | 0 |
| TCG | DRAGON_BALL_SUPER | SEALED | 1 | 1 | 18 | 10 | 8 | 1 | 17 | 0 |
| TCG | DRAGON_BALL_SUPER | SINGLE | 179 | 179 | 2980 | 8 | 54 | 2769 | 211 | 0 |
| TCG | DRAGON_BALL_SUPER | UNKNOWN | 0 | 0 | 21 | 5 | 0 | 0 | 21 | 0 |
| TCG | FINAL_FANTASY_TCG | SEALED | 1 | 1 | 12 | 6 | 6 | 1 | 11 | 0 |
| TCG | FINAL_FANTASY_TCG | UNKNOWN | 0 | 0 | 8 | 3 | 0 | 0 | 8 | 0 |
| TCG | FLESH_AND_BLOOD | ACCESSORY | 0 | 0 | 95 | 4 | 0 | 0 | 95 | 0 |
| TCG | FLESH_AND_BLOOD | SEALED | 57 | 57 | 1152 | 13 | 109 | 267 | 885 | 0 |
| TCG | FLESH_AND_BLOOD | SINGLE | 1068 | 1115 | 14204 | 12 | 1582 | 5138 | 9066 | 0 |
| TCG | FLESH_AND_BLOOD | UNKNOWN | 0 | 0 | 49 | 5 | 0 | 0 | 49 | 0 |
| TCG | GRAND_ARCHIVE | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | GRAND_ARCHIVE | SEALED | 2 | 2 | 32 | 7 | 18 | 2 | 30 | 0 |
| TCG | GRAND_ARCHIVE | UNKNOWN | 0 | 0 | 9 | 4 | 0 | 0 | 9 | 0 |
| TCG | GUNDAM | ACCESSORY | 0 | 0 | 36 | 6 | 0 | 0 | 36 | 0 |
| TCG | GUNDAM | SEALED | 58 | 58 | 145 | 17 | 65 | 58 | 87 | 0 |
| TCG | GUNDAM | SINGLE | 88 | 88 | 530 | 15 | 307 | 90 | 440 | 1 |
| TCG | GUNDAM | UNKNOWN | 0 | 0 | 345 | 16 | 0 | 0 | 345 | 0 |
| TCG | LORCANA | ACCESSORY | 0 | 0 | 90 | 10 | 0 | 0 | 90 | 0 |
| TCG | LORCANA | SEALED | 25 | 25 | 275 | 22 | 152 | 25 | 250 | 0 |
| TCG | LORCANA | SINGLE | 2479 | 4442 | 56484 | 24 | 3719 | 55258 | 1226 | 880 |
| TCG | LORCANA | UNKNOWN | 0 | 0 | 1033 | 17 | 0 | 0 | 1033 | 0 |
| TCG | MTG | ACCESSORY | 0 | 0 | 953 | 26 | 0 | 0 | 953 | 0 |
| TCG | MTG | SEALED | 389 | 390 | 3053 | 39 | 996 | 1485 | 1568 | 1 |
| TCG | MTG | SINGLE | 17340 | 29681 | 254068 | 36 | 46888 | 189737 | 64331 | 1962 |
| TCG | MTG | UNKNOWN | 0 | 0 | 1482 | 19 | 0 | 0 | 1482 | 0 |
| TCG | ONE_PIECE | ACCESSORY | 0 | 0 | 157 | 19 | 0 | 0 | 157 | 0 |
| TCG | ONE_PIECE | SEALED | 254 | 254 | 2157 | 34 | 244 | 1468 | 689 | 0 |
| TCG | ONE_PIECE | SINGLE | 1050 | 1059 | 12391 | 29 | 1587 | 5322 | 7069 | 9 |
| TCG | ONE_PIECE | UNKNOWN | 0 | 0 | 3353 | 29 | 0 | 0 | 3353 | 0 |
| TCG | POKEMON | ACCESSORY | 0 | 0 | 314 | 23 | 0 | 0 | 314 | 0 |
| TCG | POKEMON | SEALED | 447 | 447 | 3819 | 36 | 1319 | 785 | 3034 | 0 |
| TCG | POKEMON | SINGLE | 5267 | 5328 | 59671 | 28 | 10337 | 23834 | 35837 | 0 |
| TCG | POKEMON | UNKNOWN | 0 | 0 | 924 | 30 | 0 | 0 | 924 | 0 |
| TCG | RIFTBOUND | ACCESSORY | 0 | 0 | 133 | 11 | 0 | 0 | 133 | 0 |
| TCG | RIFTBOUND | SEALED | 20 | 20 | 78 | 15 | 34 | 22 | 56 | 0 |
| TCG | RIFTBOUND | SINGLE | 90 | 91 | 21104 | 17 | 268 | 100 | 21004 | 0 |
| TCG | RIFTBOUND | UNKNOWN | 0 | 0 | 262 | 19 | 0 | 0 | 262 | 0 |
| TCG | SHADOWVERSE_EVOLVE | SEALED | 4 | 4 | 9 | 3 | 4 | 4 | 5 | 0 |
| TCG | SHADOWVERSE_EVOLVE | SINGLE | 556 | 556 | 2780 | 1 | 0 | 2780 | 0 | 0 |
| TCG | SHADOWVERSE_EVOLVE | UNKNOWN | 0 | 0 | 6 | 1 | 0 | 0 | 6 | 0 |
| TCG | SORCERY | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | SORCERY | SEALED | 0 | 0 | 3 | 3 | 1 | 0 | 3 | 0 |
| TCG | SORCERY | SINGLE | 1 | 1 | 1215 | 2 | 0 | 10 | 1205 | 0 |
| TCG | STAR_TREK | ACCESSORY | 0 | 0 | 55 | 5 | 0 | 0 | 55 | 0 |
| TCG | STAR_TREK | SEALED | 0 | 0 | 20 | 4 | 11 | 0 | 20 | 0 |
| TCG | STAR_TREK | SINGLE | 0 | 0 | 16 | 2 | 4 | 0 | 16 | 0 |
| TCG | STAR_TREK | UNKNOWN | 0 | 0 | 16 | 6 | 0 | 0 | 16 | 0 |
| TCG | STAR_WARS_UNLIMITED | ACCESSORY | 0 | 0 | 48 | 4 | 0 | 0 | 48 | 0 |
| TCG | STAR_WARS_UNLIMITED | SEALED | 5 | 5 | 79 | 12 | 12 | 51 | 28 | 0 |
| TCG | STAR_WARS_UNLIMITED | SINGLE | 967 | 969 | 8165 | 8 | 110 | 7938 | 227 | 0 |
| TCG | STAR_WARS_UNLIMITED | UNKNOWN | 0 | 0 | 26 | 4 | 0 | 0 | 26 | 0 |
| TCG | UNION_ARENA | SEALED | 13 | 13 | 73 | 12 | 29 | 13 | 60 | 0 |
| TCG | UNION_ARENA | SINGLE | 34 | 34 | 144 | 4 | 33 | 34 | 110 | 0 |
| TCG | UNION_ARENA | UNKNOWN | 0 | 0 | 19 | 6 | 0 | 0 | 19 | 0 |
| TCG | UNKNOWN | ACCESSORY | 0 | 0 | 4202 | 31 | 0 | 0 | 4202 | 0 |
| TCG | UNKNOWN | SEALED | 0 | 0 | 1020 | 30 | 567 | 0 | 1020 | 0 |
| TCG | UNKNOWN | SINGLE | 0 | 0 | 10030 | 30 | 4167 | 0 | 10030 | 0 |
| TCG | UNKNOWN | UNKNOWN | 0 | 0 | 9582 | 36 | 0 | 0 | 9582 | 0 |
| TCG | WEISS_SCHWARZ | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | WEISS_SCHWARZ | SEALED | 28 | 28 | 54 | 11 | 24 | 28 | 26 | 0 |
| TCG | WEISS_SCHWARZ | SINGLE | 644 | 644 | 8262 | 4 | 11 | 8249 | 13 | 0 |
| TCG | WEISS_SCHWARZ | UNKNOWN | 0 | 0 | 26 | 6 | 0 | 0 | 26 | 0 |
| TCG | YUGIOH | ACCESSORY | 0 | 0 | 38 | 8 | 0 | 0 | 38 | 0 |
| TCG | YUGIOH | SEALED | 132 | 132 | 1027 | 22 | 239 | 890 | 137 | 0 |
| TCG | YUGIOH | SINGLE | 921 | 1183 | 13905 | 15 | 1242 | 7080 | 6825 | 5 |
| TCG | YUGIOH | UNKNOWN | 0 | 0 | 129 | 18 | 0 | 0 | 129 | 0 |

</details>

<details><summary>Overlapping graded and promotional segments</summary>

| Domain | Game | Category | Items | Variants | Listings | Stores | Available | Match | Pending | Groups |
|---|---|---|---|---|---|---|---|---|---|---|
| NON_SPORTS | ANIME_CARDS | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| NON_SPORTS | COMIC_CARDS | GRADED | 0 | 0 | 3 | 1 | 1 | 0 | 3 | 0 |
| SPORTS | BASKETBALL | GRADED | 0 | 0 | 13 | 1 | 2 | 0 | 13 | 0 |
| SPORTS | FORMULA_1 | GRADED | 0 | 0 | 7 | 1 | 6 | 0 | 7 | 0 |
| SPORTS | SOCCER | GRADED | 0 | 0 | 4 | 1 | 4 | 0 | 4 | 0 |
| SPORTS | UFC | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| SPORTS | WRESTLING | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | GRADED | 0 | 0 | 7 | 4 | 4 | 0 | 7 | 0 |
| TCG | DRAGON_BALL_SUPER | GRADED | 0 | 0 | 24 | 4 | 17 | 0 | 24 | 0 |
| TCG | FLESH_AND_BLOOD | PROMO | 74 | 74 | 377 | 7 | 46 | 377 | 0 | 0 |
| TCG | GUNDAM | GRADED | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | LORCANA | GRADED | 0 | 0 | 12 | 4 | 8 | 0 | 12 | 0 |
| TCG | LORCANA | PROMO | 90 | 92 | 872 | 9 | 15 | 872 | 0 | 0 |
| TCG | MTG | GRADED | 0 | 0 | 28 | 3 | 13 | 0 | 28 | 0 |
| TCG | MTG | PROMO | 88 | 155 | 822 | 12 | 58 | 822 | 0 | 1 |
| TCG | ONE_PIECE | GRADED | 1 | 1 | 240 | 9 | 116 | 1 | 239 | 0 |
| TCG | ONE_PIECE | PROMO | 2 | 2 | 2 | 2 | 1 | 2 | 0 | 0 |
| TCG | POKEMON | GRADED | 4 | 4 | 2611 | 13 | 853 | 4 | 2607 | 0 |
| TCG | POKEMON | PROMO | 153 | 154 | 905 | 9 | 25 | 905 | 0 | 0 |
| TCG | RIFTBOUND | GRADED | 0 | 0 | 7 | 3 | 4 | 0 | 7 | 0 |
| TCG | SHADOWVERSE_EVOLVE | PROMO | 26 | 26 | 130 | 1 | 0 | 130 | 0 | 0 |
| TCG | UNION_ARENA | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| TCG | UNKNOWN | GRADED | 0 | 0 | 204 | 8 | 116 | 0 | 204 | 0 |
| TCG | WEISS_SCHWARZ | GRADED | 0 | 0 | 11 | 1 | 11 | 0 | 11 | 0 |
| TCG | WEISS_SCHWARZ | PROMO | 1 | 1 | 15 | 2 | 0 | 15 | 0 | 0 |
| TCG | YUGIOH | GRADED | 0 | 0 | 17 | 3 | 12 | 0 | 17 | 0 |

</details>

<details><summary>Schema, storage and scans</summary>

| Table | Bytes | Index bytes |
|---|---|---|
| catalog_scan_checkpoints | 25231360 | 32768 |
| listings | 350576640 | 264306688 |
| pokemon_card_prints | 8192 | 32768 |
| pokemon_card_variants | 8192 | 16384 |
| price_history | 51978240 | 55132160 |
| product_variants | 8544256 | 4521984 |
| products | 3219456 | 1843200 |
| retailers | 106496 | 32768 |
| scrape_jobs | 229376 | 344064 |
| tcg_item_variants | 4743168 | 3350528 |
| tcg_items | 6676480 | 6881280 |

| Index | Bytes | Scans |
|---|---|---|
| catalog_scan_checkpoints_pkey | 16384 | 0 |
| idx_listings_active_matched | 5210112 | 0 |
| idx_listings_pending_queue | 2088960 | 2 |
| idx_listings_pending_review | 1998848 | 6 |
| idx_listings_pokemon_active_matched | 8192 | 0 |
| idx_listings_reference | 4087808 | 5 |
| idx_listings_retailer_scope_active | 5341184 | 53 |
| idx_listings_retailer_url | 111935488 | 232 |
| idx_listings_search_active_match | 21037056 | 0 |
| idx_listings_tcg_active_matched | 17661952 | 6 |
| idx_listings_tcg_pending_review | 2408448 | 1 |
| idx_listings_variant | 6488064 | 15 |
| idx_pokemon_card_prints_name | 8192 | 0 |
| idx_pokemon_card_prints_number | 8192 | 0 |
| idx_price_history_job_retailer | 4366336 | 14 |
| idx_price_history_latest | 22003712 | 14 |
| idx_products_model | 8192 | 0 |
| idx_scrape_jobs_pending | 16384 | 661 |
| idx_scrape_jobs_retailer | 49152 | 50 |
| idx_scrape_jobs_running | 16384 | 525 |
| idx_tcg_items_domain_game_num | 909312 | 2 |
| idx_tcg_items_name | 1736704 | 48084 |
| idx_tcg_items_number | 614400 | 0 |
| idx_tcg_items_player | 8192 | 0 |
| listings_pkey | 13721600 | 1 |
| pokemon_card_prints_pkey | 8192 | 35 |
| pokemon_card_variants_pkey | 8192 | 0 |
| price_history_pkey | 11550720 | 3 |
| product_variants_pkey | 1081344 | 3 |
| products_pkey | 770048 | 25 |
| retailers_pkey | 16384 | 517052 |
| scrape_jobs_pkey | 40960 | 257993 |
| tcg_item_variants_pkey | 1073152 | 14 |
| tcg_items_pkey | 745472 | 153305 |
| uq_catalog_scan_retailer | 16384 | 962 |
| uq_listings_id_retailer | 19111936 | 513360 |
| uq_listings_retailer_offer | 53084160 | 591497 |
| uq_pokemon_card_prints_identity | 8192 | 0 |
| uq_pokemon_card_variants_identity | 8192 | 0 |
| uq_price_history_listing_job | 17211392 | 513337 |
| uq_product_variants_electronics_identity | 8192 | 0 |
| uq_product_variants_id_product_type | 1933312 | 680052 |
| uq_product_variants_id_type | 1499136 | 3 |
| uq_products_electronics_identity | 8192 | 0 |
| uq_products_id_type | 1056768 | 126945 |
| uq_retailers_slug | 16384 | 710 |
| uq_scrape_jobs_id_retailer | 65536 | 258861 |
| uq_scrape_jobs_schedule | 155648 | 661 |
| uq_tcg_item_variants_identity | 2277376 | 98054 |
| uq_tcg_items_sealed_identity | 212992 | 1556 |
| uq_tcg_items_single_identity | 2654208 | 31070 |

</details>

<details><summary>Engineering inventory</summary>

| Metric | Value |
|---|---|
| repositories | 6 |
| services | 6 |
| adapters | 3 |
| routes | 2 |
| health | 1 |
| migrations | 6 |
| workflows | 1 |
| scripts | 20 |
| sqlSuites | 5 |
| integrationSuites | 16 |
| namedCases | 133 |
| integrationCases | 122 |
| concurrency | 11 |
| transaction | 9 |
| integrity | 20 |
| regression | 1 |
| tables | 11 |
| indexes | 51 |

</details>

<details><summary>USD potential spreads and anonymous store scores</summary>

| Basis | Groups | Mean cents | Median cents | Max cents | Mean potential % | Products at 10%+ |
|---|---|---|---|---|---|---|
| Item | 2858 | 64.83 | 40 | 3400 | 32.03 | 1938 |
| Delivered | 0 | — | — | — | — | 0 |

| Groups | Lowest including ties | Lowest % |
|---|---|---|
| 1130 | 798 | 70.62 |
| 963 | 151 | 15.68 |
| 847 | 359 | 42.38 |
| 810 | 29 | 3.58 |
| 722 | 572 | 79.22 |
| 674 | 536 | 79.53 |
| 530 | 380 | 71.7 |
| 374 | 207 | 55.35 |
| 29 | 10 | 34.48 |
| 14 | 14 | 100 |
| 8 | 0 | 0 |
| 5 | 0 | 0 |
| 4 | 4 | 100 |
| 4 | 2 | 50 |
| 2 | 1 | 50 |
| 1 | 1 | 100 |
| 1 | 0 | 0 |

</details>

<details><summary>Offline benchmark · 2026-12-16T19:53:02.640Z · c1002131c1dc061f0492a56aba3a62521c33d087 + edits</summary>

darwin / Node v22.12.0 / peak process RSS 151696 KiB

| Phase | Unit | Before | After | Saved | Reduction % | Speedup |
|---|---|---|---|---|---|---|
| Initial | ms | 1327 | 143 | 1184 | 89.22 | 9.28 |
| Initial | requests | 36 | 14 | 22 | 61.11 | — |
| Initial | calls | 5815 | 69 | 5746 | 98.81 | — |
| Initial | estimatedSQL | 6006 | 43 | 5963 | 99.28 | — |
| Initial | writes | 1200 | 1200 | 0 | 0 | — |
| Initial | bytes | 270588 | 270279 | 309 | 0.11 | — |
| Refresh | ms | 1155 | 64 | 1091 | 94.46 | 18.05 |
| Refresh | requests | 33 | 5 | 28 | 84.85 | — |
| Refresh | calls | 4815 | 64 | 4751 | 98.67 | — |
| Refresh | estimatedSQL | 6006 | 35 | 5971 | 99.42 | — |
| Refresh | writes | 1200 | 100 | 1100 | 91.67 | — |
| Refresh | bytes | 270534 | 43716 | 226818 | 83.84 | — |

| Metric | Legacy initial | Legacy refresh | Optimized initial | Optimized refresh |
|---|---|---|---|---|
| ms | 1327 | 1155 | 143 | 64 |
| products | 600 | 600 | 600 | 100 |
| extracted | 1200 | 1200 | 1200 | 200 |
| unique | 1200 | 1200 | 1200 | 200 |
| revalidated | 0 | 0 | 0 | 1000 |
| handled | 1200 | 1200 | 1200 | 1200 |
| writes | 1200 | 1200 | 1200 | 100 |
| requests | 36 | 33 | 14 | 5 |
| http304 | 0 | 0 | 0 | 2 |
| bytes | 270588 | 270534 | 270279 | 43716 |
| avgBytes | 7516.33 | 8198 | 19305.64 | 8743.2 |
| successPct | 100 | 100 | 100 | 100 |
| failurePct | 0 | 0 | 0 | 0 |
| retryPct | 0 | 0 | 0 | 0 |
| conditionalHitPct | 0 | 0 | 0 | 40 |
| productsSec | 452.15 | 519.48 | 4195.8 | 1562.5 |
| offersSec | 904.3 | 1038.96 | 8391.61 | 3125 |
| perRequest | 33.33 | 36.36 | 85.71 | 40 |
| uniquePer100 | 3333.33 | 3636.36 | 8571.43 | 4000 |
| duplicates | 0 | 0 | 0 | 0 |
| reusedPct | 0 | 0 | 0 | 83.33 |
| estimatedSQL | 6006 | 6006 | 43 | 35 |
| calls | 5815 | 4815 | 69 | 64 |
| callsPer1000 | 4845.83 | 4012.5 | 57.5 | 53.33 |
| estimatedPer1000 | 5005 | 5005 | 35.83 | 29.17 |
| deadlocks | 0 | 0 | 0 | 0 |
| maxBusy | 1 | 1 | 1 | 1 |
| initialListingsPerWriteSecond | 2469.47 | — | 25753.31 | — |

| Phase | Sample ms | n | p50 | p95 | p99 |
|---|---|---|---|---|---|
| LEGACY_INITIAL | query | 5815 | 0.1653 | 0.4138 | 0.5035 |
| LEGACY_INITIAL | transaction | 3 | 431.1104 | — | — |
| LEGACY_INITIAL | listingWrite | 1200 | 0.3929 | 0.4834 | 0.5635 |
| LEGACY_REFRESH | query | 4815 | 0.1738 | 0.4199 | 0.51 |
| LEGACY_REFRESH | transaction | 3 | 439.4172 | — | — |
| LEGACY_REFRESH | listingWrite | 1200 | 0.3908 | 0.4756 | 0.612 |
| OPTIMIZED_INITIAL | query | 69 | 0.3199 | 14.043 | — |
| OPTIMIZED_INITIAL | transaction | 8 | 1.5482 | — | — |
| OPTIMIZED_INITIAL | listingWrite | 3 | 19.0806 | — | — |
| OPTIMIZED_REFRESH | query | 64 | 0.2963 | 3.265 | — |
| OPTIMIZED_REFRESH | transaction | 8 | 1.4992 | — | — |
| OPTIMIZED_REFRESH | listingWrite | 1 | — | — | — |

</details>
<!-- /view -->

</details>
<!-- /record -->
<!-- record 08d8ff9c68a15f8b7bab852712939493fb1afc3804fa692a738e299c250ce7c5 -->
<!-- {"id":"3c3c31034b3125ea9ad17d5c9009cf890d1e80b3cc27dd61422984adc2783749","source":"v1-a69b589a3e831b3b","date":"2026-12-17T16:22:27.199Z","metrics":{"retailers":142,"products":32581,"items":32513,"variants":47210,"promo_items":434,"all_listings":513315,"observations":513332,"succeeded":661,"failed":0,"cancelled":0,"jobs":661,"unlinked_tcg_products":68,"unlinked_tcg_variants":0,"duplicate_offers":0,"duplicate_observations":0,"duplicate_items":0,"duplicate_variants":0,"orphan_observations":0,"orphan_listings":0,"orphan_jobs":0,"orphan_variants":0,"database_bytes":802264767,"listings":513315,"stocked_retailers":78,"active":488473,"inactive":24842,"in_stock":88604,"out_of_stock":424711,"unknown_stock":0,"available":76431,"available_matched":36706,"available_pending":39725,"matched":316382,"pending":196933,"rejected":0,"uncertain":0,"excluded":24842,"missing_game":24834,"missing_category":18690,"missing_card_name":0,"missing_set":46616,"missing_number":79135,"missing_finish":27500,"missing_condition":30972,"missing_grade":0,"missing_language":149155,"missing_currency":0,"unknown_shipping":513315,"graded_listings":3193,"stale_available":0,"price_changes":17,"price_drops":17,"restocks":0},"raw":"f8cb01d08f3d5559fd597cef76e4f241f8a675fdb5c0d5e2a76203f4ee07815f"} -->
<details><summary>2026-12-17T16:22:27.199Z · 3c3c31034b31</summary>

| Metric | Previous | Current | Growth % |
|---|---|---|---|
| retailers | 142 | 142 | 0 |
| stocked_retailers | 78 | 78 | 0 |
| items | 32513 | 32513 | 0 |
| variants | 47210 | 47210 | 0 |
| listings | 513315 | 513315 | 0 |
| observations | 513332 | 513332 | 0 |
| matched | 316382 | 316382 | 0 |
| available | 76431 | 76431 | 0 |
| succeeded | 661 | 661 | 0 |

<!-- view -->
2026-12-17T16:22:27.199Z · PostgreSQL 180007 · 5637849228b2d47a68d88235a3e1711454533671 + uncommitted changes

| Stores | With inventory | Items | Variants | Listings | History | Comparisons |
|---|---|---|---|---|---|---|
| 142 | 78 | 32513 | 47210 | 513315 | 513332 | 2858 |

| Metric | Value |
|---|---|
| completed | 42 |
| partial | 46 |
| completionPct | 29.58 |
| jobSuccessPct | 100 |
| matchCoveragePct | 61.64 |
| classificationPct | 96.36 |
| competingProducts | 2404 |
| cards2 | 2403 |
| cards3 | 375 |
| cards5 | 0 |
| maxStores | 4 |
| canonicalGames | 23 |
| canonicalCombinations | 39 |
| observedCombinations | 120 |

<details><summary>Scale, inventory, quality and history</summary>

| Metric | Value |
|---|---|
| retailers | 142 |
| products | 32581 |
| items | 32513 |
| variants | 47210 |
| promo_items | 434 |
| all_listings | 513315 |
| observations | 513332 |
| succeeded | 661 |
| failed | 0 |
| cancelled | 0 |
| jobs | 661 |
| unlinked_tcg_products | 68 |
| unlinked_tcg_variants | 0 |
| duplicate_offers | 0 |
| duplicate_observations | 0 |
| duplicate_items | 0 |
| duplicate_variants | 0 |
| orphan_observations | 0 |
| orphan_listings | 0 |
| orphan_jobs | 0 |
| orphan_variants | 0 |
| database_bytes | 802264767 |
| listings | 513315 |
| stocked_retailers | 78 |
| active | 488473 |
| inactive | 24842 |
| in_stock | 88604 |
| out_of_stock | 424711 |
| unknown_stock | 0 |
| available | 76431 |
| available_matched | 36706 |
| available_pending | 39725 |
| matched | 316382 |
| pending | 196933 |
| rejected | 0 |
| uncertain | 0 |
| excluded | 24842 |
| missing_game | 24834 |
| missing_category | 18690 |
| missing_card_name | 0 |
| missing_set | 46616 |
| missing_number | 79135 |
| missing_finish | 27500 |
| missing_condition | 30972 |
| missing_grade | 0 |
| missing_language | 149155 |
| missing_currency | 0 |
| unknown_shipping | 513315 |
| graded_listings | 3193 |
| stale_available | 0 |
| price_changes | 17 |
| price_drops | 17 |
| restocks | 0 |

</details>

<details><summary>Storefronts</summary>

| Platform | Registered | Stocked | Complete | Partial |
|---|---|---|---|---|
| CRYSTALCOMMERCE | 2 | 0 | 0 | 0 |
| JSON_LD_SITEMAP | 16 | 7 | 0 | 16 |
| SHOPIFY | 71 | 71 | 42 | 29 |
| UNKNOWN | 52 | 0 | 0 | 0 |
| WOOCOMMERCE | 1 | 0 | 0 | 1 |

</details>

<details><summary>All catalog and listing combinations</summary>

| Domain | Game | Category | Items | Variants | Listings | Stores | Available | Match | Pending | Groups |
|---|---|---|---|---|---|---|---|---|---|---|
| NON_SPORTS | ANIME_CARDS | ACCESSORY | 0 | 0 | 8 | 3 | 0 | 0 | 8 | 0 |
| NON_SPORTS | ANIME_CARDS | SEALED | 59 | 59 | 235 | 19 | 125 | 59 | 176 | 0 |
| NON_SPORTS | ANIME_CARDS | SINGLE | 0 | 0 | 396 | 4 | 219 | 0 | 396 | 0 |
| NON_SPORTS | ANIME_CARDS | UNKNOWN | 0 | 0 | 108 | 10 | 0 | 0 | 108 | 0 |
| NON_SPORTS | COMIC_CARDS | SEALED | 0 | 0 | 5 | 3 | 3 | 0 | 5 | 0 |
| NON_SPORTS | COMIC_CARDS | SINGLE | 0 | 0 | 28 | 2 | 24 | 0 | 28 | 0 |
| NON_SPORTS | COMIC_CARDS | UNKNOWN | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | SEALED | 0 | 0 | 4 | 2 | 1 | 0 | 4 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | SINGLE | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| NON_SPORTS | ENTERTAINMENT_CARDS | UNKNOWN | 0 | 0 | 2 | 2 | 0 | 0 | 2 | 0 |
| SPORTS | BASEBALL | ACCESSORY | 0 | 0 | 7 | 3 | 0 | 0 | 7 | 0 |
| SPORTS | BASEBALL | SEALED | 0 | 0 | 95 | 8 | 28 | 0 | 95 | 0 |
| SPORTS | BASEBALL | SINGLE | 0 | 0 | 728 | 2 | 122 | 0 | 728 | 0 |
| SPORTS | BASEBALL | UNKNOWN | 0 | 0 | 33 | 5 | 0 | 0 | 33 | 0 |
| SPORTS | BASKETBALL | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| SPORTS | BASKETBALL | SEALED | 0 | 0 | 98 | 7 | 38 | 0 | 98 | 0 |
| SPORTS | BASKETBALL | SINGLE | 0 | 0 | 672 | 5 | 175 | 0 | 672 | 0 |
| SPORTS | BASKETBALL | UNKNOWN | 0 | 0 | 117 | 4 | 0 | 0 | 117 | 0 |
| SPORTS | FOOTBALL | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| SPORTS | FOOTBALL | SEALED | 0 | 0 | 78 | 6 | 34 | 0 | 78 | 0 |
| SPORTS | FOOTBALL | SINGLE | 0 | 0 | 401 | 4 | 111 | 0 | 401 | 0 |
| SPORTS | FOOTBALL | UNKNOWN | 0 | 0 | 22 | 6 | 0 | 0 | 22 | 0 |
| SPORTS | FORMULA_1 | SEALED | 0 | 0 | 8 | 3 | 1 | 0 | 8 | 0 |
| SPORTS | FORMULA_1 | SINGLE | 0 | 0 | 133 | 2 | 74 | 0 | 133 | 0 |
| SPORTS | FORMULA_1 | UNKNOWN | 0 | 0 | 11 | 2 | 0 | 0 | 11 | 0 |
| SPORTS | HOCKEY | ACCESSORY | 0 | 0 | 3 | 1 | 0 | 0 | 3 | 0 |
| SPORTS | HOCKEY | SEALED | 0 | 0 | 51 | 5 | 35 | 0 | 51 | 0 |
| SPORTS | HOCKEY | SINGLE | 0 | 0 | 489 | 4 | 34 | 0 | 489 | 0 |
| SPORTS | HOCKEY | UNKNOWN | 0 | 0 | 9 | 2 | 0 | 0 | 9 | 0 |
| SPORTS | SOCCER | SEALED | 3 | 3 | 65 | 6 | 17 | 3 | 62 | 0 |
| SPORTS | SOCCER | SINGLE | 0 | 0 | 347 | 3 | 237 | 0 | 347 | 0 |
| SPORTS | SOCCER | UNKNOWN | 0 | 0 | 54 | 6 | 0 | 0 | 54 | 0 |
| SPORTS | UFC | SEALED | 0 | 0 | 14 | 3 | 3 | 0 | 14 | 0 |
| SPORTS | UFC | SINGLE | 0 | 0 | 19 | 1 | 18 | 0 | 19 | 0 |
| SPORTS | UFC | UNKNOWN | 0 | 0 | 14 | 1 | 0 | 0 | 14 | 0 |
| SPORTS | WRESTLING | SEALED | 0 | 0 | 13 | 2 | 4 | 0 | 13 | 0 |
| SPORTS | WRESTLING | SINGLE | 0 | 0 | 499 | 3 | 110 | 0 | 499 | 0 |
| SPORTS | WRESTLING | UNKNOWN | 0 | 0 | 4 | 3 | 0 | 0 | 4 | 0 |
| TCG | ALTERED | SEALED | 2 | 2 | 28 | 4 | 10 | 2 | 26 | 0 |
| TCG | ALTERED | UNKNOWN | 0 | 0 | 7 | 2 | 0 | 0 | 7 | 0 |
| TCG | CARDFIGHT_VANGUARD | SEALED | 4 | 4 | 27 | 7 | 18 | 4 | 23 | 0 |
| TCG | CARDFIGHT_VANGUARD | SINGLE | 2 | 2 | 582 | 7 | 398 | 10 | 572 | 0 |
| TCG | CARDFIGHT_VANGUARD | UNKNOWN | 0 | 0 | 25 | 8 | 0 | 0 | 25 | 0 |
| TCG | CYBERPUNK | ACCESSORY | 0 | 0 | 2 | 1 | 0 | 0 | 2 | 0 |
| TCG | CYBERPUNK | SEALED | 5 | 5 | 22 | 8 | 14 | 5 | 17 | 0 |
| TCG | CYBERPUNK | SINGLE | 0 | 0 | 730 | 5 | 124 | 0 | 730 | 0 |
| TCG | CYBERPUNK | UNKNOWN | 0 | 0 | 226 | 8 | 0 | 0 | 226 | 0 |
| TCG | DIGIMON | ACCESSORY | 0 | 0 | 4 | 1 | 0 | 0 | 4 | 0 |
| TCG | DIGIMON | SEALED | 45 | 45 | 459 | 17 | 78 | 304 | 155 | 0 |
| TCG | DIGIMON | SINGLE | 117 | 117 | 1481 | 10 | 147 | 904 | 577 | 0 |
| TCG | DIGIMON | UNKNOWN | 0 | 0 | 763 | 10 | 0 | 0 | 763 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | SEALED | 2 | 2 | 31 | 8 | 9 | 2 | 29 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | SINGLE | 154 | 164 | 1759 | 8 | 72 | 1650 | 109 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | UNKNOWN | 0 | 0 | 4 | 2 | 0 | 0 | 4 | 0 |
| TCG | DRAGON_BALL_SUPER | ACCESSORY | 0 | 0 | 2 | 2 | 0 | 0 | 2 | 0 |
| TCG | DRAGON_BALL_SUPER | SEALED | 1 | 1 | 18 | 10 | 8 | 1 | 17 | 0 |
| TCG | DRAGON_BALL_SUPER | SINGLE | 179 | 179 | 2980 | 8 | 54 | 2769 | 211 | 0 |
| TCG | DRAGON_BALL_SUPER | UNKNOWN | 0 | 0 | 21 | 5 | 0 | 0 | 21 | 0 |
| TCG | FINAL_FANTASY_TCG | SEALED | 1 | 1 | 12 | 6 | 6 | 1 | 11 | 0 |
| TCG | FINAL_FANTASY_TCG | UNKNOWN | 0 | 0 | 8 | 3 | 0 | 0 | 8 | 0 |
| TCG | FLESH_AND_BLOOD | ACCESSORY | 0 | 0 | 95 | 4 | 0 | 0 | 95 | 0 |
| TCG | FLESH_AND_BLOOD | SEALED | 57 | 57 | 1152 | 13 | 109 | 267 | 885 | 0 |
| TCG | FLESH_AND_BLOOD | SINGLE | 1068 | 1115 | 14204 | 12 | 1582 | 5138 | 9066 | 0 |
| TCG | FLESH_AND_BLOOD | UNKNOWN | 0 | 0 | 49 | 5 | 0 | 0 | 49 | 0 |
| TCG | GRAND_ARCHIVE | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | GRAND_ARCHIVE | SEALED | 2 | 2 | 32 | 7 | 18 | 2 | 30 | 0 |
| TCG | GRAND_ARCHIVE | UNKNOWN | 0 | 0 | 9 | 4 | 0 | 0 | 9 | 0 |
| TCG | GUNDAM | ACCESSORY | 0 | 0 | 36 | 6 | 0 | 0 | 36 | 0 |
| TCG | GUNDAM | SEALED | 58 | 58 | 145 | 17 | 65 | 58 | 87 | 0 |
| TCG | GUNDAM | SINGLE | 88 | 88 | 530 | 15 | 307 | 90 | 440 | 1 |
| TCG | GUNDAM | UNKNOWN | 0 | 0 | 345 | 16 | 0 | 0 | 345 | 0 |
| TCG | LORCANA | ACCESSORY | 0 | 0 | 90 | 10 | 0 | 0 | 90 | 0 |
| TCG | LORCANA | SEALED | 25 | 25 | 275 | 22 | 152 | 25 | 250 | 0 |
| TCG | LORCANA | SINGLE | 2479 | 4442 | 56484 | 24 | 3719 | 55258 | 1226 | 880 |
| TCG | LORCANA | UNKNOWN | 0 | 0 | 1033 | 17 | 0 | 0 | 1033 | 0 |
| TCG | MTG | ACCESSORY | 0 | 0 | 953 | 26 | 0 | 0 | 953 | 0 |
| TCG | MTG | SEALED | 389 | 390 | 3053 | 39 | 996 | 1485 | 1568 | 1 |
| TCG | MTG | SINGLE | 17340 | 29681 | 254068 | 36 | 46888 | 189737 | 64331 | 1962 |
| TCG | MTG | UNKNOWN | 0 | 0 | 1482 | 19 | 0 | 0 | 1482 | 0 |
| TCG | ONE_PIECE | ACCESSORY | 0 | 0 | 157 | 19 | 0 | 0 | 157 | 0 |
| TCG | ONE_PIECE | SEALED | 254 | 254 | 2157 | 34 | 244 | 1468 | 689 | 0 |
| TCG | ONE_PIECE | SINGLE | 1050 | 1059 | 12391 | 29 | 1587 | 5322 | 7069 | 9 |
| TCG | ONE_PIECE | UNKNOWN | 0 | 0 | 3353 | 29 | 0 | 0 | 3353 | 0 |
| TCG | POKEMON | ACCESSORY | 0 | 0 | 314 | 23 | 0 | 0 | 314 | 0 |
| TCG | POKEMON | SEALED | 447 | 447 | 3819 | 36 | 1319 | 785 | 3034 | 0 |
| TCG | POKEMON | SINGLE | 5267 | 5328 | 59671 | 28 | 10337 | 23834 | 35837 | 0 |
| TCG | POKEMON | UNKNOWN | 0 | 0 | 924 | 30 | 0 | 0 | 924 | 0 |
| TCG | RIFTBOUND | ACCESSORY | 0 | 0 | 133 | 11 | 0 | 0 | 133 | 0 |
| TCG | RIFTBOUND | SEALED | 20 | 20 | 78 | 15 | 34 | 22 | 56 | 0 |
| TCG | RIFTBOUND | SINGLE | 90 | 91 | 21104 | 17 | 268 | 100 | 21004 | 0 |
| TCG | RIFTBOUND | UNKNOWN | 0 | 0 | 262 | 19 | 0 | 0 | 262 | 0 |
| TCG | SHADOWVERSE_EVOLVE | SEALED | 4 | 4 | 9 | 3 | 4 | 4 | 5 | 0 |
| TCG | SHADOWVERSE_EVOLVE | SINGLE | 556 | 556 | 2780 | 1 | 0 | 2780 | 0 | 0 |
| TCG | SHADOWVERSE_EVOLVE | UNKNOWN | 0 | 0 | 6 | 1 | 0 | 0 | 6 | 0 |
| TCG | SORCERY | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | SORCERY | SEALED | 0 | 0 | 3 | 3 | 1 | 0 | 3 | 0 |
| TCG | SORCERY | SINGLE | 1 | 1 | 1215 | 2 | 0 | 10 | 1205 | 0 |
| TCG | STAR_TREK | ACCESSORY | 0 | 0 | 55 | 5 | 0 | 0 | 55 | 0 |
| TCG | STAR_TREK | SEALED | 0 | 0 | 20 | 4 | 11 | 0 | 20 | 0 |
| TCG | STAR_TREK | SINGLE | 0 | 0 | 16 | 2 | 4 | 0 | 16 | 0 |
| TCG | STAR_TREK | UNKNOWN | 0 | 0 | 16 | 6 | 0 | 0 | 16 | 0 |
| TCG | STAR_WARS_UNLIMITED | ACCESSORY | 0 | 0 | 48 | 4 | 0 | 0 | 48 | 0 |
| TCG | STAR_WARS_UNLIMITED | SEALED | 5 | 5 | 79 | 12 | 12 | 51 | 28 | 0 |
| TCG | STAR_WARS_UNLIMITED | SINGLE | 967 | 969 | 8165 | 8 | 110 | 7938 | 227 | 0 |
| TCG | STAR_WARS_UNLIMITED | UNKNOWN | 0 | 0 | 26 | 4 | 0 | 0 | 26 | 0 |
| TCG | UNION_ARENA | SEALED | 13 | 13 | 73 | 12 | 29 | 13 | 60 | 0 |
| TCG | UNION_ARENA | SINGLE | 34 | 34 | 144 | 4 | 33 | 34 | 110 | 0 |
| TCG | UNION_ARENA | UNKNOWN | 0 | 0 | 19 | 6 | 0 | 0 | 19 | 0 |
| TCG | UNKNOWN | ACCESSORY | 0 | 0 | 4202 | 31 | 0 | 0 | 4202 | 0 |
| TCG | UNKNOWN | SEALED | 0 | 0 | 1020 | 30 | 567 | 0 | 1020 | 0 |
| TCG | UNKNOWN | SINGLE | 0 | 0 | 10030 | 30 | 4167 | 0 | 10030 | 0 |
| TCG | UNKNOWN | UNKNOWN | 0 | 0 | 9582 | 36 | 0 | 0 | 9582 | 0 |
| TCG | WEISS_SCHWARZ | ACCESSORY | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | WEISS_SCHWARZ | SEALED | 28 | 28 | 54 | 11 | 24 | 28 | 26 | 0 |
| TCG | WEISS_SCHWARZ | SINGLE | 644 | 644 | 8262 | 4 | 11 | 8249 | 13 | 0 |
| TCG | WEISS_SCHWARZ | UNKNOWN | 0 | 0 | 26 | 6 | 0 | 0 | 26 | 0 |
| TCG | YUGIOH | ACCESSORY | 0 | 0 | 38 | 8 | 0 | 0 | 38 | 0 |
| TCG | YUGIOH | SEALED | 132 | 132 | 1027 | 22 | 239 | 890 | 137 | 0 |
| TCG | YUGIOH | SINGLE | 921 | 1183 | 13905 | 15 | 1242 | 7080 | 6825 | 5 |
| TCG | YUGIOH | UNKNOWN | 0 | 0 | 129 | 18 | 0 | 0 | 129 | 0 |

</details>

<details><summary>Overlapping graded and promotional segments</summary>

| Domain | Game | Category | Items | Variants | Listings | Stores | Available | Match | Pending | Groups |
|---|---|---|---|---|---|---|---|---|---|---|
| NON_SPORTS | ANIME_CARDS | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| NON_SPORTS | COMIC_CARDS | GRADED | 0 | 0 | 3 | 1 | 1 | 0 | 3 | 0 |
| SPORTS | BASKETBALL | GRADED | 0 | 0 | 13 | 1 | 2 | 0 | 13 | 0 |
| SPORTS | FORMULA_1 | GRADED | 0 | 0 | 7 | 1 | 6 | 0 | 7 | 0 |
| SPORTS | SOCCER | GRADED | 0 | 0 | 4 | 1 | 4 | 0 | 4 | 0 |
| SPORTS | UFC | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| SPORTS | WRESTLING | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| TCG | DRAGON_BALL_FUSION_WORLD | GRADED | 0 | 0 | 7 | 4 | 4 | 0 | 7 | 0 |
| TCG | DRAGON_BALL_SUPER | GRADED | 0 | 0 | 24 | 4 | 17 | 0 | 24 | 0 |
| TCG | FLESH_AND_BLOOD | PROMO | 74 | 74 | 377 | 7 | 46 | 377 | 0 | 0 |
| TCG | GUNDAM | GRADED | 0 | 0 | 1 | 1 | 0 | 0 | 1 | 0 |
| TCG | LORCANA | GRADED | 0 | 0 | 12 | 4 | 8 | 0 | 12 | 0 |
| TCG | LORCANA | PROMO | 90 | 92 | 872 | 9 | 15 | 872 | 0 | 0 |
| TCG | MTG | GRADED | 0 | 0 | 28 | 3 | 13 | 0 | 28 | 0 |
| TCG | MTG | PROMO | 88 | 155 | 822 | 12 | 58 | 822 | 0 | 1 |
| TCG | ONE_PIECE | GRADED | 1 | 1 | 240 | 9 | 116 | 1 | 239 | 0 |
| TCG | ONE_PIECE | PROMO | 2 | 2 | 2 | 2 | 1 | 2 | 0 | 0 |
| TCG | POKEMON | GRADED | 4 | 4 | 2611 | 13 | 853 | 4 | 2607 | 0 |
| TCG | POKEMON | PROMO | 153 | 154 | 905 | 9 | 25 | 905 | 0 | 0 |
| TCG | RIFTBOUND | GRADED | 0 | 0 | 7 | 3 | 4 | 0 | 7 | 0 |
| TCG | SHADOWVERSE_EVOLVE | PROMO | 26 | 26 | 130 | 1 | 0 | 130 | 0 | 0 |
| TCG | UNION_ARENA | GRADED | 0 | 0 | 1 | 1 | 1 | 0 | 1 | 0 |
| TCG | UNKNOWN | GRADED | 0 | 0 | 204 | 8 | 116 | 0 | 204 | 0 |
| TCG | WEISS_SCHWARZ | GRADED | 0 | 0 | 11 | 1 | 11 | 0 | 11 | 0 |
| TCG | WEISS_SCHWARZ | PROMO | 1 | 1 | 15 | 2 | 0 | 15 | 0 | 0 |
| TCG | YUGIOH | GRADED | 0 | 0 | 17 | 3 | 12 | 0 | 17 | 0 |

</details>

<details><summary>Schema, storage and scans</summary>

| Table | Bytes | Index bytes |
|---|---|---|
| catalog_scan_checkpoints | 25231360 | 32768 |
| listings | 350576640 | 266493952 |
| pokemon_card_prints | 8192 | 32768 |
| pokemon_card_variants | 8192 | 16384 |
| price_history | 51978240 | 55132160 |
| product_variants | 8544256 | 4521984 |
| products | 3219456 | 1843200 |
| retailers | 106496 | 49152 |
| scrape_jobs | 229376 | 352256 |
| tcg_item_variants | 4743168 | 3350528 |
| tcg_items | 6676480 | 8658944 |

| Index | Bytes | Scans |
|---|---|---|
| catalog_scan_checkpoints_pkey | 16384 | 0 |
| idx_listings_active_matched | 5210112 | 2588076 |
| idx_listings_pending_queue | 2088960 | 2 |
| idx_listings_pending_review | 1998848 | 9 |
| idx_listings_pokemon_active_matched | 8192 | 0 |
| idx_listings_reference | 4087808 | 10 |
| idx_listings_retailer_scope_active | 5341184 | 53 |
| idx_listings_retailer_url | 111935488 | 4462 |
| idx_listings_search_active_match | 21037056 | 6 |
| idx_listings_tcg_active_matched | 17661952 | 953510 |
| idx_listings_tcg_in_stock_priced | 2187264 | 114 |
| idx_listings_tcg_pending_review | 2408448 | 1 |
| idx_listings_variant | 6488064 | 4047 |
| idx_pokemon_card_prints_name | 8192 | 0 |
| idx_pokemon_card_prints_number | 8192 | 0 |
| idx_price_history_job_retailer | 4366336 | 27 |
| idx_price_history_latest | 22003712 | 488 |
| idx_products_model | 8192 | 0 |
| idx_retailers_refresh_due | 16384 | 0 |
| idx_scrape_jobs_pending | 16384 | 661 |
| idx_scrape_jobs_retailer | 49152 | 66 |
| idx_scrape_jobs_running | 16384 | 525 |
| idx_tcg_items_domain_game_num | 909312 | 682 |
| idx_tcg_items_name | 1736704 | 48084 |
| idx_tcg_items_name_sort | 1777664 | 170 |
| idx_tcg_items_number | 614400 | 0 |
| idx_tcg_items_player | 8192 | 0 |
| listings_pkey | 13721600 | 1 |
| pokemon_card_prints_pkey | 8192 | 35 |
| pokemon_card_variants_pkey | 8192 | 0 |
| price_history_pkey | 11550720 | 3 |
| product_variants_pkey | 1081344 | 7 |
| products_pkey | 770048 | 25 |
| retailers_pkey | 16384 | 8918462 |
| scrape_jobs_pkey | 40960 | 257993 |
| tcg_item_variants_pkey | 1073152 | 6474 |
| tcg_items_pkey | 745472 | 3290189 |
| uq_catalog_scan_retailer | 16384 | 971 |
| uq_listings_id_retailer | 19111936 | 513722 |
| uq_listings_retailer_offer | 53084160 | 592069 |
| uq_pokemon_card_prints_identity | 8192 | 0 |
| uq_pokemon_card_variants_identity | 8192 | 0 |
| uq_price_history_listing_job | 17211392 | 527026 |
| uq_product_variants_electronics_identity | 8192 | 0 |
| uq_product_variants_id_product_type | 1933312 | 1574804 |
| uq_product_variants_id_type | 1499136 | 7 |
| uq_products_electronics_identity | 8192 | 0 |
| uq_products_id_type | 1056768 | 126963 |
| uq_retailers_slug | 16384 | 710 |
| uq_scrape_jobs_active_retailer_target | 8192 | 1 |
| uq_scrape_jobs_id_retailer | 65536 | 258869 |
| uq_scrape_jobs_schedule | 155648 | 661 |
| uq_tcg_item_variants_identity | 2277376 | 2627918 |
| uq_tcg_items_sealed_identity | 212992 | 1561 |
| uq_tcg_items_single_identity | 2654208 | 31070 |

</details>

<details><summary>Engineering inventory</summary>

| Metric | Value |
|---|---|
| repositories | 7 |
| services | 8 |
| adapters | 3 |
| routes | 7 |
| health | 1 |
| migrations | 8 |
| workflows | 1 |
| scripts | 22 |
| sqlSuites | 5 |
| integrationSuites | 17 |
| namedCases | 152 |
| integrationCases | 131 |
| concurrency | 12 |
| transaction | 10 |
| integrity | 21 |
| regression | 1 |
| tables | 11 |
| indexes | 55 |

</details>

<details><summary>USD potential spreads and anonymous store scores</summary>

| Basis | Groups | Mean cents | Median cents | Max cents | Mean potential % | Products at 10%+ |
|---|---|---|---|---|---|---|
| Item | 2858 | 64.83 | 40 | 3400 | 32.03 | 1938 |
| Delivered | 0 | — | — | — | — | 0 |

| Groups | Lowest including ties | Lowest % |
|---|---|---|
| 1130 | 798 | 70.62 |
| 963 | 151 | 15.68 |
| 847 | 359 | 42.38 |
| 810 | 29 | 3.58 |
| 722 | 572 | 79.22 |
| 674 | 536 | 79.53 |
| 530 | 380 | 71.7 |
| 374 | 207 | 55.35 |
| 29 | 10 | 34.48 |
| 14 | 14 | 100 |
| 8 | 0 | 0 |
| 5 | 0 | 0 |
| 4 | 4 | 100 |
| 4 | 2 | 50 |
| 2 | 1 | 50 |
| 1 | 1 | 100 |
| 1 | 0 | 0 |

</details>

<details><summary>Offline benchmark · 2026-12-16T19:53:02.640Z · c1002131c1dc061f0492a56aba3a62521c33d087 + edits</summary>

darwin / Node v22.12.0 / peak process RSS 151696 KiB

| Phase | Unit | Before | After | Saved | Reduction % | Speedup |
|---|---|---|---|---|---|---|
| Initial | ms | 1327 | 143 | 1184 | 89.22 | 9.28 |
| Initial | requests | 36 | 14 | 22 | 61.11 | — |
| Initial | calls | 5815 | 69 | 5746 | 98.81 | — |
| Initial | estimatedSQL | 6006 | 43 | 5963 | 99.28 | — |
| Initial | writes | 1200 | 1200 | 0 | 0 | — |
| Initial | bytes | 270588 | 270279 | 309 | 0.11 | — |
| Refresh | ms | 1155 | 64 | 1091 | 94.46 | 18.05 |
| Refresh | requests | 33 | 5 | 28 | 84.85 | — |
| Refresh | calls | 4815 | 64 | 4751 | 98.67 | — |
| Refresh | estimatedSQL | 6006 | 35 | 5971 | 99.42 | — |
| Refresh | writes | 1200 | 100 | 1100 | 91.67 | — |
| Refresh | bytes | 270534 | 43716 | 226818 | 83.84 | — |

| Metric | Legacy initial | Legacy refresh | Optimized initial | Optimized refresh |
|---|---|---|---|---|
| ms | 1327 | 1155 | 143 | 64 |
| products | 600 | 600 | 600 | 100 |
| extracted | 1200 | 1200 | 1200 | 200 |
| unique | 1200 | 1200 | 1200 | 200 |
| revalidated | 0 | 0 | 0 | 1000 |
| handled | 1200 | 1200 | 1200 | 1200 |
| writes | 1200 | 1200 | 1200 | 100 |
| requests | 36 | 33 | 14 | 5 |
| http304 | 0 | 0 | 0 | 2 |
| bytes | 270588 | 270534 | 270279 | 43716 |
| avgBytes | 7516.33 | 8198 | 19305.64 | 8743.2 |
| successPct | 100 | 100 | 100 | 100 |
| failurePct | 0 | 0 | 0 | 0 |
| retryPct | 0 | 0 | 0 | 0 |
| conditionalHitPct | 0 | 0 | 0 | 40 |
| productsSec | 452.15 | 519.48 | 4195.8 | 1562.5 |
| offersSec | 904.3 | 1038.96 | 8391.61 | 3125 |
| perRequest | 33.33 | 36.36 | 85.71 | 40 |
| uniquePer100 | 3333.33 | 3636.36 | 8571.43 | 4000 |
| duplicates | 0 | 0 | 0 | 0 |
| reusedPct | 0 | 0 | 0 | 83.33 |
| estimatedSQL | 6006 | 6006 | 43 | 35 |
| calls | 5815 | 4815 | 69 | 64 |
| callsPer1000 | 4845.83 | 4012.5 | 57.5 | 53.33 |
| estimatedPer1000 | 5005 | 5005 | 35.83 | 29.17 |
| deadlocks | 0 | 0 | 0 | 0 |
| maxBusy | 1 | 1 | 1 | 1 |
| initialListingsPerWriteSecond | 2469.47 | — | 25753.31 | — |

| Phase | Sample ms | n | p50 | p95 | p99 |
|---|---|---|---|---|---|
| LEGACY_INITIAL | query | 5815 | 0.1653 | 0.4138 | 0.5035 |
| LEGACY_INITIAL | transaction | 3 | 431.1104 | — | — |
| LEGACY_INITIAL | listingWrite | 1200 | 0.3929 | 0.4834 | 0.5635 |
| LEGACY_REFRESH | query | 4815 | 0.1738 | 0.4199 | 0.51 |
| LEGACY_REFRESH | transaction | 3 | 439.4172 | — | — |
| LEGACY_REFRESH | listingWrite | 1200 | 0.3908 | 0.4756 | 0.612 |
| OPTIMIZED_INITIAL | query | 69 | 0.3199 | 14.043 | — |
| OPTIMIZED_INITIAL | transaction | 8 | 1.5482 | — | — |
| OPTIMIZED_INITIAL | listingWrite | 3 | 19.0806 | — | — |
| OPTIMIZED_REFRESH | query | 64 | 0.2963 | 3.265 | — |
| OPTIMIZED_REFRESH | transaction | 8 | 1.4992 | — | — |
| OPTIMIZED_REFRESH | listingWrite | 1 | — | — | — |

</details>
<!-- /view -->

</details>
<!-- /record -->
<!-- snapshots -->

## 18. Measurement Definitions

- Reduction = 100 × (old − new) / old. Speedup = old time / new time. Growth = 100 × (new − old) / old. Zero denominators and insufficient samples display —. Growth uses the previous snapshot for the same hashed database source and methodology version.
- Inventory counts stored TCG listings, including inactive offers. Available means active and last recorded in stock. Completion divides exhausted or lifecycle-complete catalogs by registered retailers. Partial includes remaining incomplete checkpoints and partial lifecycle states. Job success uses succeeded / (succeeded + failed).
- Duplicate checks group retailer/offer, listing/job, canonical item and product/language/finish keys. Orphan checks cover listing retailer and variant, job retailer, variant product and both composite observation references. Unlinked catalog parents are separate.
- Comparison candidates require active sellers, active matched listings, positive prices, confirmed availability, checks within 24 hours and canonical identity agreement. Singles require set, number, finish, language and compatible condition or grading. Sealed offers require exact normalized title and sealed condition. Split groups by variant, copy attributes and currency. Unknown optional attributes can conceal differences. These are rule-qualified comparisons without manual labels.
- Compare the lowest qualifying price per seller, then highest minus lowest across sellers. Delivered totals require known shipping at two sellers. Mean potential percentage averages group differences divided by each high. Anonymous store scores count ties. Events use adjacent observations ordered by timestamp and ID within listing, same known currency for prices and false → true for restocks. Historical listing identity changes can confound events.
- B1 counts extracted products and retailer/offer keys separately from revalidated inventory. Rates use elapsed stage seconds or attempted requests. HTTP success includes 304. Cache proxy = 304 / all requests. Bytes are simulated response bodies. Reuse = revalidated / handled. Calls per thousand use handled offers. Bulk throughput uses initial listings divided by summed listing-insert query time. Nearest-rank p50/p95/p99 require 2/20/100 samples respectively. Timings include client overhead.
- Source inventory counts repository, service, adapter, SQL migration and workflow files plus route declarations. Named checks count explicit test declarations and PASS markers, including grouped assertions. Integration counts use database/repository/API/persistence filenames and SQL suites. Keyword subsets overlap and miss unlabeled regressions. They are static indicators, separate from executed checks.

## 19. Evidence and Verification

| ID | Source and scope |
|---|---|
| D1 | First December 16 read-only repeatable-read scan, [collector](../src/metrics/database.ts), archived below the dashboard |
| B1 | 2026-12-16T19:53:02.640Z · [offline workload](../src/scripts/benchmarkTcgIngestion.ts), [instrumentation](../src/metrics/benchmark.ts), Node 22.12.0, isolated PG18, c100213 + edits |
| S1 | Working-tree inventory via [source counters](../src/metrics/evidence.ts) |
| T1 | Migration 001 and tests/database/test_initial_schema.sql, npm scripts test:repo:*, test:persistence, test:api:products, c100213 + edits |
| T3 | npm run test:tcg:db and npm run test:tcg on the pre-commit working tree, disposable PostgreSQL 18 and mock HTTP |
| T2 | npm test and npm run test:tcg, mocked responses, c100213 + edits |
| C1 | GitHub Actions successful runs 49727302496 at 6f48d48 and 49727033012 at 71800e5, sampled only |
| R1, H1, L1 | December 16 owner-reported database, historical offline and bounded live measurements respectively |
| L2 | Earlier local engineering report, summarized before rotation. Raw pilot traces unavailable |
| B2 | 2026-12-17 · Read-only local API benchmark (`npm run benchmark:api`), 25 iterations after 3 warmups on Apple M1 / PG18 (513,315 listings), 5637849 + edits |
| T4 | 2026-12-17 · `npm run test:api:cards` and `npm run test:scheduler` in disposable PG18 schemas + mocked HTTP fetch, 5637849 + edits |

Raw snapshots and optional benchmark samples stay under ignored .metrics/. SHA-256 checks detect accidental changes to archived dashboards and locally retained JSON. Same-day equivalent captures skip volatile scan counters, database size and collection time. On a fresh checkout, only archived aggregates are available. No credentials or raw product records belong here.

## 20. Pending Measurements

| Unavailable measurement | Required evidence |
|---|---|
| Precision, recall, F1, matching accuracy | Independently labeled holdout and confusion matrix |
| Pending recovery and duplicates prevented over time | Before/after transition and rejection counters per run |
| Live bandwidth, cache hits, retries and latency | Redacted run telemetry from authorized ingestion |
| Exact server statements, wire round trips and deadlock retries | Server statement statistics, protocol and retry counters |
| Production pool utilization, concurrent throughput, latest-price and API latency | Sampled occupancy and repeatable indexed lookup and load benchmarks |
| Code coverage, comprehensive test and regression counts, total CI successes | Coverage reporter, structured case IDs and complete run history |
| Delivered spreads and realized customer savings | Confirmed shipping and separately verified purchase outcomes |
| Historical identity-safe events | Versioned identity on each observation |

### 2026-12-18 independent audit (uncommitted)

On a restored pre-cleanup dataset of 2,613,453 listings, the independent engine replay found 23,518 products with at least two eligible retailers. The final working tree passed all 20 verification scripts. Under two concurrent listing deactivations migration 012 left one active offer for a product with zero, while migration 013 reported zero under the same test. The historical dataset and benchmark conditions are detailed in the [independent audit](INDEPENDENT_AUDIT_REPORT.md).

### 2026-12-18 continuation (local working tree)

Read-only SQL/engine verification on the historical restore sampled 100 US/USD products, including 18 SQL positives, with zero group-count discrepancies. The corrected-single fixture verified one ledger-scoped re-match and zero price-history changes. The unbounded scheduler test emitted two cycle callbacks and retained zero cycle entries after shutdown. Production re-match yield and sustained refresh rates remain unmeasured.

### 2026-12-18 hardening pass (uncommitted at time of writing)

Read-only preview on the local working database scoped to the 5,525 `SEALED_SINGLE` ledger rows found 0 re-matchable listings: all 5,525 lack a source condition, 5,307 lack a finish and 2,485 lack a stored collector number. Across 16 retailers, 4,451 of these rows were re-checked within 24 hours and remained PENDING. The read-only The List diagnostic reported 255 List listings on original-printing items, 0 in the reverse direction and 3 PLST code collisions, compared with 270 and 230 on the historical restore. Migration 014 was not applied. A disposable-schema test verified that a journaled re-match followed by a guarded rollback restores the listing with zero price-history changes. The 014 down migration refuses, without changing anything, while distinct List and original items exist. A single soak sample reported 95.47% 24-hour US/USD freshness. No daemon was running, so the heartbeat age was 5,566 s. Both results come from one sample and are not a soak result.

### 2026-12-18 operational stabilization (commits f1596f3, 9a54a46)

Backup: a 190,927,905-byte custom-format dump took 19.8 s, with SHA-256 verified. It restored in 2 m 0 s, and live and restored fingerprints were identical. Migration 014 took 0.34 s on the full-size copy. Remediation: 255 The List listings were re-pointed to 49 new canonical List items, 255 → 0 cross-set mismatches. 75 guard-demoted listings were restored to their prior products. All 2,923,096 pre-existing price_history rows are row-hash identical. Refresh canary: 57 requests, 0 failures, 22,248 offers, 1,547 history writes, and 20,700 unchanged snapshots skipped (93.0% write avoidance). Crash recovery: 2 expired leases recovered after `kill -9`. Graceful drain: 2 s. API at concurrency 8: 400/400 OK, 90.6 req/s, p50 17.5 ms, p95 425 ms. US/USD 24-hour freshness was 86.43% at the start of the soak.

### 2026-12-18 freshness throughput fix (commits db566b0, 6b85d52, 3ee8b98)

Unique US/USD listings refreshed by the supervised daemon were 48,514 from 21:33Z to 22:04Z (about 94k per hour, page size 20 for 41 retailers and a fixed 300 s cadence). After the fix they were 241,408 from 22:04:40Z to 22:24:13Z (about 740k per hour, page size 250, backlog-aware 60 s cadence), with 0 failed requests and 0 rate limits. 24-hour freshness went from 85.19% to 88.09%. Per 15 jobs, gamers-grove went from 14 to 13,625 refreshed listings and dragon-egg from 1,021 to 18,293. The full-database dump took 22 s and the restore 111 s. The LIST/PLIST rehearsal re-matched 3,977 listings, with 0 ambiguous, an exact rollback of 3,977/3,977 and an unchanged history fingerprint. API at concurrency 8 (400 requests) under the heavier ingestion: 35.8 and 47.9 req/s, p95 1,330 ms and 834 ms, 400/400 OK. Previously this was 90.6 req/s and p95 425 ms with lighter ingestion. Sustained ≥95% freshness and the 72-hour soak remain unmeasured.

### 2026-12-18 identity repair and API optimization (commits 50e3658, 5d836f7, a5a150b)

- *Identity:* LIST/PLIST remediation re-matched 3,952 listings (identity-exact, 0 ambiguous; rehearsed rollback 3,952/3,952). Dump 24 s, restore 138 s.
- *Vacuum:* `listings` VACUUM took 10 s and cut heap fetches from 63,279 to 0.
- *Query timings:* in-stock price_asc search 717 ms (dead tuples) → 396 ms (vacuumed) → 141 ms (cheapest-first path). Deep page 100 285 → 168 ms.
- *Mixed API at concurrency 8, 400 requests, live ingestion:* p95 834–1,330 ms → 330–374 ms, 35.8–47.9 → 100–114 req/s, 400/400 OK.
- *Parity:* 377 comparisons, 0 differences.
- *Freshness:* 672,944 unique listings refreshed in 46 minutes after the scheduling fix (about 867k per hour). Freshness was 91.76% at 22:53Z. Sustained ≥95% and the 72-hour soak remain unmeasured.
- *Conditional requests:* 9 HTTP 304s in 1,290 requests.

### 2026-12-19 migration 015 and soak arming

- *Migration 015:* applied live with a 5 s lock timeout after a 304,694,038-byte, checksum-verified dump (33 s). The first automatic vacuum ran 50 s later and cut `listings` dead tuples from 111,630 to 4,477.
- *Mixed API at concurrency 8, 400 requests × 5 runs, live ingestion:* p95 335–624 ms (median 455 ms), 69–109 req/s, 2,000/2,000 HTTP 200.
- *Conditions:* active US/USD listings were 4.11M (previously 3.05M), and the host load average was 9–12 on 8 cores.
- *Sequential timings:* price_asc 147–179 ms, about 100 ms of which counts the 124k-item filtered set.
- *Freshness:* rose from 86.23% (22:18Z) to 98.21% (00:03Z), and the clean 72-hour soak armed automatically at 00:03:48Z. The 72-hour result remains unmeasured.

### 2026-12-19 reliability fixes (commits 640c744, 2d9e534; not deployed)

- *Soak evidence (read-only re-evaluation):* both 2026-12-18 runs fail the new continuity rule. `clean-20261218T221758Z` had a 463-minute gap and 9.55 h of continuous coverage; `freshness-20261218T213236Z` had a 479-minute gap and 11.8 h. The cause was host Low Power Sleep from 09:37Z to 17:04Z.
- *Backup:* 487,457,989-byte custom dump in 52.8 s, SHA-256 verified; full restore in 157.6 s (7,316,789 listings, 7,552,530 history rows, 9.4 GB).
- *Migration 016 on the full restore:* 55 ms up, 61 ms down, idempotent re-apply.
- *Placeholder remediation rehearsal:*
  - 192 CardsHQ listings active at registered placeholder prices were deactivated in 8.1 s, including tool start-up.
  - `price_history` count and sum were unchanged and rollup drift was 0.
  - Rollback restored 192 of 192, and the integrity snapshot was byte-identical to the baseline.
- *Card 34664:* the public offer and history maximum at 999,999,900¢ became 0 offers and 0 history points.
- *Throughput model:* about 11,098 page requests per pass; the pre-outage daemon ran 790–920 requests/h. T = 20 h needs 555 requests/h, 1.53× headroom.
- *Per-retailer cap:* about 60 pages/h under unchanged request limits. Flipside needs 2,507 sub-feed pages (about 41.8 h) and Constellation 1,220 (about 20.3 h).
- *Live WAL, one 3-minute read-only sample:* about 2.5 GB/h while refreshing. Only 9 of 7,134,387 `listings` updates were HOT.
- *Tests:* 19 backend suites passed on a disposable PostgreSQL 18 cluster with 016. That includes the new `test:paging` and the DB-backed deadline, step-down and unsupported-backoff tests. A mutation that restores the old completion formula fails the deadline test (1,440 minutes instead of about 240).
- *Unmeasured:* live canary, post-rollout throughput, the 20 h interval in practice, and the 72-hour clean soak.

### 2026-12-19 capacity analysis and placeholder guard (local commits; not deployed)

- *Resources on the M1 host, during live refresh:*
  - daemon 70.2 CPU-minutes in 21 h 53 min (5.3% of one core), 76 MB RSS;
  - over 5 × 60 s of top samples: PostgreSQL 11.3% of one core, node 3.5%, host 80–89% idle;
  - PostgreSQL runs on default `shared_buffers` 128 MB.
- *Disk:* live data directory 23 GB (`pricelens_db` 11 GB, superseded rehearsal databases 11.6 GB, `pg_wal` 784 MB).
- *Refresh throughput, from logs:* 790–1,556 requests/h; 794–1,062 requests/h in steady state, 17–19Z.
- *`stats?market=ALL`:* exceeds the 15 s statement timeout on the full restore; `market=US` takes 286 ms.
- *Migration 016 with the guard trigger:* 67 ms up, 52 ms down. The guard costs 4.2–5.0 µs per price-changing row and is not called on `last_checked_at` refreshes.
- *Leak probe on the restore (30 products, 249 requests):* old code leaked on 120 endpoints; new code after remediation leaked on 0.
- *Rehearsals:* remediation and scheduling reset rehearsed with exact rollback. 19 of 19 suites pass.
- *2 vCPU / 12 GB / 50 GB:* judged viable for a low-traffic launch under stated conditions. The API ceiling of 12–18 mixed req/s is an **estimate** and is unmeasured in the cloud.

### 2026-12-19 local reliability rollout and build verification

- [Deployment evidence](RELIABILITY_ROLLOUT_20261219.md#deployment-and-verification) for `56d1c69` covers 184/184 matching compiled files, 192 ledgered deactivations, 7,584,886 prior observations preserved by count and sum, and zero leaks in each 249-request live probe.
- Freshness measured 91.32% at cutover verification and 63.86% at the first pre-arm sample. The uninterrupted 72-hour gate remains open.

### 2026-12-20 freshness regression fixes (commits 400b559, ae879f5, a8c00b5; not deployed)

- *Root cause (read-only production evidence):* freshness fell from 91.32% to 53.05% (15:58–20:33 CST).
  - 22 collections over Shopify's 25,000-product page-number limit were excluded after HTTP 400 at page 101. They held 2,175,886 active listings (33.2%); 1,572,922 were stale.
  - From 00:37Z, HTTP 429s were retried about every 60 s and occupied every scheduler slot. Offers per 10-minute sample fell from 4k–75k to 0–2k.
- *Fixes:*
  - depth-limit stops become completed capped passes, with the boundary from the effective page size;
  - persisted per-retailer 429 backoff (10 min doubling to 6 h, ±20%, at least Retry-After);
  - a platform cooldown when 3 retailers are throttled within 10 min (15 min doubling to 2 h);
  - fair sub-feed priority (accessible products × waiting time);
  - exact-duplicate collection deduplication.
- *Migration 017 on the 7.3M-listing restore:* 80 ms up, 43 ms down, idempotent.
- *Capped-pass rehearsal on the restore (HTTP mocked from restored listings):*
  - 100 requests (pages 1–100, none past the limit) refreshed 396,005 listings in 38.3 s, with 720 MB WAL.
  - No listings were added or deactivated and no price history was written.
  - 6,100 listings beyond the limit were unchanged, and the integrity snapshot was identical.
- *Planner:* 19 of 22 production depth rows become due with no data change (0 under the old rule); the other 3 are due at 15:45 CST. Planner query about 12 s on the cold copy for both old and new code.
- *Demand vs capacity (estimate):* about 15,600 pages/day against 32k–34.5k requests/day at the measured post-deploy rate.
- *Tests:* 19 of 19 suites pass on a disposable PostgreSQL 18 cluster with 001–017. Coverage includes depth boundaries at 7 page sizes, 400/429 classification, Retry-After, cooldown persistence and escalation, concurrent workers, interruption recovery, history preservation, and planner/runner parity.
- *Unmeasured:* live canary, recovery time once throttling ends (estimated 5–7 h), and the 72-hour clean soak.

### 2026-12-20 live rollout of the 017 fixes (local host)

- *Backup:* 503 MB dump, checksum-verified; full restore in 194 s with clean integrity.
- *Rollout:*
  - migration 017 applied;
  - build from `a8c00b5` differs from the prior deployment in exactly 9 modules;
  - worker drained with 0 running jobs and restarted at 03:25:44Z.
- *Live evidence:*
  - a stored page-101 `HTTP 400` collection restarted at page 1;
  - each 429 was answered with no retry, a pause of at least `Retry-After`, and headers recorded;
  - 3 throttled Shopify stores started a 15-minute platform cooldown, with zero Shopify jobs during it;
  - listing and price-history integrity identical across the canaries.
- *Unmeasured:* freshness recovery (46.55% at 03:30Z while Shopify throttling continues) and the 72-hour soak.
