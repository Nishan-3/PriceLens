import assert from "node:assert/strict";

// Offline suite: no database connection is made. Modules that create the shared pool on import need
// a syntactically valid URL, so provide an unused one when none is configured.
process.env.DATABASE_URL ??= "postgresql://offline@localhost/unused";

const {
  MIN_RESPONSE_PAGE_SIZE,
  RESPONSE_SIZE_PAGE_LADDER,
  ShopifyAdapter,
  isBeyondShopifyDepthLimit,
  nextSmallerResponsePageSize,
  rebasePageNumber,
  shopifyLastAccessiblePage,
} = await import("../ingestion/shopifyAdapter.js");
const { PoliteHttpClient } = await import("../ingestion/tcgHttpClient.js");
const {
  RESPONSE_TOO_LARGE_AT_MINIMUM,
  RESPONSE_TOO_LARGE_RETRY_MS,
  classifySubfeedInterruption,
  isDepthLimitInterruption,
  orderDueSubfeeds,
  subfeedDeadlineMs,
  subfeedPriority,
} = await import("../ingestion/tcgCatalogRunner.js");
const { computeRateLimitPauseSeconds, evaluateCandidatePlan, selectCycleEntries } = await import(
  "../services/priceRefreshScheduler.js"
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
const interval = 24 * 3_600_000;
const t = (iso: string) => new Date(iso);
const base = {
  lastError: null as string | null, fitsUnder25kLimit: true, updatedAt: null as Date | null, reportedProductsCount: null as number | null,
  nextPage: 1, pageSize: 250, nextCursor: null as string | null, createdAt: null as Date | null, collectionHandle: null as string | null,
};
{
  const now = Date.parse("2026-12-19T17:30:00Z");
  const rootHead = { ...base, collectionHandle: "__root_head__", scanStatus: "EXHAUSTED" as const, scanStartedAt: t("2026-12-18T17:05:00Z"), lastSyncedAt: t("2026-12-18T17:23:00Z"), reportedProductsCount: 25_000 };
  const lateCollection = { ...base, scanStatus: "EXHAUSTED" as const, scanStartedAt: t("2026-12-18T22:39:00Z"), lastSyncedAt: t("2026-12-18T22:40:00Z") };
  const legacyNoStart = { ...base, scanStatus: "EXHAUSTED" as const, scanStartedAt: null, lastSyncedAt: t("2026-12-18T17:00:00Z") };
  assert.equal(subfeedDeadlineMs(rootHead, interval, now), Date.parse("2026-12-19T17:05:00Z"), "anchored on pass start, not completion");
  assert.equal(subfeedDeadlineMs(lateCollection, interval, now), Date.parse("2026-12-19T22:39:00Z"));
  assert.equal(subfeedDeadlineMs(legacyNoStart, interval, now), Date.parse("2026-12-19T17:00:00Z"), "pre-016 rows fall back to last sync");
  const due = orderDueSubfeeds([lateCollection, rootHead, legacyNoStart], interval, now);
  assert.deepEqual(new Set(due), new Set([legacyNoStart, rootHead]), "completed sub-feeds that are not due never hold back due ones");
  // An unfinished pass is due now and is finished before overdue completed sub-feeds start.
  const inProgress = { ...base, scanStatus: "IN_PROGRESS" as const, nextPage: 4, scanStartedAt: t("2026-12-19T17:00:00Z"), lastSyncedAt: null };
  assert.equal(orderDueSubfeeds([rootHead, inProgress], interval, now)[0], inProgress);
  assert.equal(subfeedDeadlineMs({ ...base, scanStatus: "BLOCKED", scanStartedAt: null, lastSyncedAt: null }, interval, now), null, "blocked feeds are never scheduled");
  // Too large even at the minimum page size: backed off, not retried every cycle.
  const tooLarge = { ...base, scanStatus: "INTERRUPTED" as const, lastError: `${RESPONSE_TOO_LARGE_AT_MINIMUM}: Response exceeds 5242880 bytes`, updatedAt: t("2026-12-19T17:00:00Z"), scanStartedAt: null, lastSyncedAt: null };
  assert.equal(subfeedDeadlineMs(tooLarge, interval, now), Date.parse("2026-12-19T17:00:00Z") + RESPONSE_TOO_LARGE_RETRY_MS);
  assert.equal(orderDueSubfeeds([tooLarge], interval, now).length, 0);
  console.log("PASS each sub-feed keeps an independent deadline anchored on its pass start");
}

// ---- Shopify pagination depth limit: boundary from the effective page size ----
{
  assert.equal(shopifyLastAccessiblePage(250), 100);
  assert.equal(shopifyLastAccessiblePage(125), 200);
  assert.equal(shopifyLastAccessiblePage(100), 250);
  assert.equal(shopifyLastAccessiblePage(25), 1_000);
  assert.equal(shopifyLastAccessiblePage(20), 1_250, "the legacy root step-down size");
  assert.equal(shopifyLastAccessiblePage(5), 5_000);
  assert.equal(shopifyLastAccessiblePage(30), 833, "a non-divisor size stops at the last page fully inside the limit");
  for (const size of [250, 125, 100, 25, 20, 5, 30]) {
    const last = shopifyLastAccessiblePage(size);
    assert.ok(last * size <= 25_000 && (last + 1) * size > 25_000, `page ${last} at ${size} is the last accessible page`);
    assert.equal(isBeyondShopifyDepthLimit(last, size), false);
    assert.equal(isBeyondShopifyDepthLimit(last + 1, size), true);
  }
  console.log("PASS pagination depth boundary is derived from the effective page size, not hardcoded to page 100");
}

// ---- The 22 production checkpoints and HTTP 400 vs other interruptions ----
{
  const now = Date.parse("2026-12-20T03:00:00Z");
  // Exact shape of all 22 rows in production (12-20 02:40Z): INTERRUPTED, 'HTTP 400: HTTP', page 101 at 250,
  // no cursor, over 25k products, and neither pass start nor last sync recorded.
  const prodRows = [116_835, 31_579, 30_785, 116_087, 30_697, 116_933, 116_933].map(reported => ({
    ...base, scanStatus: "INTERRUPTED" as const, lastError: "HTTP 400: HTTP", nextPage: 101, pageSize: 250,
    fitsUnder25kLimit: false, reportedProductsCount: reported, scanStartedAt: null, lastSyncedAt: null,
    updatedAt: t("2026-12-19T00:12:00Z"),
  }));
  for (const row of prodRows) {
    assert.equal(classifySubfeedInterruption(row), "DEPTH_LIMIT");
    assert.equal(isDepthLimitInterruption(row), true);
    assert.equal(subfeedDeadlineMs(row, interval, now), Number.NEGATIVE_INFINITY, "never refreshed under the old rule: due now");
  }
  assert.equal(orderDueSubfeeds(prodRows, interval, now).length, prodRows.length, "every one becomes eligible with no data change");
  // A depth-limited pass that recorded its start is due one interval after that start.
  const withStart = { ...prodRows[0]!, scanStartedAt: t("2026-12-19T22:00:00Z") };
  assert.equal(subfeedDeadlineMs(withStart, interval, now), Date.parse("2026-12-20T22:00:00Z"));
  // The same stop at other page sizes: depth limit only beyond that size's own boundary.
  for (const [pageSize, nextPage] of [[125, 201], [25, 1_001], [5, 5_001], [20, 1_251]] as const) {
    assert.equal(classifySubfeedInterruption({ ...prodRows[0]!, pageSize, nextPage }), "DEPTH_LIMIT", `size ${pageSize}`);
    assert.equal(classifySubfeedInterruption({ ...prodRows[0]!, pageSize, nextPage: nextPage - 1 }), "CLIENT_ERROR", `size ${pageSize} inside the limit`);
  }
  // Unrelated HTTP 400 inside the accessible range: neither permanent exclusion nor a retry every cycle.
  const badRequest = { ...base, scanStatus: "INTERRUPTED" as const, lastError: "HTTP 400: HTTP", nextPage: 3, updatedAt: t("2026-12-20T01:00:00Z"), scanStartedAt: null, lastSyncedAt: null };
  assert.equal(classifySubfeedInterruption(badRequest), "CLIENT_ERROR");
  assert.equal(subfeedDeadlineMs(badRequest, interval, now), Date.parse("2026-12-21T01:00:00Z"));
  // A cursor position is never a depth-limit stop (cursor pagination has no depth limit).
  assert.equal(classifySubfeedInterruption({ ...prodRows[0]!, nextCursor: "https://x.example/products.json?page_info=abc" }), "CLIENT_ERROR");
  // HTTP 429 and server errors are retryable and resume where they stopped.
  for (const lastError of ["HTTP 429: RATE_LIMITED", "HTTP 503: SERVER", "Request timed out after 20000 ms", "Refresh aborted by shutdown signal"]) {
    const row = { ...base, scanStatus: "INTERRUPTED" as const, lastError, nextPage: 40, scanStartedAt: null, lastSyncedAt: null };
    assert.equal(classifySubfeedInterruption(row), "RETRYABLE", lastError);
    assert.equal(subfeedDeadlineMs(row, interval, now), now);
  }
  assert.equal(classifySubfeedInterruption({ ...base, lastError: "HTTP 4000 weird", nextPage: 101 }), "RETRYABLE", "word boundary on the status");
  console.log("PASS the 22 production depth-limit checkpoints become due; HTTP 400 depth stops, other 400s and 429s are told apart");
}

// ---- Fair ordering: large overdue catalogs are not held back by new small collections ----
{
  const now = Date.parse("2026-12-20T03:00:00Z");
  // Dragon Egg shape: root head (230k listings stale) due since 12-19 21:34, six small never-scanned
  // collections discovered at 23:00.
  const rootHead = { ...base, collectionHandle: "__root_head__", scanStatus: "EXHAUSTED" as const, scanStartedAt: t("2026-12-18T21:34:00Z"), lastSyncedAt: t("2026-12-18T23:10:00Z") };
  const newSmall = Array.from({ length: 6 }, (_, i) => ({
    ...base, collectionHandle: `new-${i}`, scanStatus: "PENDING" as const, reportedProductsCount: 400,
    createdAt: t("2026-12-19T23:00:00Z"), scanStartedAt: null, lastSyncedAt: null,
  }));
  const ordered = orderDueSubfeeds([...newSmall, rootHead], interval, now);
  assert.equal(ordered[0], rootHead, "the overdue root head goes first");
  // Starvation protection: a small collection that has waited long enough outranks a large one that just became due.
  const oldSmall = { ...newSmall[0]!, createdAt: t("2026-12-14T00:00:00Z") };
  const justDueLarge = { ...base, scanStatus: "EXHAUSTED" as const, reportedProductsCount: 20_000, scanStartedAt: t("2026-12-19T02:55:00Z"), lastSyncedAt: t("2026-12-19T03:30:00Z") };
  assert.equal(orderDueSubfeeds([justDueLarge, oldSmall], interval, now)[0], oldSmall);
  assert.ok(subfeedPriority(oldSmall, now, now) > subfeedPriority(justDueLarge, Date.parse("2026-12-20T02:55:00Z"), now));
  // Over-25k collections are weighted by what a pass can actually read, not their full size.
  const huge = { ...base, scanStatus: "EXHAUSTED" as const, reportedProductsCount: 116_835, scanStartedAt: t("2026-12-19T00:00:00Z"), lastSyncedAt: null };
  const capSized = { ...huge, reportedProductsCount: 25_000 };
  assert.equal(subfeedPriority(huge, Date.parse("2026-12-20T00:00:00Z"), now), subfeedPriority(capSized, Date.parse("2026-12-20T00:00:00Z"), now));
  // A pass already under way still finishes first (bounds how long its later pages age).
  const midPass = { ...base, scanStatus: "INTERRUPTED" as const, lastError: "HTTP 429: RATE_LIMITED", nextPage: 7, reportedProductsCount: 300, scanStartedAt: t("2026-12-20T02:00:00Z"), lastSyncedAt: null };
  assert.equal(orderDueSubfeeds([rootHead, ...newSmall, midPass], interval, now)[0], midPass);
  console.log("PASS due sub-feeds are ordered by waiting inventory with starvation protection");
}

// ---- Rate-limit pause: bounded exponential backoff with jitter, Retry-After honoured ----
{
  const mid = () => 0.5;
  assert.equal(computeRateLimitPauseSeconds(1, null, 600, 21_600, mid), 600);
  assert.equal(computeRateLimitPauseSeconds(2, null, 600, 21_600, mid), 1_200);
  assert.equal(computeRateLimitPauseSeconds(3, null, 600, 21_600, mid), 2_400);
  assert.equal(computeRateLimitPauseSeconds(30, null, 600, 21_600, mid), 21_600, "bounded");
  assert.equal(computeRateLimitPauseSeconds(1, null, 600, 21_600, () => 0), 480, "-20% jitter");
  assert.equal(computeRateLimitPauseSeconds(1, null, 600, 21_600, () => 0.999999), 720, "+20% jitter");
  assert.equal(computeRateLimitPauseSeconds(30, null, 600, 21_600, () => 0.999999), 21_600, "jitter never exceeds the bound");
  assert.equal(computeRateLimitPauseSeconds(1, 7_200, 600, 21_600, mid), 7_200, "a longer Retry-After wins");
  assert.equal(computeRateLimitPauseSeconds(1, 30, 600, 21_600, mid), 600, "a short Retry-After does not shorten the pause");
  assert.equal(computeRateLimitPauseSeconds(1, 10_000_000, 600, 21_600, mid), 86_400, "absurd Retry-After capped at a day");
  assert.equal(computeRateLimitPauseSeconds(1, Number.NaN, 600, 21_600, mid), 600);
  console.log("PASS rate-limit pause grows exponentially with jitter, is bounded and honours Retry-After");
}

// ---- Fair cycle selection and planner pauses ----
{
  const entry = (id: string) => ({ retailerId: id, slug: id, name: id, targetUrl: null, action: "ENQUEUE" as const, reason: "", refreshIntervalHours: 24, nextRefreshAt: null });
  const strikes = new Map([["a", { rateLimitStrikes: 2 }], ["b", { rateLimitStrikes: 1 }], ["c", { rateLimitStrikes: 0 }], ["d", { rateLimitStrikes: 3 }], ["e", { rateLimitStrikes: 0 }], ["f", { rateLimitStrikes: 0 }]]);
  const { selected, heldBack } = selectCycleEntries(["a", "b", "c", "d", "e", "f"].map(entry), strikes, 5, 1);
  assert.deepEqual(selected.map(e => e.retailerId), ["a", "c", "e", "f"], "one recovering retailer per cycle; healthy retailers fill the rest");
  assert.equal(heldBack, 2);
  const candidate = {
    retailerId: "1", name: "S", slug: "s", baseUrl: "https://s.example", catalogUrl: null, exactProductUrl: null, feedUrl: null,
    platform: "SHOPIFY" as const, discoveryStatus: "SHOPIFY_INDEXABLE", discoveryEndpoint: "https://s.example/products.json",
    discoveryCurrency: "USD", discoveryReason: null, preferredPageSize: 250, maxResponsePageSize: null, retailerLifecycleStatus: "COMPLETED",
    refreshIntervalHours: 24, lastRefreshedAt: null, nextRefreshAt: null, refreshPausedUntil: null, rateLimitedUntil: null,
    rateLimitStrikes: 0, consecutiveFailures: 0, refreshMaxRequests: null, refreshMaxConcurrency: 1, paginationLimitReached: false,
    hasDueSubfeeds: false, hasRunningJob: false, pendingJobId: null, pendingJobScheduledAt: null, pendingJobNextAttemptAt: null,
    staleInStockDemand: 0, staleComparableDemand: 0,
  };
  const now = new Date("2026-12-20T03:00:00Z");
  const later = new Date("2026-12-20T03:30:00Z");
  assert.equal(evaluateCandidatePlan(candidate, now, false).action, "ENQUEUE");
  assert.equal(evaluateCandidatePlan({ ...candidate, rateLimitedUntil: later, rateLimitStrikes: 2 }, now, true).action, "SKIP_PAUSED", "even a forced run respects a 429 pause");
  const cooled = evaluateCandidatePlan(candidate, now, true, true, later);
  assert.equal(cooled.action, "SKIP_PAUSED");
  assert.match(cooled.reason, /Platform-wide rate-limit cooldown for SHOPIFY/);
  assert.equal(evaluateCandidatePlan(candidate, now, false, true, new Date("2026-12-20T02:59:00Z")).action, "ENQUEUE", "an expired cooldown does not pause");
  console.log("PASS recovering retailers cannot monopolize a cycle; 429 pauses and platform cooldowns gate the planner");
}

// ---- HTTP client: 429 classification, header capture, no blind in-client retry ----
{
  let calls = 0;
  const statusFor: Record<string, () => Response> = {
    "/429": () => new Response("slow down", { status: 429, headers: { "x-request-id": "req-1", "set-cookie": "secret=1", "content-type": "text/plain", "cf-ray": "abc-DFW" } }),
    "/429-ra": () => new Response("slow down", { status: 429, headers: { "retry-after": "0", "content-type": "text/plain" } }),
    "/429-long": () => new Response("slow down", { status: 429, headers: { "retry-after": "3600", "content-type": "text/plain" } }),
    "/400": () => new Response("bad", { status: 400, headers: { "content-type": "text/plain" } }),
  };
  const http = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 2, retryBaseDelayMs: 1,
    fetcher: async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
      calls++;
      return statusFor[url.pathname]!();
    },
  });
  await assert.rejects(http.fetchText("https://rl.example/429"), (e: { code: string; status: number; responseHeaders: Record<string, string> }) => {
    assert.equal(e.code, "RATE_LIMITED");
    assert.equal(e.status, 429);
    assert.equal(e.responseHeaders["x-request-id"], "req-1");
    assert.equal(e.responseHeaders["cf-ray"], "abc-DFW");
    assert.equal(e.responseHeaders["set-cookie"], undefined, "cookies are never captured");
    return true;
  });
  assert.equal(calls, 1, "a 429 without Retry-After is not retried in the client");
  const observed = http.getLastRateLimitObservation();
  assert.equal(observed?.host, "rl.example");
  assert.equal(observed?.retryAfterMs, null);
  assert.equal(http.getMetrics().rateLimitedResponses, 1);
  calls = 0;
  await assert.rejects(http.fetchText("https://rl.example/429-ra"), { code: "RATE_LIMITED" });
  assert.equal(calls, 3, "a short Retry-After is honoured in the client (bounded by maxRetries)");
  calls = 0;
  await assert.rejects(http.fetchText("https://rl.example/429-long"), { code: "RATE_LIMITED" });
  assert.equal(calls, 1, "a long Retry-After goes back to the scheduler");
  assert.equal(http.getLastRateLimitObservation()?.retryAfterMs, 3_600_000);
  calls = 0;
  await assert.rejects(http.fetchText("https://rl.example/400"), { code: "HTTP", status: 400 });
  assert.equal(calls, 1, "HTTP 400 is never retried");
  assert.equal(http.getMetrics().rateLimitedResponses, 5);
  console.log("PASS HTTP 429 vs 400 classification, allow-listed header capture and no blind in-client 429 retry");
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
