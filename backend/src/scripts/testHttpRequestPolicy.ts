import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_ROBOTS_CACHE_TTL_MS,
  PoliteHttpClient,
  RecoveryProbeBudget,
  RequestBudget,
  TcgHttpError,
  type HttpRequestObservation,
} from "../ingestion/tcgHttpClient.js";
import { redactUrlForLog, RotatingJsonlLog } from "../services/refreshRequestLog.js";

// Offline tests for the request policy used by the price-refresh daemon: robots.txt caching,
// stoppable request budgets and per-request observation. No network and no database.

function urlOf(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function makeFetcher(log: string[], respond?: (url: string) => Response | undefined): typeof fetch {
  return async input => {
    const url = urlOf(input);
    log.push(url);
    const custom = respond?.(url);
    if (custom) return custom;
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
    return Response.json({ products: [] });
  };
}

// 1. robots.txt is fetched once and reused by scoped clients that share host state, within its TTL.
{
  const log: string[] = [];
  const base = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, fetcher: makeFetcher(log) });
  for (let cycle = 0; cycle < 3; cycle++) {
    const scoped = base.createScopedClient({ requestBudget: new RequestBudget(5) });
    await scoped.fetchJson("https://shop.example/products.json?page=1");
  }
  assert.equal(log.filter(u => u.endsWith("/robots.txt")).length, 1, "one robots.txt fetch across three cycles");
  assert.equal(log.filter(u => u.includes("/products.json")).length, 3);
  assert.equal(DEFAULT_ROBOTS_CACHE_TTL_MS, 24 * 3_600_000);
  console.log("PASS robots.txt is cached across scoped clients and cycles");
}

// 2. An expired robots.txt entry is fetched again (TTL 0 forces a re-check every request).
{
  const log: string[] = [];
  const client = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, robotsCacheTtlMs: 0, fetcher: makeFetcher(log) });
  await client.fetchJson("https://ttl.example/products.json?page=1");
  await client.fetchJson("https://ttl.example/products.json?page=2");
  assert.equal(log.filter(u => u.endsWith("/robots.txt")).length, 2, "an expired cache entry is refreshed");
  console.log("PASS expired robots.txt entries are re-fetched");
}

// 3. A failed robots.txt fetch is never cached as "allow everything".
{
  const log: string[] = [];
  let robotsDown = true;
  const client = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1,
    fetcher: makeFetcher(log, url => (url.endsWith("/robots.txt") && robotsDown ? new Response("down", { status: 500 }) : undefined)),
  });
  await assert.rejects(client.fetchJson("https://flaky.example/products.json"), TcgHttpError);
  assert.equal(log.filter(u => u.includes("/products.json")).length, 0, "no catalog request without a policy check");
  robotsDown = false;
  await client.fetchJson("https://flaky.example/products.json");
  assert.equal(log.filter(u => u.endsWith("/robots.txt")).length, 2, "the failure was not cached");
  console.log("PASS a failed robots.txt check is not cached and blocks the request");
}

// 4. A stopped budget refuses every later request with BUDGET_EXCEEDED and sends nothing.
{
  const log: string[] = [];
  const budget = new RequestBudget(10);
  const client = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, requestBudget: budget, fetcher: makeFetcher(log) });
  await client.fetchJson("https://stop.example/products.json?page=1");
  const sentBefore = log.length;
  assert.equal(budget.isStopped, false);
  budget.stop();
  assert.equal(budget.isStopped, true);
  assert.equal(budget.remaining(), 0);
  assert.equal(budget.tryConsume(), false);
  await assert.rejects(
    client.fetchJson("https://stop.example/products.json?page=2"),
    (error: unknown) => error instanceof TcgHttpError && error.code === "BUDGET_EXCEEDED",
  );
  assert.equal(log.length, sentBefore, "a stopped budget sends no request");
  const unlimited = new RequestBudget(null);
  assert.equal(unlimited.remaining(), null);
  unlimited.stop();
  assert.equal(unlimited.remaining(), 0, "stop() also ends an unlimited budget");
  console.log("PASS stopped request budgets refuse further requests without sending them");
}

// 5. Every request actually sent is observed once, including robots.txt, 429s and network errors.
{
  const seen: HttpRequestObservation[] = [];
  const client = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 0,
    onRequest: o => {
      seen.push(o);
      throw new Error("observer failures are ignored");
    },
    fetcher: async input => {
      const url = urlOf(input);
      if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
      if (url.includes("limited")) return new Response("slow down", { status: 429, headers: { "retry-after": "60", "content-type": "text/plain" } });
      if (url.includes("broken")) throw new TypeError("socket hang up");
      return Response.json({ products: [1, 2, 3] });
    },
  });
  await client.fetchJson("https://obs.example/products.json?ok");
  await assert.rejects(client.fetchJson("https://obs.example/products.json?limited"));
  await assert.rejects(client.fetchJson("https://obs.example/products.json?broken"));
  assert.equal(seen.length, 4, "robots + ok + 429 + network error");
  const [robots, ok, limited, broken] = seen;
  assert.equal(robots!.url, "https://obs.example/robots.txt");
  assert.equal(ok!.status, 200);
  assert.ok(ok!.bytes > 0);
  assert.equal(ok!.host, "obs.example");
  assert.equal(limited!.status, 429);
  assert.equal(limited!.retryAfterRaw, "60");
  assert.equal(limited!.errorCode, "RATE_LIMITED");
  assert.equal(broken!.status, null);
  assert.equal(broken!.errorCode, "NETWORK");
  assert.ok(seen.every(o => o.durationMs >= 0 && !Number.isNaN(Date.parse(o.startedAt))));
  assert.equal(client.getMetrics().requestsSent, seen.length, "observations match the request counter");
  console.log("PASS every request sent is observed once with status, bytes, timing and Retry-After");
}

// 6. A recovery probe budget allows one robots.txt check and exactly ONE catalog request.
{
  const budget = new RecoveryProbeBudget();
  assert.equal(budget.remaining(), 2);
  assert.equal(budget.tryConsume("https://p.example/robots.txt"), true);
  assert.equal(budget.tryConsume("https://p.example/robots.txt"), false, "no second policy fetch");
  assert.equal(budget.tryConsume("https://p.example/products.json?page=1"), true);
  assert.equal(budget.catalogRequestsUsed, 1);
  assert.equal(budget.remaining("https://p.example/products.json?page=2"), 0);
  assert.equal(budget.tryConsume("https://p.example/products.json?page=2"), false, "no second catalog request");
  const cached = new RecoveryProbeBudget();
  assert.equal(cached.tryConsume("https://p.example/products.json?page=1"), true);
  assert.equal(cached.tryConsume("https://p.example/products.json?page=2"), false, "an unused policy slot is never spent on catalog pages");
  assert.equal(cached.tryConsume(), false, "a request of unknown kind counts as catalog");
  const stopped = new RecoveryProbeBudget();
  stopped.stop();
  assert.equal(stopped.tryConsume("https://p.example/robots.txt"), false);

  // Through the client: a retry of a throttled catalog request (Retry-After 1 s) is refused by the budget.
  const log: string[] = [];
  const client = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 3, retryBaseDelayMs: 1, maxRetryWaitMs: 5_000, requestBudget: new RecoveryProbeBudget(),
    fetcher: makeFetcher(log, url => (url.includes("/products.json")
      ? new Response("slow down", { status: 429, headers: { "retry-after": "1", "content-type": "text/plain" } })
      : undefined)),
  });
  await assert.rejects(client.fetchJson("https://probe.example/products.json?page=1"));
  assert.equal(log.filter(u => u.includes("/products.json")).length, 1, "exactly one catalog request, no retry");
  assert.equal(log.filter(u => u.endsWith("/robots.txt")).length, 1);
  console.log("PASS a recovery probe budget allows one policy check and exactly one catalog request");
}

// 7. Request-log URLs keep only pagination values; credentials, fragments and other values are redacted.
{
  assert.equal(redactUrlForLog("https://shop.example/products.json?limit=250&page=3"), "https://shop.example/products.json?limit=250&page=3");
  assert.equal(
    redactUrlForLog("https://user:secret@shop.example/collections/x/products.json?page_info=abc123&limit=250&token=t0p&sig=zz#frag"),
    "https://shop.example/collections/x/products.json?page_info=REDACTED&limit=250&token=REDACTED&sig=REDACTED",
  );
  assert.equal(redactUrlForLog("https://shop.example/sitemap.xml?from=1&to=99"), "https://shop.example/sitemap.xml?from=REDACTED&to=REDACTED");
  assert.equal(redactUrlForLog("not a url ?token=secret"), "[unparseable-url]");
  console.log("PASS request-log URLs redact every query value except limit and page");
}

// 8. The request log is created 0600 and rotates at its size bound (at most about 2 x maxBytes on disk).
{
  const dir = mkdtempSync(path.join(tmpdir(), "pricelens-reqlog-"));
  try {
    const file = path.join(dir, "requests.jsonl");
    writeFileSync(file, "");
    chmodSync(file, 0o644);
    const errors: Error[] = [];
    const log = new RotatingJsonlLog(file, 4096, e => errors.push(e));
    assert.equal(statSync(file).mode & 0o777, 0o600, "an existing file is tightened to 0600");
    const record = { url: "https://x.example/products.json?page=1", pad: "x".repeat(200) };
    for (let i = 0; i < 200; i++) log.write({ ...record, i });
    log.close();
    assert.ok(existsSync(`${file}.1`), "the log rotated");
    assert.ok(statSync(file).size <= 4096 && statSync(`${file}.1`).size <= 4096, "each file stays within the bound");
    assert.equal(statSync(`${file}.1`).mode & 0o777, 0o600);
    const lines = readFileSync(file, "utf8").trim().split("\n");
    assert.ok(lines.every(l => JSON.parse(l).pad.length === 200), "only whole JSON lines are written");
    assert.equal(JSON.parse(lines.at(-1)!).i, 199, "the newest record is in the current file");
    assert.equal(errors.length, 0);
    const broken = new RotatingJsonlLog(path.join(dir, "missing-dir", "x.jsonl"), 4096, e => errors.push(e));
    assert.equal(broken.enabled, false);
    broken.write(record);
    assert.equal(errors.length, 1, "a failing log reports once and never throws");
    assert.throws(() => new RotatingJsonlLog(file, 10), RangeError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log("PASS the request log is 0600, rotates at its bound and never throws");
}

console.log("HTTP request policy tests passed.");
