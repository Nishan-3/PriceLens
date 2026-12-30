/**
 * Read-only acceptance check for the hosted site:
 *   npm run hosted:check -- https://<api-host> https://<website-host>
 */
import { readFileSync } from "node:fs";

const [api, web] = process.argv.slice(2).map(u => u.replace(/\/+$/, ""));
if (!api || !web) {
  console.error("Usage: npm run hosted:check -- <API URL> <website URL>");
  process.exit(2);
}
const { publicRetailers } = JSON.parse(readFileSync(new URL("../../config/compact-catalog-policy.json", import.meta.url), "utf8")) as { publicRetailers: string[] };

let failures = 0;
function check(name: string, ok: boolean, detail: string | number = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === "" ? "" : ` (${detail})`}`);
}
// The first request may wake a sleeping service, which takes about a minute.
const get = (url: string, headers: Record<string, string> = {}, method = "GET") =>
  fetch(url, { method, headers, redirect: "manual", signal: AbortSignal.timeout(120_000) });
interface Item { id: string; name: string; game: string; storeCount: number; imageUrl: string | null; price: { cents: number; currency: string; isCurrent: boolean; stock?: string } | null }
interface Offer { itemPriceCents: number | null; inStock: boolean | null; availableQuantity: number | null; retailer: { slug: string }; productUrl: string; imageUrl: string | null; freshness: { isFresh: boolean; lastCheckedAt: string | null } }
interface Summary { products: number; listings: number; stores: number; multiStoreCards: number; comparableCards: number; games: { domain: string; game: string; products: number }[]; valuable: Item[] }
const read = async <T>(path: string) => (await (await get(`${api}/api/catalog${path}`)).json()) as { data: T; pagination: { total: number; totalPages: number } };

const started = Date.now();
check("API is up", (await get(`${api}/health`)).status === 200, `${Date.now() - started} ms`);
check("API reaches its database", (await get(`${api}/ready`)).status === 200);

const first = await get(`${api}/api/catalog/search?limit=60`, { Origin: web });
check("CORS allows the website", first.headers.get("access-control-allow-origin") === web);
check("CORS exposes Retry-After", (first.headers.get("access-control-expose-headers") ?? "").includes("Retry-After"));
check("CORS refuses other sites", (await get(`${api}/health`, { Origin: "https://evil.example" })).headers.get("access-control-allow-origin") === null);
check("API does not name its framework", first.headers.get("x-powered-by") === null);
for (const method of ["POST", "PUT", "DELETE"]) check(`${method} is not served`, (await get(`${api}/api/catalog/search`, {}, method)).status === 404);
for (const path of ["/api/cards", "/api/products"]) check(`${path} is not served`, (await get(api + path)).status === 404);

const limit = Number(first.headers.get("ratelimit-limit"));
check("Rate limit is on", limit > 0 && limit <= 300, `${limit}/min`);
// Invented client addresses must not get a fresh allowance.
// Every request, whatever address it claims, must be counted against this computer alone.
const left: number[] = [];
if (60 - new Date().getSeconds() < 15) await new Promise(done => setTimeout(done, 15_000));
for (let i = 1; i <= 8; i++) left.push(Number((await get(`${api}/api/catalog/summary`, { Connection: "close", ...(i % 2 ? { "X-Forwarded-For": `203.0.113.${i}` } : {}) })).headers.get("ratelimit-remaining")));
check("Rate limit counts each visitor once, and ignores invented addresses", left.every((n, i) => i === 0 || n === left[i - 1]! - 1), `remaining ${left.join(", ")}`);

const { data: summary } = await read<Summary>("/summary");
const { data: items, pagination } = (await first.json()) as { data: Item[]; pagination: { total: number } };
check("Search returns the whole catalog", pagination.total === summary.products && items.length > 0, `${pagination.total} products`);
check("Homepage has high-value picks", summary.valuable.length > 0, summary.valuable.length);
const lead = items.filter(i => i.price?.currency === "USD");
const firstOut = lead.findIndex(i => i.price!.stock === "OUT");
check("Sold-out products follow available ones", firstOut < 0 || lead.slice(firstOut).every(i => i.price!.stock === "OUT"));
const cents = lead.slice(0, firstOut < 0 ? undefined : firstOut).map(i => i.price!.cents);
if (summary.multiStoreCards === 0) check("The most valuable products lead", cents.every((c, i) => i === 0 || c <= cents[i - 1]!));
for (const g of summary.games.slice(0, 5)) {
  const found = await read<Item[]>(`/search?game=${g.game}&domain=${g.domain}&limit=5`);
  check(`Browsing ${g.game} works`, found.pagination.total === g.products && found.data.every(i => i.game === g.game), found.pagination.total);
}

const seen = new Set<string>();
let misstated = 0, staleRanked = 0, undated = 0, photos = items.filter(i => i.imageUrl).length, unsafe = 0;
for (const item of items.slice(0, 15)) {
  const { data } = await read<{ groups: { offers: Offer[]; excludedOffers: Offer[] }[] }>(`/items/${item.id}`);
  // The list must not promise more than the offers behind it.
  const p = item.price;
  const same = data.groups.flatMap(g => [...g.offers, ...g.excludedOffers]).filter(o => o.itemPriceCents === p?.cents);
  const out = (o: Offer) => o.inStock === false || o.availableQuantity === 0;
  if (p?.isCurrent ? !same.some(o => o.freshness.isFresh && o.inStock && !out(o)) : p && (!p.stock || (p.stock === "IN" && same.every(o => out(o) || !o.inStock)) || (p.stock === "OUT" && !same.some(out)))) misstated++;
  for (const g of data.groups) for (const o of [...g.offers, ...g.excludedOffers]) {
    seen.add(o.retailer.slug);
    if (o.imageUrl) photos++;
    if (!o.productUrl.startsWith("https://")) unsafe++;
    if (!(Date.parse(o.freshness.lastCheckedAt ?? "") <= Date.now())) undated++;
    if (g.offers.includes(o) && !o.freshness.isFresh) staleRanked++;
  }
}
check("Only cleared stores appear", seen.size > 0 && [...seen].every(s => publicRetailers.includes(s)), [...seen].join(", "));
check("No store photos are published", photos === 0);
check("Every store link is HTTPS", unsafe === 0);
check("Lists never present a past or sold-out price as available", misstated === 0, misstated);
check("No stale price is ranked", staleRanked === 0);
check("Every offer has the time its price was recorded", undated === 0);
const word = items[0]!.name.split(/[^\p{L}\p{N}]+/u).find(w => w.length >= 4) ?? "box";
const hints = await get(`${api}/api/catalog/suggestions?q=${encodeURIComponent(word)}`);
check("Autocomplete answers", hints.status === 200 && (await hints.text()).toLowerCase().includes(word.toLowerCase()));
const typo = (await (await get(`${api}/api/catalog/search?q=charzard`)).json()) as { corrected?: string | null; pagination: { total: number } };
check("A typing mistake still finds the card", typo.corrected === "charizard" && typo.pagination.total > 0, typo.pagination.total);
check("Bad input is refused", (await get(`${api}/api/catalog/search?limit=1000`)).status === 400);
const fresh = await read<Item[]>("/search?inStock=true&limit=1");
console.log(`INFO comparable across stores: ${summary.comparableCards}; in stock and checked within 24 hours: ${fresh.pagination.total}${fresh.pagination.total ? "" : " (publish again after the daily store check)"}`);

const home = await get(web);
const html = await home.text();
check("Website is up", home.status === 200 && html.includes('id="root"'));
const csp = home.headers.get("content-security-policy") ?? "";
check("Website policy names the API", csp.includes(api) && csp.includes("frame-ancestors 'none'"));
check("Website asks not to be indexed", (home.headers.get("x-robots-tag") ?? "").includes("noindex"));
const copy = await get(`${web}/saved/home.json`);
check("Website carries its saved copy", (copy.headers.get("content-type") ?? "").includes("json"));
check("Deep links load the app", (await get(`${web}/search?q=box`)).status === 200);
const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
check("Website build uses this API", script !== undefined && (await (await get(web + script)).text()).includes(api));

console.log(failures ? `${failures} check(s) failed` : "All checks passed");
process.exitCode = failures ? 1 : 0;
