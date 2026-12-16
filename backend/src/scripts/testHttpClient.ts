import assert from "node:assert/strict";
import { ReadableStream } from "node:stream/web";
import { fetchHtml, HttpClientError, PRACTICE_URL } from "../ingestion/httpClient.js";
import { extractPracticeProducts } from "../extractors/practiceExtractor.js";

const fixture = `<div class="card thumbnail">
  <a class="title" title="Laptop &amp; case" href="product/7">Laptop...</a>
  <span class="price">$399.99</span><p class="description">Light <b>laptop</b></p>
  <p class="review-count">0 reviews</p>
</div>
<div class="thumbnail"><a class="title">Second laptop</a></div>`;
const headers = { "Content-Type": "text/html; charset=UTF-8" };
const original = globalThis.fetch;
let calls = 0;
let respond: (signal: AbortSignal) => Response | Promise<Response>;
globalThis.fetch = async (url, options) => {
  calls++;
  assert.equal(url, PRACTICE_URL);
  assert.equal(options?.redirect, "manual");
  assert.ok(options.signal);
  return respond(options.signal);
};

async function fails(code: HttpClientError["code"], timeout = 10_000) {
  const before = calls;
  await assert.rejects(fetchHtml(PRACTICE_URL, timeout), (error: unknown) =>
    error instanceof HttpClientError && error.code === code);
  assert.equal(calls, before + 1);
}

try {
  for (const url of [PRACTICE_URL.replace("https:", "http:"), PRACTICE_URL + "?page=2",
    "https://example.org/"]) {
    await assert.rejects(fetchHtml(url), { code: "DESTINATION" });
  }
  for (const timeout of [0, -1, 0.5, NaN, Infinity, 2_147_483_648]) {
    await assert.rejects(fetchHtml(PRACTICE_URL, timeout), RangeError);
  }
  assert.equal(calls, 0);
  respond = () => new Response(fixture, { headers });
  const html = await fetchHtml(PRACTICE_URL);
  assert.equal(html, fixture);
  assert.deepEqual(extractPracticeProducts(html, PRACTICE_URL), [
    { title: "Laptop & case", price: "$399.99", description: "Light laptop",
      url: "https://webscraper.io/test-sites/e-commerce/static/computers/product/7",
      reviewCount: 0 },
    { title: "Second laptop", price: null, description: null, url: null, reviewCount: null },
  ]);

  const nested = `<div class="thumbnail">
    <a class="title" href="/parent">Parent</a>
    <span class="price">$500</span><span class="review-count">9 reviews</span>
    <div class="description">Outer
      <div class="thumbnail">
        <a class="title" href="/child">Child</a>
        <span class="price">$10</span><span itemprop="reviewCount">1 review</span>
      </div>
    </div>
  </div>`;
  assert.deepEqual(extractPracticeProducts(nested, PRACTICE_URL), [
    { title: "Parent", url: "https://webscraper.io/parent", price: "$500", reviewCount: 9, description: "Outer" },
    { title: "Child", url: "https://webscraper.io/child", price: "$10", reviewCount: 1, description: null },
  ]);
  const malformed = '<div class="thumbnail"><a class="title" href="https://["></a><p class="review-count">many';
  assert.deepEqual(extractPracticeProducts(malformed, PRACTICE_URL), [
    { title: null, url: null, price: null, reviewCount: null, description: null },
  ]);

  respond = () => new Response(new Uint8Array());
  await fails("CONTENT_TYPE");
  for (const type of [
    "text/html", "text/html;charset=utf8", "text/html; charset='UTF-8'",
    'TEXT/HTML; note="a;b"; ChArSeT = "UtF-8"',
  ]) {
    respond = () => new Response("Café 🎧", { headers: { "Content-Type": type } });
    assert.equal(await fetchHtml(PRACTICE_URL), "Café 🎧");
  }
  for (const type of ["text/html; charset=windows-1252", 'text/html; CHARSET="ISO-8859-1"',
    "text/html; charset=UTF-8; charset=utf-16"]) {
    respond = () => new Response(fixture, { headers: { "Content-Type": type } });
    await fails("UNSUPPORTED_CHARSET");
  }

  respond = signal => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });
  await fails("TIMEOUT", 20);
  respond = signal => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(signal.reason));
    },
  }), { headers });
  await fails("TIMEOUT", 20);
  respond = () => { throw new TypeError("connection lost"); };
  await fails("NETWORK");

  for (const [status, code] of [
    [403, "FORBIDDEN"], [404, "NOT_FOUND"], [500, "SERVER"], [503, "SERVER"],
    [400, "HTTP"], [302, "REDIRECT"],
  ] as const) {
    respond = () => new Response(null, { status, headers: { Location: "https://example.org/" } });
    await fails(code);
  }
  for (const retryAfter of ["60", "Fri, 31 Dec 2027 23:59:59 GMT"]) {
    respond = () => new Response(null, { status: 429, headers: { "Retry-After": retryAfter } });
    const before: number = calls;
    await assert.rejects(fetchHtml(PRACTICE_URL), { code: "RATE_LIMITED", status: 429, retryAfter });
    assert.equal(calls, before + 1);
  }
  respond = () => Response.json({});
  await fails("CONTENT_TYPE");
  const limit = 2 * 1024 * 1024;
  respond = () => new Response(new Uint8Array(limit), { headers });
  assert.equal((await fetchHtml(PRACTICE_URL)).length, limit);
  let cancelled = false;
  respond = () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(limit));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() { cancelled = true; },
  }), { headers });
  await fails("BODY_TOO_LARGE");
  assert.ok(cancelled);
  console.log("HTTP client and practice extractor tests passed (mock fetch).");
} finally {
  globalThis.fetch = original;
}
