/**
 * Read-only acceptance check for a deployed beta:
 *   npm run beta:check -- https://<api-host> https://<frontend-host>
 */
import { eligibleRetailers } from "./betaSnapshot.js";

const [api, web] = process.argv.slice(2).map(u => u.replace(/\/+$/, ""));
if (!api || !web) {
  console.error("Usage: npm run beta:check -- <api URL> <frontend URL>");
  process.exit(2);
}

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
// The first request may wake a sleeping service, which takes about a minute.
const get = (url: string, headers: Record<string, string> = {}, method = "GET") =>
  fetch(url, { method, headers, redirect: "manual", signal: AbortSignal.timeout(120_000) });

const started = Date.now();
check("API is up", (await get(`${api}/health`)).status === 200, `${Date.now() - started} ms`);
check("API reaches its database", (await get(`${api}/ready`)).status === 200);

const allowed = await get(`${api}/api/cards?limit=100`, { Origin: web });
check("CORS allows the frontend", allowed.headers.get("access-control-allow-origin") === web);
check("CORS exposes Retry-After", (allowed.headers.get("access-control-expose-headers") ?? "").includes("Retry-After"));
check("CORS refuses other sites", (await get(`${api}/health`, { Origin: "https://evil.example" })).headers.get("access-control-allow-origin") === null);
check("API does not name its framework", allowed.headers.get("x-powered-by") === null);
for (const method of ["POST", "PUT", "DELETE"]) {
  check(`${method} is not served`, (await get(`${api}/api/cards`, {}, method)).status === 404);
}

const limit = Number(allowed.headers.get("ratelimit-limit"));
check("Rate limit is on", limit > 0 && limit <= 300, `${limit}/min`);
// Invented client addresses must not get a fresh allowance.
const left: number[] = [];
for (let i = 1; i <= 4; i++) {
  const res = await get(`${api}/api/cards/stats`, { "X-Forwarded-For": `203.0.113.${i}` });
  left.push(Number(res.headers.get("ratelimit-remaining")));
}
check("Rate limit ignores invented addresses", left.some((n, i) => i > 0 && n < left[i - 1]!), `remaining ${left.join(", ")}`);

interface Card { id: string }
interface Offer { retailer: { slug: string }; freshness: { isFresh: boolean } }
const cards = ((await allowed.json()) as { data: Card[] }).data;
check("Search returns cards", cards.length > 0, `${cards.length}`);
const slugs = new Set(eligibleRetailers().map(r => r.slug));
const seen = new Set<string>();
let staleRanked = 0;
for (const card of cards.slice(0, 15)) {
  const body = (await (await get(`${api}/api/cards/${card.id}/offers`)).json()) as
    { data: { groups: { offers: Offer[]; excludedOffers: Offer[] }[] } };
  for (const g of body.data.groups) {
    for (const o of [...g.offers, ...g.excludedOffers]) seen.add(o.retailer.slug);
    staleRanked += g.offers.filter(o => !o.freshness.isFresh).length;
  }
}
check("Only eligible stores appear", seen.size > 0 && [...seen].every(s => slugs.has(s)), [...seen].join(", "));
check("No stale price is ranked", staleRanked === 0);
const fresh = (await (await get(`${api}/api/cards?inStockOnly=true&limit=1`)).json()) as { pagination: { total: number } };
check("Some prices are under 24 hours old", fresh.pagination.total > 0, `${fresh.pagination.total} cards; if 0, publish again`);

const home = await get(web);
const html = await home.text();
check("Frontend is up", home.status === 200 && html.includes('id="root"'));
const csp = home.headers.get("content-security-policy") ?? "";
check("Frontend policy names the API", csp.includes(api) && csp.includes("frame-ancestors 'none'"));
check("Frontend asks not to be indexed", (home.headers.get("x-robots-tag") ?? "").includes("noindex"));
check("Deep links load the app", (await get(`${web}/search?q=box`)).status === 200);
const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
const js = script ? await (await get(web + script)).text() : "";
check("Frontend build uses this API", js.includes(api));

console.log(failures ? `${failures} check(s) failed` : "All checks passed");
process.exitCode = failures ? 1 : 0;
