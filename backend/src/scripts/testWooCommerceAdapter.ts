import assert from "node:assert/strict";
import { PoliteHttpClient } from "../ingestion/tcgHttpClient.js";
import { WooCommerceAdapter } from "../ingestion/woocommerceAdapter.js";
import type { RetailerDirectoryEntry } from "../ingestion/retailerDirectory.js";

// Offline fixtures for the WooCommerce Store API adapter: pagination, checkpoint continuation,
// price normalization (sub-$1 kept, minor units), stock, variable-product pricing, duplicates, 304, 429.

const ENDPOINT = "https://woo.test/wp-json/wc/store/v1/products";
const entry: RetailerDirectoryEntry = {
  sourceRowNumber: 1,
  sourceFile: "fixture",
  slug: "woo-test",
  name: "Woo Test Games",
  normalizedDomain: "woo.test",
  homepageUrl: "https://woo.test/",
  catalogUrl: null,
  exactProductUrl: null,
  feedUrl: null,
  feedNote: null,
} as RetailerDirectoryEntry;

type P = Record<string, unknown>;
const product = (id: number, name: string, price: string, extra: P = {}): P => ({
  id,
  name,
  permalink: `https://woo.test/product/${id}/`,
  sku: `SKU-${id}`,
  prices: { price, currency_code: "USD", currency_minor_unit: 2, price_range: null, ...((extra.prices as P) ?? {}) },
  categories: [{ name: "Magic: The Gathering" }, { name: "Singles" }],
  is_in_stock: true,
  ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "prices")),
});

// Page size 3. Page 1 and 2 full, page 3 short (natural end).
const pages: Record<number, P[]> = {
  1: [
    product(1, "Llanowar Elves (227/281) [Foundations]", "43"), // sub-$1: 43 cents must be kept
    product(2, "Sol Ring (001/350) [Commander Masters]", "199", { is_in_stock: false }),
    product(3, "Counterspell (046/281) [Foundations]", "125", {
      type: "variable",
      prices: { price: "125", price_range: { min_amount: "125", max_amount: "399" } }, // NM..HP: ambiguous
    }),
  ],
  2: [
    product(4, "Lightning Bolt (001/250) [Foundations]", "99", {
      type: "variable",
      // WooCommerce Store API returns price_range null for a variable product whose variations share one price
      // (ProductSchema::get_price_range returns a range only when min !== max), so `price` is that price: kept.
      prices: { price: "99", price_range: null },
    }),
    product(5, "Opt (059/281) [Foundations]", "25", { is_in_stock: undefined }),
    product(5, "Opt (059/281) [Foundations]", "25", { is_in_stock: undefined }), // duplicate row
  ],
  3: [product(6, "Pokemon Charizard ex 199/165 Scarlet & Violet 151", "120000", { prices: { price: "18000", currency_code: "JPY", currency_minor_unit: 0 }, categories: [{ name: "Pokemon" }] })],
};

const requests: string[] = [];
let mode: "normal" | "repeat" | "throttle" | "etag" = "normal";
const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\n", { status: 200 });
  requests.push(url);
  const page = Number(new URL(url).searchParams.get("page"));
  if (mode === "throttle" && page === 2) return new Response("slow down", { status: 429, headers: { "retry-after": "120" } });
  if (mode === "etag" && new Headers(init?.headers).get("if-none-match") === '"p1"') return new Response(null, { status: 304, headers: { etag: '"p1"' } });
  const body = mode === "repeat" && page === 2 ? pages[1] : (pages[page] ?? []);
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", etag: `"p${page}"` } });
}) as typeof fetch;

const http = new PoliteHttpClient({ fetcher, minHostDelayMs: 0, maxRetries: 0, retryJitterRatio: 0 });
const adapter = new WooCommerceAdapter(http);
const extractedAt = "2026-12-21T00:00:00.000Z";
const base = { endpointUrl: ENDPOINT, currency: "USD", pageSize: 3, extractedAt };

// 1. Full run: pagination to natural end.
const full = await adapter.ingestFeed(entry, { ...base, maxPages: 10 });
assert.equal(full.paginationStatus, "EXHAUSTED");
assert.equal(full.pagesFetched, 3);
assert.equal(full.nextPage, 4);
const byId = new Map(full.offers.map(o => [o.externalProductId, o]));

// 2. Price normalization: sub-$1 kept exactly; zero-decimal currency converted to minor units of 2.
assert.equal(byId.get("1")?.priceCents, 43, "43-cent card kept (no minimum-price filter)");
assert.equal(byId.get("6")?.priceCents, 1_800_000);
assert.equal(byId.get("6")?.currency, "JPY");

// 3. Stock detection: false stays false, missing stays unknown (never inferred).
assert.equal(byId.get("2")?.inStock, false);
assert.equal(byId.get("5")?.inStock, null);
assert.equal(byId.get("1")?.inStock, true);

// 4. Variable products: differing variation prices skipped and counted; uniform price kept.
assert.equal(byId.has("3"), false, "ambiguous 'from' price is not stored");
assert.equal(full.ambiguousPriceSkips, 1);
assert.equal(byId.get("4")?.priceCents, 99);

// 5. Duplicate prevention and product identity.
assert.equal(full.offers.filter(o => o.externalProductId === "5").length, 1);
assert.equal(new Set(full.offers.map(o => o.offerKey)).size, full.offers.length);
assert.equal(full.offers.length, 5);
assert.equal(byId.get("1")?.game, "MTG");
assert.equal(byId.get("6")?.game, "POKEMON");

// 6. Checkpoint continuation: cap at 1 page, then resume from nextPage with seeded ids, no re-fetch of page 1.
requests.length = 0;
const first = await adapter.ingestFeed(entry, { ...base, maxPages: 1 });
assert.equal(first.paginationStatus, "CAPPED");
assert.equal(first.nextPage, 2);
const resumed = await adapter.ingestFeed(entry, {
  ...base,
  maxPages: 10,
  startPage: first.nextPage,
  seedProductIds: first.boundaryProductIds,
});
assert.equal(resumed.paginationStatus, "EXHAUSTED");
assert.equal(resumed.nextPage, 4);
assert.equal(requests.filter(u => new URL(u).searchParams.get("page") === "1").length, 1, "page 1 fetched once across both runs");
const union = new Set([...first.offers, ...resumed.offers].map(o => o.offerKey));
assert.equal(union.size, full.offers.length, "capped + resumed == full run, no duplicates");

// 7. A repeated page (no new ids) stops instead of looping.
mode = "repeat";
const rep = await adapter.ingestFeed(entry, { ...base, maxPages: 10 });
assert.equal(rep.paginationStatus, "INTERRUPTED");
assert.equal(rep.repeatedPagesDetected, 1);

// 8. 429 stops the run, keeps the checkpoint and reports Retry-After.
mode = "throttle";
const thr = await adapter.ingestFeed(entry, { ...base, maxPages: 10 });
assert.equal(thr.paginationStatus, "INTERRUPTED");
assert.equal(thr.errorCode, "RATE_LIMITED");
assert.equal(thr.nextPage, 2, "resume point is the throttled page");
assert.equal(thr.retryAfterMs, 120_000);

// 9. 304 reuses cached offer keys without re-parsing (no repeated writes).
mode = "etag";
const cached = await adapter.ingestFeed(entry, { ...base, maxPages: 1, existingPageEtags: first.pageEtags });
assert.equal(cached.notModifiedPages, 1);
assert.equal(cached.offers.length, 0);
assert.deepEqual(cached.pageEtags["wc2:page:1"]?.offerKeys, first.pageEtags["wc2:page:1"]?.offerKeys);

// 10. Page caches from before the fix (old "wc:page:" key) are ignored: the page is refetched, not 304-reused.
const legacy = await adapter.ingestFeed(entry, { ...base, maxPages: 1, existingPageEtags: { "wc:page:1": { etag: '"p1"', lastModified: null, isLastPage: false, offerKeys: ["woocommerce:woo-test:3:3"] } } });
assert.equal(legacy.notModifiedPages, 0);
assert.equal(legacy.offers.some(o => o.externalProductId === "3"), false, "stale variable-product key is not revived");

console.log("PASS: testWooCommerceAdapter (pagination, continuation, sub-$1, minor units, stock, variable pricing, duplicates, repeat, 429, 304)");
