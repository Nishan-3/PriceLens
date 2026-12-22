import assert from "node:assert/strict";
import { extractStructuredOfferCandidates } from "../extractors/structuredOfferExtractor.js";
import { JsonLdSitemapAdapter } from "../ingestion/jsonLdSitemapAdapter.js";
import type { RetailerDirectoryEntry } from "../ingestion/retailerDirectory.js";
import type { PoliteHttpClient } from "../ingestion/tcgHttpClient.js";

// 1. BigCommerce-style schema.org Microdata fixture (no JSON-LD script present)
const bigCommerceMicrodataHtml = `
<!doctype html>
<html>
  <head><title>2025 Topps Chrome Baseball Hobby Box</title></head>
  <body>
    <div itemscope itemtype="https://schema.org/Product">
      <h1 itemprop="name">2025 Topps Chrome Baseball Hobby Box</h1>
      <meta itemprop="sku" content="TC-2025-BB-HB" />
      <meta itemprop="gtin13" content="0887521134567" />
      <img itemprop="image" src="https://example-cards.test/images/topps-chrome.jpg" />
      <div itemprop="offers" itemscope itemtype="https://schema.org/Offer">
        <meta itemprop="priceCurrency" content="USD" />
        <meta itemprop="price" content="249.99" />
        <link itemprop="availability" href="https://schema.org/InStock" />
        <link itemprop="url" href="https://example-cards.test/2025-topps-chrome-hobby-box/" />
      </div>
    </div>
  </body>
</html>
`;

const microCandidates = extractStructuredOfferCandidates(bigCommerceMicrodataHtml);
assert.equal(microCandidates.length, 1);
assert.equal(microCandidates[0]?.source, "microdata");
assert.equal(microCandidates[0]?.title, "2025 Topps Chrome Baseball Hobby Box");
assert.equal(microCandidates[0]?.priceRaw, "249.99");
assert.equal(microCandidates[0]?.currency, "USD");
assert.equal(microCandidates[0]?.sku, "TC-2025-BB-HB");
assert.equal(microCandidates[0]?.gtin, "0887521134567");
assert.equal(microCandidates[0]?.availabilityRaw, "https://schema.org/InStock");

// 2. OpenGraph fallback fixture preserving sub-$1 single-card prices
const openGraphSubDollarHtml = `
<!doctype html>
<html>
  <head>
    <meta property="og:title" content="Pikachu 025/198 Scarlet &amp; Violet Common" />
    <meta property="product:price:amount" content="0.25" />
    <meta property="product:price:currency" content="usd" />
    <meta property="product:availability" content="in stock" />
    <meta property="product:retailer_item_id" content="SVI-025" />
    <meta property="og:image" content="https://example-cards.test/images/pikachu.jpg" />
  </head>
  <body></body>
</html>
`;

const ogCandidates = extractStructuredOfferCandidates(openGraphSubDollarHtml);
assert.equal(ogCandidates.length, 1);
assert.equal(ogCandidates[0]?.source, "opengraph");
assert.equal(ogCandidates[0]?.priceRaw, "0.25");
assert.equal(ogCandidates[0]?.currency, "USD");
assert.equal(ogCandidates[0]?.availabilityRaw, "in stock");
assert.equal(ogCandidates[0]?.sku, "SVI-025");

// 3. No-fabrication check: missing price yields empty array
const missingPriceHtml = `
<html>
  <head><meta property="og:title" content="Mystery Card Without Price" /></head>
  <body><div itemscope itemtype="http://schema.org/Product"><span itemprop="name">Mystery Card</span></div></body>
</html>
`;
assert.deepEqual(extractStructuredOfferCandidates(missingPriceHtml), []);

// 4. Preorder availability is preserved verbatim (adapter maps it to unknown stock, not out of stock)
const preorderHtml = `
<div itemscope itemtype="http://schema.org/Product">
  <span itemprop="name">2026 Pokemon Booster Box</span>
  <div itemprop="offers" itemscope itemtype="http://schema.org/Offer">
    <span itemprop="price">149.00</span>
    <meta itemprop="priceCurrency" content="USD" />
    <link itemprop="availability" href="http://schema.org/PreOrder" />
  </div>
</div>
`;
const preorderCandidates = extractStructuredOfferCandidates(preorderHtml);
assert.equal(preorderCandidates.length, 1);
assert.equal(preorderCandidates[0]?.availabilityRaw, "http://schema.org/PreOrder");

// 5. End-to-end offline JsonLdSitemapAdapter test using mocked HTTP client
const retailer: RetailerDirectoryEntry = {
  sourceRowNumber: 999,
  sourceFile: "fixture",
  slug: "example-bigcommerce-cards",
  name: "Example BigCommerce Cards",
  normalizedDomain: "example-cards.test",
  homepageUrl: "https://example-cards.test/",
  catalogUrl: null,
  exactProductUrl: "https://example-cards.test/2025-topps-chrome-hobby-box/",
  feedUrl: "https://example-cards.test/xmlsitemap.php",
  feedNote: null,
};

const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example-cards.test/2025-topps-chrome-hobby-box/</loc></url>
  <url><loc>https://example-cards.test/pikachu-025-198-common/</loc></url>
</urlset>`;

const fakeHttp = {
  async fetchText(url: string) {
    if (url.endsWith("/xmlsitemap.php")) {
      return { body: sitemapXml, finalUrl: url, etag: '"sm-1"', lastModified: null, notModified: false };
    }
    if (url.includes("topps-chrome")) {
      return { body: bigCommerceMicrodataHtml, finalUrl: url, etag: '"p-1"', lastModified: null, notModified: false };
    }
    return { body: openGraphSubDollarHtml, finalUrl: url, etag: '"p-2"', lastModified: null, notModified: false };
  },
} as unknown as PoliteHttpClient;

const adapter = new JsonLdSitemapAdapter(fakeHttp);
const result = await adapter.ingestFeed(retailer, {
  endpointUrl: "https://example-cards.test/xmlsitemap.php",
  currency: "USD",
  maxPages: 5,
  startPage: 1,
  extractedAt: "2026-12-21T22:00:00.000Z",
});

assert.equal(result.paginationStatus, "EXHAUSTED");
assert.equal(result.rawProductsCount, 2);
assert.equal(result.offers.length, 2);

const boxOffer = result.offers.find(o => o.productUrl?.includes("topps-chrome"));
assert.ok(boxOffer, "expected microdata offer");
assert.equal(boxOffer.priceCents, 24999);
assert.equal(boxOffer.currency, "USD");
assert.equal(boxOffer.inStock, true);
assert.ok(result.offers.every(o => o.offerKey.startsWith("jsonld:")), "fallback offers share the JSON-LD key prefix");

const singleOffer = result.offers.find(o => o.productUrl?.includes("pikachu"));
assert.ok(singleOffer, "expected opengraph sub-dollar offer");
assert.equal(singleOffer.priceCents, 25);
assert.equal(singleOffer.currency, "USD");
assert.equal(singleOffer.inStock, true);

// 6. Stock semantics: PreOrder stays unknown (null); "oos" matches only as a whole word
const ogAvailHtml = (avail: string) => `<html><head><meta property="og:title" content="Avail Test" />
<meta property="product:price:amount" content="5.00" /><meta property="product:price:currency" content="USD" />
<meta property="product:availability" content="${avail}" /></head><body></body></html>`;
for (const [avail, expected] of [["http://schema.org/PreOrder", null], ["http://schema.org/BackOrder", null],
  ["Booster restock soon", null], ["oos", false], ["out of stock", false], ["in stock", true]] as const) {
  const http = { async fetchText(url: string) {
    if (url.endsWith("/sm.xml")) return { body: `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example-cards.test/availability-test-card/</loc></url></urlset>`, finalUrl: url, etag: null, lastModified: null, notModified: false };
    return { body: ogAvailHtml(avail), finalUrl: url, etag: null, lastModified: null, notModified: false };
  } } as unknown as PoliteHttpClient;
  const r = await new JsonLdSitemapAdapter(http).ingestFeed(retailer, { endpointUrl: "https://example-cards.test/sm.xml", currency: "USD", maxPages: 5, startPage: 1, extractedAt: "2026-12-21T22:00:00.000Z" });
  assert.equal(r.offers.length, 1, avail);
  assert.equal(r.offers[0]!.inStock, expected, `availability "${avail}"`);
}

// Review regressions (2026-12-21) ---------------------------------------------------------------
const pageAdapter = (html: string) => new JsonLdSitemapAdapter({ async fetchText(url: string) {
  if (url.endsWith("/sm.xml")) return { body: `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example-cards.test/main-card-page/</loc></url></urlset>`, finalUrl: url, etag: null, lastModified: null, notModified: false };
  return { body: html, finalUrl: url, etag: null, lastModified: null, notModified: false };
} } as unknown as PoliteHttpClient);
const ingestPage = (html: string) => pageAdapter(html).ingestFeed(retailer, { endpointUrl: "https://example-cards.test/sm.xml", currency: "USD", maxPages: 5, startPage: 1, extractedAt: "2026-12-21T22:00:00.000Z" });
const mdProduct = (name: string, sku: string, price: string, url: string, currency = "USD") => `<div itemscope itemtype="https://schema.org/Product">
<span itemprop="name">${name}</span><meta itemprop="sku" content="${sku}" /><link itemprop="url" href="${url}" />
<div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="price" content="${price}" />
<meta itemprop="priceCurrency" content="${currency}" /><link itemprop="availability" href="https://schema.org/InStock" /></div></div>`;

// 7. Related-product cards never become variants of the page's product.
{
  const r = await ingestPage(`<html><body>${mdProduct("Main Card", "MAIN", "5.00", "https://example-cards.test/main-card-page/")}
  <section class="related">${mdProduct("Related A", "RA", "0.25", "https://example-cards.test/related-a/")}${mdProduct("Related B", "RB", "30.00", "https://example-cards.test/related-b/")}</section></body></html>`);
  assert.equal(r.offers.length, 1, "only the page's own product");
  assert.equal(r.offers[0]!.priceCents, 500);
  assert.equal(r.offers.some(o => o.priceCents === 25 || o.priceCents === 3000), false);
}
// 7b. The page's product is found by URL even when a related card comes first.
{
  const r = await ingestPage(`<html><body>${mdProduct("Related A", "RA", "0.25", "https://example-cards.test/related-a/")}${mdProduct("Main Card", "MAIN", "0.43", "https://example-cards.test/main-card-page")}</body></html>`);
  assert.equal(r.offers.length, 1);
  assert.equal(r.offers[0]!.priceCents, 43, "sub-$1 main product kept");
}
// 8. "Not in stock" is out of stock.
for (const [avail, expected] of [["Not in stock", false], ["Currently unavailable", false], ["In Stock", true]] as const) {
  const r = await ingestPage(ogAvailHtml(avail));
  assert.equal(r.offers[0]?.inStock, expected, `availability "${avail}"`);
}
// 9. Comma-decimal prices are skipped, never read 100x.
{
  const r = await ingestPage(`<html><head><meta property="og:title" content="Euro Card" /><meta property="product:price:amount" content="12,50" /></head></html>`);
  assert.equal(r.offers.length, 0, "12,50 is not stored as 1250.00");
  const t = await ingestPage(`<html><head><meta property="og:title" content="Big Card" /><meta property="product:price:amount" content="1,299.00" /><meta property="product:price:currency" content="USD" /></head></html>`);
  assert.equal(t.offers[0]?.priceCents, 129900, "thousands separator still parsed");
}
// 10. Microdata currency symbols are not accepted as currency codes.
{
  const c = extractStructuredOfferCandidates(mdProduct("Sym Card", "SYM", "2.00", "https://example-cards.test/main-card-page/", "$"));
  assert.equal(c[0]?.currency, null);
}

// 11. A page that switches between JSON-LD and Microdata keeps the same offer key (no delist/re-insert churn).
{
  const url = "https://example-cards.test/main-card-page/";
  const viaMicrodata = await ingestPage(`<html><body>${mdProduct("Main Card", "MAIN", "5.00", url)}</body></html>`);
  const viaJsonLd = await ingestPage(`<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "Product", name: "Main Card", sku: "MAIN",
    offers: { "@type": "Offer", sku: "MAIN", price: "5.00", priceCurrency: "USD", availability: "https://schema.org/InStock", url },
  })}</script></head></html>`);
  assert.equal(viaMicrodata.offers.length, 1);
  assert.equal(viaJsonLd.offers.length, 1);
  assert.equal(viaMicrodata.offers[0]!.offerKey, viaJsonLd.offers[0]!.offerKey, "same key regardless of markup source");
}
// 12. AggregateOffer: nested offers used; single-valued aggregate kept (sub-$1 too); a true range is skipped and
//     does not fall through to an OpenGraph price.
{
  const ld = (offers: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "Product", name: "Agg Card", sku: "AGG", offers })}</script>
    <meta property="og:title" content="Agg Card" /><meta property="product:price:amount" content="0.99" />
    <meta property="product:price:currency" content="USD" /></head></html>`;
  const range = await ingestPage(ld({ "@type": "AggregateOffer", lowPrice: "0.99", highPrice: "24.99", priceCurrency: "USD", offerCount: 3 }));
  assert.equal(range.offers.length, 0, "price range is ambiguous: no offer, and no OpenGraph 0.99 fallback");
  const single = await ingestPage(ld({ "@type": "AggregateOffer", lowPrice: "0.29", highPrice: "0.29", priceCurrency: "USD", availability: "https://schema.org/InStock" }));
  assert.equal(single.offers.length, 1);
  assert.equal(single.offers[0]!.priceCents, 29, "sub-$1 single-valued aggregate kept exactly");
  assert.equal(single.offers[0]!.inStock, true);
  const nested = await ingestPage(ld({ "@type": "AggregateOffer", lowPrice: "3.00", highPrice: "4.50", priceCurrency: "USD", offers: [
    { "@type": "Offer", sku: "AGG-NM", price: "4.50", availability: "https://schema.org/InStock" },
    { "@type": "Offer", sku: "AGG-LP", price: "3.00", availability: "https://schema.org/OutOfStock" } ] }));
  assert.deepEqual(nested.offers.map(o => [o.priceCents, o.currency, o.inStock]).sort(), [[300, "USD", false], [450, "USD", true]]);
  assert.equal(new Set(nested.offers.map(o => o.offerKey)).size, 2, "conditions stay distinct offers");
  const plain = await ingestPage(ld({ "@type": "AggregateOffer", price: "7.00", priceCurrency: "USD" }));
  assert.equal(plain.offers[0]?.priceCents, 700);
}

console.log("PASS: testStructuredOfferExtractor (12 assertion groups, including sub-$1, adapter fallback, key stability, AggregateOffer and review regressions)");
