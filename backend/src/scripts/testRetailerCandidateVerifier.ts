import assert from "node:assert/strict";
import { PoliteHttpClient } from "../ingestion/tcgHttpClient.js";
import { normalizeCandidateDomain, verifyCandidates } from "../ingestion/retailerCandidateVerifier.js";

// Offline: the real PoliteHttpClient (robots, budgets, error mapping) over a fake network.
type Route = { status: number; body: string; type?: string; headers?: Record<string, string> };
const routes = new Map<string, Route>();
const hits = new Map<string, number>();
const json = (v: unknown): Route => ({ status: 200, body: JSON.stringify(v), type: "application/json" });
const allowAll: Route = { status: 200, body: "User-agent: *\nDisallow: /cart\n", type: "text/plain" };

function store(host: string, r: Partial<Record<"robots" | "meta" | "products", Route>>) {
  routes.set(`https://${host}/robots.txt`, r.robots ?? allowAll);
  if (r.meta) routes.set(`https://${host}/meta.json`, r.meta);
  if (r.products) routes.set(`https://${host}/products.json?limit=1`, r.products);
}
store("qualified-cards.test", {
  meta: json({ name: "Qualified Cards", country: "US", currency: "USD", city: "Plano" }),
  products: json({ products: [{ title: "Pokemon Scarlet & Violet Booster Box", product_type: "Sealed", tags: ["pokemon"] }] }),
});
store("maple-cards.test", {
  meta: json({ country: "CA", currency: "CAD", city: "Toronto" }),
  products: json({ products: [{ title: "MTG Foundations Play Booster", product_type: "Sealed" }] }),
});
store("robots-cards.test", {
  robots: { status: 200, body: "User-agent: *\nDisallow: /products.json\n", type: "text/plain" },
  meta: json({ country: "US", currency: "USD" }),
});
store("bigcommerce-cards.test", {
  meta: { status: 404, body: "not found", type: "text/html" },
  products: { status: 404, body: "not found", type: "text/html" },
});
store("forbidden-cards.test", { meta: { status: 403, body: "Forbidden", type: "text/html" } });
store("throttled-cards.test", { meta: { status: 429, body: "Too Many Requests", type: "text/html", headers: { "retry-after": "60" } } });
store("never-reached.test", { meta: json({ country: "US", currency: "USD" }), products: json({ products: [{ title: "Lorcana" }] }) });

const fetcher = (async (input: string | URL | Request) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).host;
  hits.set(host, (hits.get(host) ?? 0) + 1);
  const r = routes.get(url) ?? { status: 404, body: "nope", type: "text/html" };
  return new Response(r.body, { status: r.status, headers: { "content-type": r.type ?? "text/plain", ...(r.headers ?? {}) } });
}) as typeof fetch;

const http = new PoliteHttpClient({ fetcher, minHostDelayMs: 0, retryJitterRatio: 0 });
const inputs = [
  "qualified-cards.test", "maple-cards.test", "robots-cards.test", "bigcommerce-cards.test",
  "forbidden-cards.test", "not a domain", "throttled-cards.test", "never-reached.test",
].map(d => ({ domain: d, name: d, source: "fixture", platformHint: "SHOPIFY" }));

const { results, halted } = await verifyCandidates(http, inputs, { minHostDelayMs: 0 });
const by = new Map(results.map(r => [r.name, r]));

assert.equal(by.get("qualified-cards.test")?.status, "QUALIFIED_US_SHOPIFY_PUBLIC");
assert.equal(by.get("qualified-cards.test")?.city, "Plano");
assert.equal(by.get("maple-cards.test")?.status, "PUBLIC_CATALOG_NEEDS_REVIEW", "non-US is never qualified");
assert.equal(by.get("robots-cards.test")?.status, "ROBOTS_DISALLOWED");
assert.equal(by.get("bigcommerce-cards.test")?.status, "NO_PUBLIC_SHOPIFY_CATALOG");
assert.equal(by.get("forbidden-cards.test")?.status, "ACCESS_RESTRICTED");
assert.equal(by.get("not a domain")?.status, "INVALID_DOMAIN");
assert.deepEqual(halted, { domain: "throttled-cards.test", code: "RATE_LIMITED" }, "429 halts the whole run");
assert.equal(hits.get("never-reached.test") ?? 0, 0, "no request after a halt");
assert.equal(results.length, 6, "results up to the halt");

// Request bounds: robots + meta + products at most; robots-disallowed products.json is never requested.
for (const [host, n] of hits) assert.ok(n <= 3, `${host} used ${n} requests`);
assert.equal(hits.get("robots-cards.test"), 2, "robots.txt + meta.json only");
assert.equal(hits.get("throttled-cards.test"), 2, "robots.txt + one meta.json, no retry");
for (const r of results) assert.ok(r.requestsUsed <= 3);

assert.equal(normalizeCandidateDomain("https://www.Example-Cards.com/collections/all"), "www.example-cards.com");
assert.equal(normalizeCandidateDomain("bad_domain"), null);

// ---- Plan B: platform detection from the home page, then one probe for an existing adapter ----
const html = (marker: string): Route => ({ status: 200, body: `<html><head>${marker}</head><body>Magic singles</body></html>`, type: "text/html" });
routes.set("https://woo-cards.test/robots.txt", allowAll);
routes.set("https://woo-cards.test/", html(`<link rel="stylesheet" href="/wp-content/plugins/woocommerce/assets/css/woocommerce.css"><script type="application/ld+json">{}</script>`));
routes.set("https://woo-cards.test/wp-json/wc/store/v1/products?per_page=1", { ...json([
  { id: 7, name: "Llanowar Elves [Foundations]", prices: { price: "43", currency_code: "USD", currency_minor_unit: 2 }, categories: [{ name: "Magic: The Gathering" }] },
]), headers: { "x-wp-total": "1234", "x-wp-totalpages": "1234" } });
routes.set("https://woo-robots.test/robots.txt", { status: 200, body: "User-agent: *\nDisallow: /wp-json/\n", type: "text/plain" });
routes.set("https://woo-robots.test/", html(`<script src="/wp-content/plugins/woocommerce/x.js"></script>`));
routes.set("https://woo-robots.test/products.json?limit=1", json({ products: [{ title: "should never be requested" }] }));
routes.set("https://square-cards.test/robots.txt", allowAll);
routes.set("https://square-cards.test/", html(`<script src="https://cdn3.editmysite.com/app/website/js/site.js"></script>`));
routes.set("https://crystal-cards.test/robots.txt", allowAll);
routes.set("https://crystal-cards.test/", html(`<a href="https://crystalcommerce.com">Powered by CrystalCommerce</a>`));
routes.set("https://shop-detected.test/robots.txt", allowAll);
routes.set("https://shop-detected.test/", html(`<script src="https://cdn.shopify.com/s/files/theme.js"></script>`));
routes.set("https://shop-detected.test/products.json?limit=1", json({ products: [{ title: "Pokemon 151 Booster Bundle" }] }));
routes.set("https://plain-cards.test/robots.txt", allowAll);
routes.set("https://plain-cards.test/", html(`<meta name="generator" content="handmade">`));
hits.clear();

const planB = await verifyCandidates(
  http,
  ["woo-cards.test", "woo-robots.test", "square-cards.test", "crystal-cards.test", "shop-detected.test", "plain-cards.test"]
    .map(d => ({ domain: d, name: d, source: "fixture" })),
  { minHostDelayMs: 0 },
);
assert.equal(planB.halted, null);
const b = new Map(planB.results.map(r => [r.domain, r]));
const woo = b.get("woo-cards.test")!;
assert.equal(woo.status, "ADAPTER_FIT_NEEDS_REVIEW", "WooCommerce is never auto-qualified: country needs documented evidence");
assert.equal(woo.adapterFit, "WOOCOMMERCE_STORE_API");
assert.equal(woo.currency, "USD");
assert.equal(woo.country, null, "country is never inferred from currency");
assert.equal(woo.samplePriceCents, 43, "sub-$1 sample price kept");
assert.equal(woo.structuredDataOnHome, true);
assert.equal(woo.requestsUsed, 3);
assert.equal(woo.catalogSizeReported, 1234, "catalog size from X-WP-Total, no extra request");
assert.equal(woo.estimatedRequestsPerPass, 13, "ceil(1234 / 100) requests per full pass");
assert.equal(b.get("square-cards.test")!.catalogSizeReported, null, "unknown size stays null");
const wr = b.get("woo-robots.test")!;
assert.equal(wr.status, "ROBOTS_DISALLOWED");
assert.equal(hits.get("woo-robots.test"), 2, "robots + home only: no fallback endpoint after a robots disallow");
assert.equal(b.get("square-cards.test")?.status, "UNSUPPORTED_PLATFORM");
assert.equal(b.get("square-cards.test")?.platform, "SQUARE_ONLINE");
assert.equal(hits.get("square-cards.test"), 2, "unsupported platform: no catalog probe");
assert.equal(b.get("crystal-cards.test")?.platform, "CRYSTALCOMMERCE");
assert.equal(b.get("crystal-cards.test")?.status, "UNSUPPORTED_PLATFORM");
assert.equal(b.get("shop-detected.test")?.status, "PUBLIC_CATALOG_NEEDS_REVIEW", "Shopify found via home page has no meta.json country");
assert.equal(b.get("shop-detected.test")?.adapterFit, "SHOPIFY_PRODUCTS_JSON");
assert.equal(b.get("plain-cards.test")?.status, "NO_PUBLIC_SHOPIFY_CATALOG");
for (const [host, n] of hits) assert.ok(n <= 3, `${host} used ${n} requests`);

// Review regressions: canonical-host redirects and a failing robots.txt.
routes.set("https://bare-cards.test/robots.txt", { status: 301, body: "", headers: { location: "https://www.bare-cards.test/robots.txt" } });
routes.set("https://www.bare-cards.test/robots.txt", allowAll);
routes.set("https://bare-cards.test/", { status: 301, body: "", headers: { location: "https://www.bare-cards.test/" } });
routes.set("https://www.bare-cards.test/", html(`<script src="/wp-content/plugins/woocommerce/x.js"></script>`));
routes.set("https://www.bare-cards.test/wp-json/wc/store/v1/products?per_page=1", json([{ id: 1, name: "Pokemon booster", prices: { price: "499", currency_code: "USD" } }]));
routes.set("https://flaky-robots.test/robots.txt", { status: 503, body: "busy", type: "text/plain" });
hits.clear();
const redirect = await verifyCandidates(http, [
  { domain: "bare-cards.test", name: "bare", source: "fixture" },
  { domain: "www.bare-cards.test", name: "canonical", source: "fixture" },
  { domain: "flaky-robots.test", name: "flaky", source: "fixture", platformHint: "SHOPIFY" },
], { minHostDelayMs: 0 });
const rr = new Map(redirect.results.map(r => [r.name, r]));
assert.equal(rr.get("bare")?.status, "REDIRECTS_TO_CANONICAL_HOST", "bare->www redirect is reported, not UNREACHABLE");
assert.equal(rr.get("canonical")?.domain, "www.bare-cards.test", "www is kept");
assert.equal(rr.get("canonical")?.status, "ADAPTER_FIT_NEEDS_REVIEW");
assert.equal(rr.get("flaky")?.status, "UNREACHABLE");
assert.equal(hits.get("flaky-robots.test"), 1, "failed robots.txt is not requested again");
assert.ok((hits.get("bare-cards.test") ?? 0) + (hits.get("www.bare-cards.test") ?? 0) <= 6);

console.log("PASS: testRetailerCandidateVerifier (Shopify plan: qualified, non-US, robots, no catalog, 403, invalid, 429 halt, bounds; detection plan: WooCommerce, robots-no-fallback, Square, CrystalCommerce, Shopify-by-markers, unknown)");
