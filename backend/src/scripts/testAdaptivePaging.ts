import assert from "node:assert/strict";

// Offline suite: no database connection is made. Modules that create the shared pool on import need
// a syntactically valid URL, so provide an unused one when none is configured.
process.env.DATABASE_URL ??= "postgresql://offline@localhost/unused";

const {
  MIN_RESPONSE_PAGE_SIZE,
  RESPONSE_SIZE_PAGE_LADDER,
  ShopifyAdapter,
  nextSmallerResponsePageSize,
  rebasePageNumber,
} = await import("../ingestion/shopifyAdapter.js");
const { PoliteHttpClient } = await import("../ingestion/tcgHttpClient.js");
const { RESPONSE_TOO_LARGE_AT_MINIMUM, RESPONSE_TOO_LARGE_RETRY_MS, orderDueSubfeeds, subfeedDeadlineMs } = await import(
  "../ingestion/tcgCatalogRunner.js"
);
const { isPublishablePrice, placeholderPriceKey } = await import("../services/tcgPersistenceService.js");

// ---- Ladder and offset arithmetic ----
assert.deepEqual([...RESPONSE_SIZE_PAGE_LADDER], [250, 125, 25, 5]);
for (let i = 1; i < RESPONSE_SIZE_PAGE_LADDER.length; i++) {
  assert.equal(RESPONSE_SIZE_PAGE_LADDER[i - 1]! % RESPONSE_SIZE_PAGE_LADDER[i]!, 0, "each size divides the previous one");
}
assert.equal(nextSmallerResponsePageSize(250), 125);
assert.equal(nextSmallerResponsePageSize(100), 25, "non-ladder sizes step to the next smaller ladder size");
assert.equal(nextSmallerResponsePageSize(MIN_RESPONSE_PAGE_SIZE), null);
assert.equal(rebasePageNumber(13, 250, 125), 25, "page 13 at 250 starts at product 3000 = page 25 at 125");
assert.equal(rebasePageNumber(25, 125, 25), 121);
assert.equal(rebasePageNumber(1, 250, 5), 1);
assert.equal(rebasePageNumber(3, 100, 25), 9);
assert.equal(rebasePageNumber(2, 20, 25), 1, "non-divisible sizes start earlier, never later");
console.log("PASS page-size ladder divides exactly and rebasing never skips products");

// ---- Mock store: response size grows with page size, so the byte cap trips at chosen sizes ----
const TOTAL_PRODUCTS = 3_200;
const PAD = "x".repeat(520);
function product(id: number) {
  return {
    id,
    title: `Mock Card ${id} [Mock Set]`,
    handle: `mock-card-${id}`,
    product_type: "Single",
    tags: [],
    body_html: PAD,
    variants: [{ id: id * 10, title: "Near Mint", price: "1.00", available: true }],
  };
}
interface Captured { url: string; ifNoneMatch: string | null }
function mockStore(captured: Captured[]) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
    const parsed = new URL(url);
    captured.push({ url, ifNoneMatch: headers.get("if-none-match") });
    const limit = Number(parsed.searchParams.get("limit") ?? "50");
    let offset: number;
    const pageInfo = parsed.searchParams.get("page_info");
    if (pageInfo) offset = Number(pageInfo);
    else offset = (Number(parsed.searchParams.get("page") ?? "1") - 1) * limit;
    const ids = Array.from({ length: Math.max(0, Math.min(limit, TOTAL_PRODUCTS - offset)) }, (_, i) => offset + i + 1);
    const responseHeaders: Record<string, string> = { "content-type": "application/json; charset=utf-8", etag: `W/"${offset}-${limit}"` };
    if (pageInfo && offset + limit < TOTAL_PRODUCTS) {
      responseHeaders.link = `<https://big.example/products.json?limit=${limit}&page_info=${offset + limit}>; rel="next"`;
    }
    return new Response(JSON.stringify({ products: ids.map(product) }), { headers: responseHeaders });
  };
}
const entry = {
  sourceRowNumber: 1, sourceFile: "mock.md", name: "Big Store", slug: "big-store", normalizedDomain: "big.example",
  homepageUrl: "https://big.example/", catalogUrl: null, exactProductUrl: null, feedUrl: null, feedNote: null,
};
const bytesPerProduct = JSON.stringify(product(1000)).length;
// 25 products fit, 125 do not.
const maxBytes = bytesPerProduct * 40;

async function scan(options: { startPage?: number; startCursor?: string; pageSize: number; maxPages: number; maxBytes: number; etags?: Record<string, { etag: string; lastModified: null }> }) {
  const captured: Captured[] = [];
  const http = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, maxBytes: options.maxBytes, fetcher: mockStore(captured) });
  const seen: number[] = [];
  const batches: Array<{ pageNumber: number; pageSize: number | undefined }> = [];
  const result = await new ShopifyAdapter(http).ingestFeed(entry, {
    endpointUrl: "https://big.example/products.json",
    currency: "USD",
    pageSize: options.pageSize,
    maxPages: options.maxPages,
    ...(options.startPage ? { startPage: options.startPage } : {}),
    ...(options.startCursor ? { startCursor: options.startCursor } : {}),
    ...(options.etags ? { existingPageEtags: options.etags } : {}),
    collectOffers: false,
    extractedAt: "2026-12-19T12:00:00Z",
    onPage: async batch => {
      seen.push(...batch.productIds.map(Number));
      batches.push({ pageNumber: batch.pageNumber, pageSize: batch.pageSize });
    },
  });
  return { result, seen, batches, captured };
}
const contiguous = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

// rbicru7 shape: mid-scan checkpoint at page 13 (250), and that page is larger than the cap.
{
  const { result, seen, batches, captured } = await scan({ startPage: 13, pageSize: 250, maxPages: 3, maxBytes });
  assert.deepEqual(captured.map(c => new URL(c.url).searchParams.get("limit")), ["250", "125", "25", "25", "25"]);
  assert.deepEqual(captured.slice(0, 3).map(c => new URL(c.url).searchParams.get("page")), ["13", "25", "121"]);
  assert.deepEqual(seen, contiguous(3_001, 75), "resumes at the exact product offset: nothing skipped or repeated");
  assert.deepEqual(batches.map(b => b.pageSize), [25, 25, 25], "every persisted page reports its own page size");
  assert.equal(result.effectivePageSize, 25);
  assert.equal(result.pageSizeReductions, 2);
  assert.equal(result.nextPage, 124);
  assert.equal((result.nextPage - 1) * result.effectivePageSize, 3_075, "next_page and page_size describe the next product");
  assert.equal(result.paginationStatus, "CAPPED");
  assert.equal(result.responseTooLargeAtMinimum, false);
  console.log("PASS oversized mid-scan page steps down and resumes at the same product offset");
}

// Whole catalog from page 1: every product exactly once after the step-down.
{
  const { result, seen } = await scan({ pageSize: 250, maxPages: 200, maxBytes });
  assert.equal(result.paginationStatus, "EXHAUSTED");
  assert.equal(seen.length, TOTAL_PRODUCTS);
  assert.equal(new Set(seen).size, TOTAL_PRODUCTS, "no duplicated inventory");
  assert.deepEqual(seen, contiguous(1, TOTAL_PRODUCTS));
  console.log("PASS full scan after step-down covers every product exactly once");
}

// Validators recorded at the old size are never sent at the new size.
{
  const etags = { "page:13": { etag: 'W/"stale"', lastModified: null }, "page:25": { etag: 'W/"stale-too"', lastModified: null } };
  const { captured } = await scan({ startPage: 13, pageSize: 250, maxPages: 1, maxBytes, etags });
  assert.equal(captured[0]!.ifNoneMatch, 'W/"stale"', "the first attempt still uses its own validator");
  assert.ok(captured.slice(1).every(c => c.ifNoneMatch === null), "no stale validator after a page-size change");
  console.log("PASS stale page validators are dropped when the page size changes");
}

// Cursor pagination: the limit in the continuation URL is rewritten; the cursor position is kept.
{
  const { result, seen, captured } = await scan({
    startCursor: "https://big.example/products.json?limit=250&page_info=500", pageSize: 250, maxPages: 2, maxBytes,
  });
  assert.equal(new URL(captured[1]!.url).searchParams.get("page_info"), "500");
  assert.equal(new URL(captured[1]!.url).searchParams.get("limit"), "125");
  assert.deepEqual(seen, contiguous(501, 50));
  assert.equal(result.effectivePageSize, 25);
  console.log("PASS cursor pagination keeps its position when the page size shrinks");
}

// Even the minimum size is too large: bounded attempts, consistent position, reported as such.
{
  const { result, captured } = await scan({ startPage: 13, pageSize: 250, maxPages: 5, maxBytes: bytesPerProduct * 3 });
  assert.equal(captured.length, RESPONSE_SIZE_PAGE_LADDER.length, "one attempt per ladder size, then stop");
  assert.equal(result.responseTooLargeAtMinimum, true);
  assert.equal(result.paginationStatus, "INTERRUPTED");
  assert.equal(result.errorCode, "BODY_TOO_LARGE");
  assert.equal(result.pagesFetched, 0);
  assert.equal(result.effectivePageSize, MIN_RESPONSE_PAGE_SIZE);
  assert.equal((result.nextPage - 1) * result.effectivePageSize, 3_000, "checkpoint position is unchanged in product terms");
  console.log("PASS response too large at the minimum page size stops after bounded retries");
}

// ---- Sub-feed deadlines (Stomping Grounds shape) ----
{
  const interval = 24 * 3_600_000;
  const t = (iso: string) => new Date(iso);
  const now = Date.parse("2026-12-19T17:30:00Z");
  const base = { lastError: null, fitsUnder25kLimit: true, updatedAt: null, reportedProductsCount: null };
  const rootHead = { ...base, scanStatus: "EXHAUSTED" as const, scanStartedAt: t("2026-12-18T17:05:00Z"), lastSyncedAt: t("2026-12-18T17:23:00Z"), reportedProductsCount: 25_000 };
  const lateCollection = { ...base, scanStatus: "EXHAUSTED" as const, scanStartedAt: t("2026-12-18T22:39:00Z"), lastSyncedAt: t("2026-12-18T22:40:00Z") };
  const legacyNoStart = { ...base, scanStatus: "EXHAUSTED" as const, scanStartedAt: null, lastSyncedAt: t("2026-12-18T17:00:00Z") };
  assert.equal(subfeedDeadlineMs(rootHead, interval, now), Date.parse("2026-12-19T17:05:00Z"), "anchored on pass start, not completion");
  assert.equal(subfeedDeadlineMs(lateCollection, interval, now), Date.parse("2026-12-19T22:39:00Z"));
  assert.equal(subfeedDeadlineMs(legacyNoStart, interval, now), Date.parse("2026-12-19T17:00:00Z"), "pre-016 rows fall back to last sync");
  const due = orderDueSubfeeds([lateCollection, rootHead, legacyNoStart], interval, now);
  assert.deepEqual(due, [legacyNoStart, rootHead], "completed sub-feeds that are not due never hold back due ones");
  // An unfinished pass is due now and is finished before overdue completed sub-feeds start.
  const inProgress = { ...base, scanStatus: "IN_PROGRESS" as const, scanStartedAt: t("2026-12-19T17:00:00Z"), lastSyncedAt: null };
  assert.equal(orderDueSubfeeds([rootHead, inProgress], interval, now)[0], inProgress);
  // Never schedulable: blocked, and beyond Shopify's 25k depth limit.
  assert.equal(subfeedDeadlineMs({ ...base, scanStatus: "BLOCKED", scanStartedAt: null, lastSyncedAt: null }, interval, now), null);
  assert.equal(subfeedDeadlineMs({ ...base, scanStatus: "INTERRUPTED", lastError: "HTTP 400: HTTP", fitsUnder25kLimit: false, scanStartedAt: null, lastSyncedAt: null }, interval, now), null);
  // Too large even at the minimum page size: backed off, not retried every cycle.
  const tooLarge = { ...base, scanStatus: "INTERRUPTED" as const, lastError: `${RESPONSE_TOO_LARGE_AT_MINIMUM}: Response exceeds 5242880 bytes`, updatedAt: t("2026-12-19T17:00:00Z"), scanStartedAt: null, lastSyncedAt: null };
  assert.equal(subfeedDeadlineMs(tooLarge, interval, now), Date.parse("2026-12-19T17:00:00Z") + RESPONSE_TOO_LARGE_RETRY_MS);
  assert.equal(orderDueSubfeeds([tooLarge], interval, now).length, 0);
  console.log("PASS each sub-feed keeps an independent deadline anchored on its pass start");
}

// ---- Placeholder prices are source-specific; expensive cards stay valid ----
{
  const cardshq = new Set([placeholderPriceKey("USD", 999_999_900), placeholderPriceKey("USD", 99_999_999)]);
  assert.equal(isPublishablePrice(999_999_900, "USD", cardshq), false);
  assert.equal(isPublishablePrice(999_999_900, "usd", cardshq), false, "currency comparison is case-insensitive");
  assert.equal(isPublishablePrice(999_999_900, "USD", new Set()), true, "the same amount elsewhere is not a placeholder");
  assert.equal(isPublishablePrice(20_604_379, "USD", cardshq), true, "a $206,043.79 card is a valid price");
  assert.equal(isPublishablePrice(0, "USD", cardshq), false);
  assert.equal(isPublishablePrice(-1, "USD", cardshq), false);
  assert.equal(isPublishablePrice(Number.NaN, "USD", cardshq), false, "malformed prices are never publishable");
  console.log("PASS placeholder protection is exact and source-specific with no universal price ceiling");
}

console.log("Adaptive paging, deadline and price-validity tests passed.");
