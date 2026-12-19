# Open questions and decisions

Each item records the decision taken so implementation could proceed. None of them blocks the MVP.

1. **Autocomplete lacks printing metadata.** Suggestions return text, game and item count only, and `sampleProductId` is one example item. *Decision:* a suggestion opens a filtered search (`q` + `game`), never a product page.
2. **No facet counts.** *Decision:* filter controls show no counts. Game options use the real per-game item counts from `/api/cards/stats`, and are labelled as catalog item counts, not result counts.
3. **Single-value filters.** *Decision:* radio and select controls only, with no silent multi-select.
4. **Language and finish are not necessarily separate printings.** *Decision:* the detail page selects by the backend's comparison-group compatibility tuple and never merges tuples.
5. **Conditions and grades exist only per group.** *Decision:* condition and grade options are built from `groups[].compatibility` for the selected variant.
6. **"Recently checked" is undocumented.** *Decision:* the home section is omitted and replaced with "Widely stocked" (`sort=offers_desc`).
7. **Search results aggregate conditions.** *Decision:* the card price is labelled "From $X · any condition", and never as NM or ungraded.
8. **History summary can mix conditions.** *Decision:* chart statistics are computed client-side from observations of the selected group only, and labelled as partial when not every page was loaded. Open: would the backend add `condition`, `isGraded`, `gradingCompany` and `grade` filters to `/price-history`?
9. **Live shipping data is mostly `UNKNOWN`.** *Decision:* the item-price basis is the default, and an explicit message appears whenever shipping is unknown.
10. **Market.** *Decision:* the UI uses the API default `market=US` (USD). Other markets are out of scope for the MVP.
11. **Design reference PDF.** The file `PriceLens — Primary journey-selection.pdf` is in a folder this environment cannot read (macOS privacy protection on Downloads). The implementation follows the written brief (off-white, dark type, restrained teal, Geist, tabular mono prices, minimal radii). Visual fine-tuning against the PDF is pending.
