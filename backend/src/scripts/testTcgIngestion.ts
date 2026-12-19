import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JsonLdSitemapAdapter } from "../ingestion/jsonLdSitemapAdapter.js";
import { verifyStorePlatform } from "../ingestion/platformDetector.js";
import {
  discoverRetailerBatchFiles,
  loadRetailerDirectory,
} from "../ingestion/retailerDirectory.js";
import { discoverShopifyCollectionFeeds, ShopifyAdapter } from "../ingestion/shopifyAdapter.js";
import { PassThrough } from "node:stream";
import { PoliteHttpClient, TcgHttpError, incomingMessageToResponse, isUnsafeIpAddress, runWithBoundedConcurrency } from "../ingestion/tcgHttpClient.js";
import { WooCommerceAdapter } from "../ingestion/woocommerceAdapter.js";
import {
  normalizeGenericCatalogProduct,
  normalizeShopifyProduct,
  recoverPendingListingAttributes,
  type ShopifyProductInput,
} from "../normalizers/tcgNormalizer.js";
import { compareTcgOffers } from "../services/tcgComparison.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(__dirname, "../../docs");
const batch1Path = path.join(docsDir, "retailer_source.md");

// 1. Directory parsing, dynamic unique store count, deduplication, and batch extensibility.
const batchFiles = discoverRetailerBatchFiles(docsDir);
assert.ok(batchFiles.includes(batch1Path));
const parsed = loadRetailerDirectory(batchFiles);
assert.ok(parsed.rawRowCount >= 25);
assert.equal(parsed.deduplicatedCount, parsed.rawRowCount - parsed.duplicateCount);
assert.equal(parsed.entries[0]?.name, "Zulu's Board Games");
assert.equal(
  parsed.entries[0]?.feedUrl,
  "https://zulusgames.com/collections/lorcana-singles/products.json",
);
assert.equal(parsed.entries[2]?.catalogUrl, "https://on-boardgaming.com/collections/disney-lorcana-singles");
assert.equal(parsed.entries[2]?.exactProductUrl, null);
assert.equal(parsed.entries[2]?.feedUrl, null);

// Preserve original 25-store fixture behavior + future batch merge without code changes.
const tempDir = mkdtempSync(path.join(tmpdir(), "pricelens-batch-"));
try {
  const original25Path = path.join(tempDir, "retailer_25.md");
  const first25Lines = readFileSync(batch1Path, "utf8").split(/\r?\n/).slice(0, 33).join("\n");
  writeFileSync(original25Path, first25Lines + "\n");
  const parsed25 = loadRetailerDirectory([original25Path]);
  assert.equal(parsed25.rawRowCount, 25);
  assert.equal(parsed25.deduplicatedCount, 25);
  assert.equal(parsed25.unknownCounts.feedUrl, 21);
  assert.equal(parsed25.unknownCounts.exactProductUrl, 12);

  const batch2Path = path.join(tempDir, "retailer_batch_2.md");
  writeFileSync(
    batch2Path,
    `| # | Store Name | Homepage URL | Catalog URL | Exact Product-Page URL | Feed / API URL |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 26 | **On-Board Gaming Duplicate** | https://www.on-boardgaming.com/ | UNKNOWN | https://on-boardgaming.com/products/sample | Shopify JSON Feed (\`/products.json\`) |
| 27 | **New Horizon Cards** | https://newhorizoncards.example/ | https://newhorizoncards.example/collections/pokemon | UNKNOWN | UNKNOWN |
`,
  );
  const combined = loadRetailerDirectory([original25Path, batch2Path]);
  assert.equal(combined.rawRowCount, 27);
  assert.equal(combined.deduplicatedCount, 26);
  assert.equal(combined.duplicateCount, 1);
  const onboard = combined.entries.find(e => e.normalizedDomain === "on-boardgaming.com");
  assert.equal(onboard?.catalogUrl, "https://on-boardgaming.com/collections/disney-lorcana-singles");
  assert.equal(onboard?.exactProductUrl, "https://on-boardgaming.com/products/sample");
  assert.equal(onboard?.feedUrl, "https://www.on-boardgaming.com/products.json");
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
console.log("PASS directory import, dynamic count, original 25-store check, and zero-code batch merge");

// 2. Multi-variant Shopify single normalization (Charizard ex 223/197 style fixture).
const charizardProduct: ShopifyProductInput = {
  id: 8609161216199,
  title: "Charizard ex (223/197) (OBF)",
  handle: "charizard-ex-223-197-obf",
  vendor: "Pokemon",
  product_type: "Pokemon Single",
  tags: "223197, OBF, Pokemon Single, Special Illustration Rare, SV03 Obsidian Flames",
  variants: [
    { id: 46150616023239, title: "Near Mint - Holofoil", option1: "Near Mint - Holofoil", price: "91.40", sku: "7337363-EN", available: true },
    { id: 46150616056007, title: "Lightly Played - Holofoil", option1: "Lightly Played - Holofoil", price: "73.10", sku: "7337364-EN", available: true },
    { id: 46150616088775, title: "Moderately Played - Holofoil", option1: "Moderately Played - Holofoil", price: "64.00", sku: "7337365-EN", available: true },
    { id: 46150616121543, title: "Heavily Played - Holofoil", option1: "Heavily Played - Holofoil", price: "59.40", sku: "7337366-EN", available: true },
    { id: 46150616154311, title: "Damaged - Holofoil", option1: "Damaged - Holofoil", price: "45.70", sku: "7337367-EN", available: false },
  ],
  body_html: `<table class="singles-description-table"><tbody>
    <tr><td>Set:</td><td>SV03: Obsidian Flames</td></tr>
    <tr><td>Number:</td><td>223/197</td></tr>
    <tr><td>Rarity:</td><td>Special Illustration Rare</td></tr>
  </tbody></table><div class="catalogMetaData" data-cardtype="pokemon" data-tcgid="509980"></div>`,
};

const extractedAt = "2026-12-16T11:30:00Z";
const charizardOffers = normalizeShopifyProduct(charizardProduct, {
  retailerSlug: "smoke-and-mirrors-hobby",
  retailerName: "Smoke and Mirrors Hobby",
  baseUrl: "https://www.smokeandmirrorshobby.com/",
  currency: "USD",
  extractedAt,
});
assert.equal(charizardOffers.length, 5);
assert.equal(new Set(charizardOffers.map(o => o.offerKey)).size, 5);
assert.equal(charizardOffers[0]?.category, "SINGLE");
assert.equal(charizardOffers[0]?.isGraded, false);
assert.equal(charizardOffers[0]?.game, "POKEMON");
assert.equal(charizardOffers[0]?.setCode, "SV03");
assert.equal(charizardOffers[0]?.setName, "Obsidian Flames");
assert.equal(charizardOffers[0]?.collectorNumber, "223/197");
assert.equal(charizardOffers[0]?.finish, "Holofoil");
assert.equal(charizardOffers[0]?.language, "English");
assert.equal(charizardOffers[0]?.condition, "NM");
assert.equal(charizardOffers[1]?.condition, "LP");
assert.equal(charizardOffers[2]?.condition, "MP");
assert.equal(charizardOffers[3]?.condition, "HP");
assert.equal(charizardOffers[4]?.condition, "DMG");
assert.equal(charizardOffers[4]?.inStock, false);

// Structured BinderPOS SKU normalizes Normal / Non-Foil / Collector Number without guessing.
const mtgBinderPos: ShopifyProductInput = {
  id: 9009,
  title: "Gitaxian Probe [New Phyrexia]",
  handle: "gitaxian-probe-new-phyrexia",
  vendor: "Magic: The Gathering",
  product_type: "MTG Single",
  variants: [
    { id: 90091, title: "Near Mint", option1: "Near Mint", price: "3.00", sku: "NPH-35-EN-NF-1", available: true },
  ],
  body_html: `<table class="singles-description-table"><tbody><tr><td>Set:</td><td>New Phyrexia</td></tr></tbody></table><div class="catalogMetaData" data-cardtype="mtg"></div>`,
};
const [mtgOffer] = normalizeShopifyProduct(mtgBinderPos, {
  retailerSlug: "baxters-realm",
  retailerName: "Baxter's Realm",
  baseUrl: "https://baxtersrealm.com/",
  currency: "USD",
  extractedAt,
});
assert.equal(mtgOffer?.game, "MTG");
assert.equal(mtgOffer?.setCode, "NPH");
assert.equal(mtgOffer?.setName, "New Phyrexia");
assert.equal(mtgOffer?.collectorNumber, "35");
assert.equal(mtgOffer?.language, "English");
assert.equal(mtgOffer?.finish, "Non-Foil");
assert.equal(mtgOffer?.condition, "NM");

// One Piece character tag CP9 must NOT become setCode when OP18-113 is present.
const [onePieceOffer] = normalizeShopifyProduct(
  {
    id: 9010,
    title: "Rob Lucci [The Dominance of God]",
    handle: "rob-lucci",
    product_type: "One Piece Single",
    tags: ["CP9", "The Dominance of God"],
    variants: [{ id: 90101, title: "Near Mint Foil", price: "1.65", sku: "OP18-113-EN-FO-1", available: true }],
    body_html: `<table class="singles-description-table"><tbody><tr><td>Set Name:</td><td>The Dominance of God</td></tr><tr><td>Card Number:</td><td>OP18-113</td></tr></tbody></table>`,
  },
  {
    retailerSlug: "forgotten-path-games",
    retailerName: "Forgotten Path Games",
    baseUrl: "https://forgottenpathgames.com/",
    currency: "USD",
    extractedAt,
  },
);
assert.equal(onePieceOffer?.setCode, "OP18");
assert.equal(onePieceOffer?.collectorNumber, "OP18-113");
console.log("PASS multi-variant normalization keeps distinct offerKeys and variant URLs");

// 3. Missing data preservation + category classification (grading kept as copy state on SINGLE).
const missingFieldsCard: ShopifyProductInput = {
  id: 9001,
  title: "Pikachu Promo",
  handle: "pikachu-promo",
  vendor: "Pokemon",
  product_type: "Single",
  variants: [{ id: 90011, title: "Default Title", price: "12.50" }],
};
const [sparseOffer] = normalizeShopifyProduct(missingFieldsCard, {
  retailerSlug: "store-a",
  retailerName: "Store A",
  baseUrl: "https://store-a.example/",
  currency: null,
  extractedAt,
});
assert.ok(sparseOffer);
assert.equal(sparseOffer.currency, "UNKNOWN");
assert.equal(sparseOffer.inStock, null);
assert.equal(sparseOffer.shippingCents, null);
assert.equal(sparseOffer.language, null);
assert.equal(sparseOffer.finish, null);
assert.equal(sparseOffer.condition, "UNKNOWN");

const gradedOffer = normalizeShopifyProduct(
  {
    id: 9002,
    title: "Charizard ex 223/197 Obsidian Flames PSA 10 Holofoil Japanese",
    handle: "charizard-ex-psa-10",
    variants: [{ id: 90021, title: "Default Title", price: "450.00", available: true }],
  },
  {
    retailerSlug: "store-a",
    retailerName: "Store A",
    baseUrl: "https://store-a.example/",
    currency: "USD",
    extractedAt,
  },
)[0];
assert.equal(gradedOffer?.category, "SINGLE");
assert.equal(gradedOffer?.isGraded, true);
assert.equal(gradedOffer?.gradingCompany, "PSA");
assert.equal(gradedOffer?.grade, "10");
assert.equal(gradedOffer?.condition, null);
assert.equal(gradedOffer?.language, "Japanese");

const sealedOffer = normalizeShopifyProduct(
  {
    id: 9003,
    title: "One Piece TCG: OP-05 Awakening of the New Era Booster Box",
    handle: "op05-box",
    variants: [{ id: 90031, title: "Default Title", price: "139.99", available: true }],
  },
  {
    retailerSlug: "common-lands",
    retailerName: "Common Lands",
    baseUrl: "https://common-lands.com/",
    currency: "USD",
    extractedAt,
  },
)[0];
assert.equal(sealedOffer?.category, "SEALED");
assert.equal(sealedOffer?.game, "ONE_PIECE");
assert.equal(sealedOffer?.condition, "SEALED");

const accessoryOffer = normalizeShopifyProduct(
  {
    id: 9004,
    title: "Ultimate Guard Katana Sleeves 100ct Standard",
    handle: "katana-sleeves",
    variants: [{ id: 90041, title: "Black", price: "11.99", available: true }],
  },
  {
    retailerSlug: "peach-state-games",
    retailerName: "Peach State Games",
    baseUrl: "https://peachstategames.com/",
    currency: "USD",
    extractedAt,
  },
)[0];
assert.equal(accessoryOffer?.category, "ACCESSORY");
console.log("PASS missing-data preservation and grading kept as copy state on SINGLE");

// 4. Strict comparison: excludes accessories, unresolved identity, and UNKNOWN currency.
const reference = { ...charizardOffers[0]!, shippingCents: 0 };
const cheaperMatching = {
  ...reference,
  retailerSlug: "competitor",
  retailerName: "Competitor Shop",
  offerKey: "shopify:1:2",
  priceCents: 8500,
  shippingCents: 499,
};
const unknownCurrency = { ...cheaperMatching, retailerSlug: "unknown-curr", currency: "UNKNOWN" };
const wrongFinish = { ...cheaperMatching, finish: "Reverse Holofoil" };
const wrongLanguage = { ...cheaperMatching, language: "Japanese" };
const missingLanguage = { ...cheaperMatching, language: null };
const wrongCondition = charizardOffers[1]!; // LP
const gradedDifferent = gradedOffer!;

const incompatible = compareTcgOffers(reference, [
  { ...cheaperMatching, parallelName: "Gold Refractor" },
  { ...cheaperMatching, isAutograph: !reference.isAutograph },
]);
assert.equal(incompatible.rejectedOffers.length, 2);
assert.equal(incompatible.rankedOffers.length, 0);

const cmp = compareTcgOffers(reference, [
  reference,
  cheaperMatching,
  unknownCurrency,
  wrongFinish,
  wrongLanguage,
  missingLanguage,
  wrongCondition,
  gradedDifferent,
  accessoryOffer!,
]);
assert.equal(cmp.matchedOffers.length, 3);
assert.equal(cmp.cheapestOffers[0]?.retailerSlug, "competitor");
assert.equal(cmp.lowestTotalCents, 8999);
assert.equal(cmp.excludedOffers.length, 1);
assert.deepEqual(cmp.excludedOffers[0]?.reasons, ["UNKNOWN_CURRENCY"]);
assert.equal(cmp.rejectedOffers.length, 5);
assert.ok(cmp.rejectedOffers.some(r => r.reasons.includes("ACCESSORY_EXCLUDED")));
assert.equal(cmp.uncertainOffers.length, 1);
assert.deepEqual(cmp.uncertainOffers[0]?.reasons, ["MISSING_LANGUAGE"]);
const setCodeCmp = compareTcgOffers(reference, [
  { ...cheaperMatching, setName: "SV03: Obsidian Flames" },
  { ...cheaperMatching, setCode: "PAL", setName: reference.setName },
  { ...cheaperMatching, setName: "Scarlet & Violet: Base Set" },
]);
assert.equal(setCodeCmp.matchedOffers.length, 1);
assert.equal(setCodeCmp.rejectedOffers.length, 2);
assert.deepEqual(setCodeCmp.rejectedOffers[0]?.reasons, ["SET_MISMATCH"]);
assert.deepEqual(setCodeCmp.rejectedOffers[1]?.reasons, ["SET_MISMATCH"]);
console.log("PASS strict comparison excludes accessories, unresolved identity, and UNKNOWN currency");

// 5. Mocked HTTP client, platform detector, and Shopify pagination + anti-bot block detection.
const mockedFetch: typeof fetch = async input => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url === "https://blocked.example/robots.txt") {
    return new Response("User-agent: *\nAllow: /", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  if (url.startsWith("https://blocked.example/")) {
    return new Response("<html><title>Just a moment...</title></html>", {
      status: 403,
      headers: { "Content-Type": "text/html", server: "cloudflare", "cf-mitigated": "challenge" },
    });
  }
  if (url === "https://shop.example/robots.txt") {
    return new Response("User-agent: *\nDisallow: /cart", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  if (url === "https://shop.example/meta.json") {
    return Response.json({ currency: "USD" });
  }
  if (url.startsWith("https://shop.example/products.json")) {
    const u = new URL(url);
    const page = u.searchParams.get("page");
    if (page === "2") return Response.json({ products: [] });
    return Response.json({ products: [charizardProduct] });
  }
  return new Response("Not found", { status: 404 });
};

const http = new PoliteHttpClient({ minHostDelayMs: 0, fetcher: mockedFetch });
const blockedStore = await verifyStorePlatform(
  {
    sourceRowNumber: 1,
    sourceFile: "mock.md",
    name: "Blocked Store",
    slug: "blocked-store",
    normalizedDomain: "blocked.example",
    homepageUrl: "https://blocked.example/",
    catalogUrl: null,
    exactProductUrl: null,
    feedUrl: null,
    feedNote: null,
  },
  http,
);
assert.equal(blockedStore.status, "BLOCKED");

const shopEntry = {
  sourceRowNumber: 2,
  sourceFile: "mock.md",
  name: "Good Shopify Store",
  slug: "good-shopify-store",
  normalizedDomain: "shop.example",
  homepageUrl: "https://shop.example/",
  catalogUrl: null,
  exactProductUrl: null,
  feedUrl: null,
  feedNote: null,
};
const verified = await verifyStorePlatform(shopEntry, http);
assert.equal(verified.status, "SHOPIFY_INDEXABLE");
assert.equal(verified.currency, "USD");
const adapter = new ShopifyAdapter(http);
const paged = await adapter.ingestFeed(shopEntry, {
  endpointUrl: verified.discoveryEndpoint!,
  currency: verified.currency,
  maxPages: 3,
  pageSize: 1,
  extractedAt,
});
assert.equal(paged.pagesFetched, 2);
assert.equal(paged.rawProductsCount, 1);
assert.equal(paged.paginationStatus, "EXHAUSTED");
assert.equal(paged.offers.length, 5);

const capped = await adapter.ingestFeed(shopEntry, {
  endpointUrl: verified.discoveryEndpoint!,
  currency: verified.currency,
  maxPages: 1,
  pageSize: 1,
  extractedAt,
});
assert.equal(capped.paginationStatus, "CAPPED");

const interruptedHttp = new PoliteHttpClient({
  minHostDelayMs: 0,
  fetcher: async input => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u.includes("robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
    if (u.includes("page=2")) return new Response("Error", { status: 503 });
    return Response.json({ products: [charizardProduct] });
  },
});
const interrupted = await new ShopifyAdapter(interruptedHttp).ingestFeed(shopEntry, {
  endpointUrl: "https://shop.example/products.json",
  currency: "USD",
  maxPages: 2,
  pageSize: 1,
  extractedAt,
});
assert.equal(interrupted.paginationStatus, "INTERRUPTED");
assert.equal(interrupted.offers.length, 5);

const concurrencyOut = await runWithBoundedConcurrency([1, 2, 3, 4], 2, async n => n * 2);
assert.deepEqual(concurrencyOut, [2, 4, 6, 8]);
console.log("PASS mocked Shopify pagination (EXHAUSTED/CAPPED/INTERRUPTED), anti-bot blocking, and bounded concurrency");

// 6. Normalizer edge cases: event exclusion, sealed decks, BinderPOS SKU precedence, and slab titles.
const [eventTicket] = normalizeShopifyProduct(
  {
    id: 9101,
    title: "Gundam: GD-07 Release Event - Tuesday 2/2/2027 @ 6:30PM",
    handle: "gundam-event",
    tags: ["event:gundam-gd-07-release-event"],
    variants: [{ id: 91011, title: "Entry", price: "25.00", available: true }],
  },
  { retailerSlug: "on-board", retailerName: "On-Board", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(eventTicket?.category, "UNKNOWN");

const [battleDeck] = normalizeShopifyProduct(
  {
    id: 9102,
    title: "Pokémon TCG: League Battle Deck (Mega Greninja ex)",
    handle: "league-battle-deck",
    variants: [{ id: 91021, title: "New", price: "29.99", available: true }],
  },
  { retailerSlug: "smoke", retailerName: "Smoke", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(battleDeck?.category, "SEALED");
assert.equal(battleDeck?.condition, "SEALED");

const [binderPosNf] = normalizeShopifyProduct(
  {
    id: 9103,
    title: "Day of Black Sun [Spotlight Series]",
    handle: "day-of-black-sun",
    product_type: "MTG Single",
    tags: ["Black", "Foil"],
    variants: [{ id: 91031, title: "Near Mint", price: "4.00", sku: "PSPL-2-DBS-EN-NF-1", available: true }],
    body_html: `<table class="singles-description-table"><tbody><tr><td>Set Name:</td><td>Spotlight Series</td></tr></tbody></table>`,
  },
  { retailerSlug: "tabletop", retailerName: "Tabletop", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(binderPosNf?.finish, "Non-Foil");
assert.equal(binderPosNf?.collectorNumber, "2");
assert.equal(binderPosNf?.language, "English");

const [listCard] = normalizeShopifyProduct(
  {
    id: 9104,
    title: "Sythis, Harvest's Hand [The List]",
    handle: "sythis",
    product_type: "MTG Single",
    variants: [{ id: 91041, title: "Near Mint", price: "3.50", sku: "LIST-MH2-214/303-EN-NF-1", available: true }],
  },
  { retailerSlug: "tabletop", retailerName: "Tabletop", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(listCard?.setCode, "PLST");
assert.equal(listCard?.collectorNumber, "214/303");

const [psaSlab] = normalizeShopifyProduct(
  {
    id: 9105,
    title: "2025 POKEMON WHT EN-WHITE FLARE #111 VANILLITE PSA 9",
    handle: "vanillite-psa-9",
    variants: [{ id: 91051, title: "Default Title", price: "45.00", available: true }],
  },
  { retailerSlug: "flipside", retailerName: "Flipside", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(psaSlab?.game, "POKEMON");
assert.equal(psaSlab?.setCode, "WHT");
assert.equal(psaSlab?.setName, "WHITE FLARE");
assert.equal(psaSlab?.collectorNumber, "111");
assert.equal(psaSlab?.language, "English");
assert.equal(psaSlab?.isGraded, true);
assert.equal(psaSlab?.gradingCompany, "PSA");
assert.equal(psaSlab?.grade, "9");

const [gradedEventPromo] = normalizeShopifyProduct(
  {
    id: 9106,
    title: "2026 ONE PIECE PROMOS #135 MONKEY D. LUFFY PSA 10",
    handle: "luffy-psa-10",
    tags: ["Release Event", "Promos"],
    variants: [{ id: 91061, title: "Default Title", price: "250.00", available: true }],
  },
  { retailerSlug: "flipside", retailerName: "Flipside", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(gradedEventPromo?.category, "SINGLE");
assert.equal(gradedEventPromo?.isGraded, true);
assert.equal(gradedEventPromo?.gradingCompany, "PSA");

// Phase 4 regressions: set-code guard for The List, One Piece (SP), single vs sealed false-positives, non-TCG exclusion.
const mh2Original = {
  ...listCard!,
  setName: "Modern Horizons 2",
  setCode: "MH2",
};
assert.equal(compareTcgOffers(mh2Original, [listCard!]).rejectedOffers[0]?.reasons.includes("SET_MISMATCH"), true);

const [opBase] = normalizeShopifyProduct(
  {
    id: 9107,
    title: "Edward.Newgate [OP02-004]",
    handle: "edward-base",
    product_type: "One Piece Singles",
    variants: [{ id: 91071, title: "Near Mint", price: "0.58", available: true }],
  },
  { retailerSlug: "iron", retailerName: "Iron", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [opSp] = normalizeShopifyProduct(
  {
    id: 9108,
    title: "Edward.Newgate (SP) [OP04 - OP02-004]",
    handle: "edward-sp",
    product_type: "One Piece Singles",
    variants: [{ id: 91081, title: "Near Mint", price: "109.00", available: true }],
  },
  { retailerSlug: "iron", retailerName: "Iron", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(opSp?.artworkVariant, "SP");
assert.notEqual(opBase?.artworkVariant, "SP");
assert.equal(compareTcgOffers(opBase!, [opSp!]).rejectedOffers.length, 1);

const [mkCaseSingle] = normalizeShopifyProduct(
  {
    id: 9109,
    title: "Case of the Trampled Garden [Murders at Karlov Manor]",
    handle: "case-of-the-trampled-garden",
    product_type: "MTG Single",
    variants: [{ id: 91091, title: "Near Mint", price: "0.35", available: true }],
  },
  { retailerSlug: "iron", retailerName: "Iron", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [ygoStarterSingle] = normalizeShopifyProduct(
  {
    id: 9110,
    title: "Blue-Eyes White Dragon [SDK-001]",
    handle: "sdk-001",
    product_type: "Yu-Gi-Oh! Singles",
    variants: [{ id: 91101, title: "Near Mint", price: "25.00", available: true }],
  },
  { retailerSlug: "iron", retailerName: "Iron", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [funkoNonTcg] = normalizeShopifyProduct(
  {
    id: 9111,
    title: "Funko Pop! Games: Pokemon - Pikachu #353",
    handle: "funko-pikachu",
    product_type: "Collectibles",
    variants: [{ id: 91111, title: "Default Title", price: "14.99", available: true }],
  },
  { retailerSlug: "iron", retailerName: "Iron", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(mkCaseSingle?.category, "SINGLE");
assert.equal(ygoStarterSingle?.category, "SINGLE");
assert.equal(funkoNonTcg?.category, "UNKNOWN");

// Audit §3 regressions: Yu-Gi-Oh! starter code, bracketed deck/box tags, split card //, prerelease paren, XY kits.
const [heavyStorm] = normalizeShopifyProduct(
  {
    id: 9112,
    title: "Heavy Storm [YSD-EN027] Common",
    handle: "heavy-storm-ysd-en027",
    variants: [{ id: 91121, title: "Near Mint", price: "0.75", available: true }],
  },
  { retailerSlug: "eclipse", retailerName: "Eclipse", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [chakaDeckSingle] = normalizeShopifyProduct(
  {
    id: 9113,
    title: "Chaka & Pell [Starter Deck: The Desert Princess and the Pirates]",
    handle: "chaka-starter",
    variants: [{ id: 91131, title: "Near Mint", price: "0.25", available: true }],
  },
  { retailerSlug: "dapper", retailerName: "Dapper", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [giftBoxSingle] = normalizeShopifyProduct(
  {
    id: 9114,
    title: "General Veers - Prepared (2) (2) [2026 Gift Box]",
    handle: "general-veers-gift-box",
    variants: [{ id: 91141, title: "Near Mint", price: "0.50", available: true }],
  },
  { retailerSlug: "magic", retailerName: "Magic", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [splitCardSingle] = normalizeShopifyProduct(
  {
    id: 9115,
    title: "Preserve Tradition // Inner Chi [ZEN025] (Part the Mistveil Zen Blitz Deck)",
    handle: "preserve-tradition-zen025",
    variants: [{ id: 91151, title: "Near Mint", price: "0.50", available: true }],
  },
  { retailerSlug: "dapper", retailerName: "Dapper", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [mistyPrerelease] = normalizeShopifyProduct(
  {
    id: 9116,
    title: "Misty's Seadra (Prerelease) - WoTC Promo - 009/132",
    handle: "mistys-seadra",
    variants: [{ id: 91161, title: "Near Mint", price: "12.00", available: true }],
  },
  { retailerSlug: "iron", retailerName: "Iron", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [xyLatias] = normalizeShopifyProduct(
  {
    id: 9117,
    title: "Potion (17/30) [XY Trainer Kit: Latias]",
    handle: "potion-latias",
    variants: [{ id: 91171, title: "Near Mint", price: "0.25", available: true }],
  },
  { retailerSlug: "iron", retailerName: "Iron", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
const [xyLatios] = normalizeShopifyProduct(
  {
    id: 9118,
    title: "Potion (17/30) [XY Trainer Kit: Latios]",
    handle: "potion-latios",
    variants: [{ id: 91181, title: "Near Mint", price: "0.25", available: true }],
  },
  { retailerSlug: "iron", retailerName: "Iron", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(heavyStorm?.category, "SINGLE");
assert.equal(chakaDeckSingle?.category, "SINGLE");
assert.equal(giftBoxSingle?.category, "SINGLE");
assert.equal(splitCardSingle?.category, "SINGLE");
assert.equal(mistyPrerelease?.category, "SINGLE");
assert.equal(mistyPrerelease?.setName, "WoTC Promo");
assert.notEqual(xyLatias?.setCode, xyLatios?.setCode);
console.log("PASS normalizer precision: events, sealed decks, BinderPOS SKU priority, and PSA slabs");

// 7. Link: rel=\"next\" continuation tokens, repeated-page detection, conditional 304, 429 Retry-After, and shared selective enrichment.
let rate429Attempts = 0;
let productJsonFetches = 0;
const optHttp = new PoliteHttpClient({
  minHostDelayMs: 0,
  retryBaseDelayMs: 5,
  maxRetryWaitMs: 50,
  maxRetries: 2,
  fetcher: async (input, init) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const reqHeaders = new Headers(init?.headers);
    if (u.includes("robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });

    // Continuation Link header test
    if (u.startsWith("https://cursor.example/products.json")) {
      const parsed = new URL(u);
      const cursor = parsed.searchParams.get("page_info");
      const page = parsed.searchParams.get("page") ?? "1";
      if (!cursor && page !== "1") {
        return Response.json({ products: [] }, { headers: { ETag: '"etag-c3"' } });
      }
      if (!cursor) {
        return Response.json(
          { products: [charizardProduct] },
          {
            headers: {
              Link: '<https://cursor.example/products.json?limit=1&page_info=cursor2>; rel="next"',
              ETag: '"etag-c1"',
            },
          },
        );
      }
      return Response.json(
        {
          products: [
            {
              id: 8609169999,
              title: "Pikachu [Base Set]",
              handle: "pikachu-base",
              product_type: "Pokemon Single",
              variants: [{ id: 86091699991, title: "Near Mint", price: "2.00", sku: "BS-58/102-EN-N-1", available: true }],
              body_html: `<div class="catalogMetaData" data-cardtype="pokemon"></div>`,
            },
          ],
        },
        { headers: { ETag: '"etag-c2"' } },
      );
    }

    // Repeated-page detection + 304 + Retry-After + shared selective enrichment
    if (u === "https://repeat.example/products.json?limit=1&page=1") {
      if (reqHeaders.get("if-none-match") === '"etag-r1"') {
        return new Response(null, { status: 304, headers: { ETag: '"etag-r1"' } });
      }
      return Response.json({ products: [charizardProduct] }, { headers: { ETag: '"etag-r1"' } });
    }
    if (u === "https://repeat.example/products.json?limit=1&page=2") {
      return Response.json({ products: [charizardProduct] }, { headers: { ETag: '"etag-r2"' } });
    }

    if (u.startsWith("https://ratelimit.example/products.json")) {
      rate429Attempts++;
      if (rate429Attempts === 1) {
        return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "0" } });
      }
      if (u.includes("page=2")) return Response.json({ products: [] });
      return Response.json({
        products: [
          {
            id: 777111,
            title: "Shared Multi-Variant Card",
            handle: "shared-multi-variant",
            product_type: "Pokemon Single",
            variants: [
              { id: 7771111, title: "Near Mint", price: "5.00" }, // missing inStock in feed -> triggers 1 shared fetch
              { id: 7771112, title: "Lightly Played", price: "3.00" },
            ],
          },
        ],
      });
    }
    if (u === "https://ratelimit.example/products/shared-multi-variant.json") {
      productJsonFetches++;
      return Response.json({
        product: {
          id: 777111,
          title: "Shared Multi-Variant Card (SV03)",
          handle: "shared-multi-variant",
          product_type: "Pokemon Single",
          variants: [
            { id: 7771111, title: "Near Mint Holofoil", price: "5.00", sku: "SV03-10-EN-HF-1", available: true },
            { id: 7771112, title: "Lightly Played Holofoil", price: "3.00", sku: "SV03-10-EN-HF-2", available: true },
          ],
          body_html: `<div class="catalogMetaData" data-cardtype="pokemon"></div>`,
        },
      });
    }
    return new Response("Not found", { status: 404 });
  },
});

const optAdapter = new ShopifyAdapter(optHttp);
const cursorEntry = { ...shopEntry, normalizedDomain: "cursor.example", homepageUrl: "https://cursor.example/" };
const cursorRes = await optAdapter.ingestFeed(cursorEntry, {
  endpointUrl: "https://cursor.example/products.json",
  currency: "USD",
  pageSize: 1,
  maxPages: 5,
  extractedAt,
});
assert.equal(cursorRes.usedContinuationToken, true);
assert.equal(cursorRes.paginationStatus, "EXHAUSTED");
assert.equal(cursorRes.offers.length, 6);

const repeatEntry = { ...shopEntry, normalizedDomain: "repeat.example", homepageUrl: "https://repeat.example/" };
const repeatRes = await optAdapter.ingestFeed(repeatEntry, {
  endpointUrl: "https://repeat.example/products.json",
  currency: "USD",
  pageSize: 1,
  maxPages: 5,
  extractedAt,
});
assert.equal(repeatRes.repeatedPagesDetected, 1);
assert.equal(repeatRes.paginationStatus, "INTERRUPTED");
assert.equal(repeatRes.offers.length, 5);

const conditional304 = await optAdapter.ingestFeed(repeatEntry, {
  endpointUrl: "https://repeat.example/products.json",
  currency: "USD",
  pageSize: 1,
  maxPages: 1,
  existingPageEtags: {
    "page:1": { etag: '"etag-r1"', lastModified: null, isLastPage: true, offerKeys: ["shopify:8609161216199:46150616023239"] },
  },
  extractedAt,
});
assert.equal(conditional304.notModifiedPages, 1);
assert.equal(conditional304.paginationStatus, "EXHAUSTED");
assert.equal(conditional304.offers.length, 0);

const unchangedFilteredPage = await optAdapter.ingestFeed(repeatEntry, {
  endpointUrl: "https://repeat.example/products.json", currency: "USD", maxPages: 1, pageSize: 1,
  existingPageEtags: { "page:1": { etag: '"etag-r1"', lastModified: null, isLastPage: false, offerKeys: [] } },
});
assert.equal(unchangedFilteredPage.paginationStatus, "CAPPED");
assert.equal(unchangedFilteredPage.nextPage, 2);

const rateEntry = { ...shopEntry, normalizedDomain: "ratelimit.example", homepageUrl: "https://ratelimit.example/" };
const rateRes = await optAdapter.ingestFeed(rateEntry, {
  endpointUrl: "https://ratelimit.example/products.json",
  currency: "USD",
  pageSize: 5,
  maxPages: 2,
  selectiveEnrichLimit: 2,
  extractedAt,
});
assert.equal(rate429Attempts, 2);
assert.equal(productJsonFetches, 1); // 1 product fetch shared across both variants!
assert.equal(rateRes.selectiveEnrichFetches, 1);
assert.equal(rateRes.offers.length, 2);
assert.equal(rateRes.offers[0]?.inStock, true);
assert.equal(rateRes.offers[0]?.collectorNumber, "10");
console.log("PASS continuation cursors, repeated-page stops, 304 conditional cache, 429 Retry-After, and shared enrichment");

// 8. Universal franchises (Extended TCGs, Sports, Non-Sports, SCG SKU) & multi-platform adapters.
const [digimonOffer] = normalizeGenericCatalogProduct({
  retailerSlug: "store-multi",
  retailerName: "Multi Store",
  offerKeyPrefix: "wc",
  externalProductId: "dig-1",
  title: "Omnimon (BT1-084) Alternate Art Foil [Release Special Booster]",
  productUrl: "https://universal.example/products/omnimon-bt1-084",
  productType: "Digimon Card Game Singles",
  fallbackCurrency: "USD",
  extractedAt,
  variants: [{ externalVariantId: "1", title: "Near Mint", sku: "BT01-BT1-084-EN-FO-1", priceCents: 4200, inStock: true }],
});
assert.equal(digimonOffer?.collectibleDomain, "TCG");
assert.equal(digimonOffer?.game, "DIGIMON");
assert.equal(digimonOffer?.collectorNumber, "BT1-084");

const [sportsOffer] = normalizeGenericCatalogProduct({
  retailerSlug: "store-multi",
  retailerName: "Multi Store",
  offerKeyPrefix: "jsonld",
  externalProductId: "spt-1",
  title: "2023-24 Panini Prizm Silver Prizm Victor Wembanyama #136 RC /99 NBA Basketball PSA 10",
  productUrl: "https://universal.example/products/wemby-136",
  productType: "NBA Basketball Singles",
  fallbackCurrency: "USD",
  extractedAt,
  variants: [{ externalVariantId: "1", title: "Default Title", priceCents: 85000, inStock: true }],
});
assert.equal(sportsOffer?.collectibleDomain, "SPORTS");
assert.equal(sportsOffer?.game, "BASKETBALL");
assert.equal(sportsOffer?.releaseYear, 2023);
assert.equal(sportsOffer?.parallelName, "Silver Prizm");
assert.equal(sportsOffer?.serialNumbered, "/99");
assert.equal(sportsOffer?.isRookie, true);
assert.equal(sportsOffer?.isGraded, true);
assert.equal(sportsOffer?.gradingCompany, "PSA");
assert.equal(sportsOffer?.grade, "10");

const [nonSportsOffer] = normalizeGenericCatalogProduct({
  retailerSlug: "store-multi",
  retailerName: "Multi Store",
  offerKeyPrefix: "jsonld",
  externalProductId: "ns-1",
  title: "Kayou Naruto Collectible Card #SP-012 PSA 10",
  productUrl: "https://universal.example/products/naruto-sp012",
  fallbackCurrency: "USD",
  extractedAt,
  variants: [{ externalVariantId: "1", priceCents: 2999, inStock: true }],
});
assert.equal(nonSportsOffer?.collectibleDomain, "NON_SPORTS");
assert.equal(nonSportsOffer?.game, "ANIME_CARDS");

const [scgOffer] = normalizeGenericCatalogProduct({
  retailerSlug: "scg",
  retailerName: "Star City Games",
  offerKeyPrefix: "jsonld",
  externalProductId: "mana-crypt",
  title: "Mana Crypt",
  productUrl: "https://starcitygames.com/mana-crypt-sgl-mtg-spg-017-enn/",
  fallbackCurrency: "USD",
  extractedAt,
  variants: [{ externalVariantId: "1", sku: "SGL-MTG-SPG-017-ENN1", priceCents: 18999, inStock: true }],
});
assert.equal(scgOffer?.game, "MTG");
assert.equal(scgOffer?.setCode, "SPG");
assert.equal(scgOffer?.collectorNumber, "017");
assert.equal(scgOffer?.language, "English");
assert.equal(scgOffer?.finish, "Normal");
assert.equal(scgOffer?.condition, "NM");

// Pending recovery check
const recovered = recoverPendingListingAttributes({
  title: "2025 POKEMON WHT EN-WHITE FLARE #111 VANILLITE PSA 9",
  url: "https://shop.example/products/vanillite",
  game: "UNKNOWN",
  productCategory: "UNKNOWN",
  setCode: null,
  setName: null,
  collectorNumber: null,
  language: null,
  finish: "Holofoil",
  isGraded: false,
  cardCondition: "UNKNOWN",
  gradingCompany: null,
  grade: null,
});
assert.equal(recovered.game, "POKEMON");
assert.equal(recovered.category, "SINGLE");
assert.equal(recovered.setCode, "WHT");
assert.equal(recovered.collectorNumber, "111");
assert.equal(recovered.language, "English");
assert.equal(recovered.isGraded, true);

// Subdomain redirect + WooCommerce Store API + JsonLdSitemapAdapter
const multiHttp = new PoliteHttpClient({
  minHostDelayMs: 0,
  fetcher: async input => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u.includes("robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
    if (u === "https://tcg.goodgames.com.au/") {
      return new Response(null, { status: 301, headers: { Location: "https://www.goodgames.com.au/" } });
    }
    if (u === "https://www.goodgames.com.au/") {
      return new Response("<html><script src='https://cdn.shopify.com/shop.js'></script></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }
    if (u.startsWith("https://www.goodgames.com.au/products.json")) {
      return Response.json({ products: [charizardProduct] });
    }
    if (u.startsWith("https://wc.example/wp-json/wc/store/v1/products")) {
      return Response.json([
        {
          id: 501,
          name: "Lightning Bolt (001/250) [Foundations] Foil",
          permalink: "https://wc.example/product/lightning-bolt",
          sku: "FDN-001-EN-FO-1",
          prices: { price: "450", currency_code: "PHP", currency_minor_unit: 2 },
          categories: [{ name: "Magic: The Gathering" }, { name: "Singles" }],
          is_in_stock: true,
        },
      ]);
    }
    if (u === "https://ld.example/sitemap.xml") {
      return new Response(
        `<urlset><url><loc>https://ld.example/products/mana-crypt-sgl-mtg-spg-017-enn/</loc></url></urlset>`,
        { status: 200, headers: { "Content-Type": "application/xml" } },
      );
    }
    if (u === "https://ld.example/products/mana-crypt-sgl-mtg-spg-017-enn/") {
      return new Response(
        `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Mana Crypt","sku":"SGL-MTG-SPG-017-ENN1","offers":{"@type":"Offer","price":"189.99","priceCurrency":"USD","availability":"https://schema.org/InStock"}}</script></head></html>`,
        { status: 200, headers: { "Content-Type": "text/html" } },
      );
    }
    return new Response("Not Found", { status: 404 });
  },
});

const ggEntry = {
  ...shopEntry,
  name: "Good Games",
  slug: "good-games",
  normalizedDomain: "tcg.goodgames.com.au",
  homepageUrl: "https://tcg.goodgames.com.au/",
};
const ggVerified = await verifyStorePlatform(ggEntry, multiHttp);
assert.equal(ggVerified.status, "SHOPIFY_INDEXABLE");
assert.equal(ggVerified.discoveryEndpoint, "https://www.goodgames.com.au/products.json");

const wcEntry = { ...shopEntry, normalizedDomain: "wc.example", homepageUrl: "https://wc.example/" };
const wcRes = await new WooCommerceAdapter(multiHttp).ingestFeed(wcEntry, {
  endpointUrl: "https://wc.example/wp-json/wc/store/v1/products",
  currency: "PHP",
  maxPages: 2,
  pageSize: 100,
  extractedAt,
});
assert.equal(wcRes.offers.length, 1);
assert.equal(wcRes.offers[0]?.currency, "PHP");
assert.equal(wcRes.offers[0]?.game, "MTG");

const ldEntry = { ...shopEntry, normalizedDomain: "ld.example", homepageUrl: "https://ld.example/" };
const ldRes = await new JsonLdSitemapAdapter(multiHttp).ingestFeed(ldEntry, {
  endpointUrl: "https://ld.example/sitemap.xml",
  currency: "USD",
  maxPages: 5,
  pageSize: 5,
  extractedAt,
});
assert.equal(ldRes.offers.length, 1);
assert.equal(ldRes.offers[0]?.setCode, "SPG");
assert.equal(ldRes.offers[0]?.priceCents, 18999);

const sitemapEndpoint = "https://ld.example/continuation.xml";
const sitemapPages = [
  "https://ld.example/products/dead-card",
  "https://ld.example/products/live-card",
  "https://ld.example/shop/a-live-card",
  "https://ld.example/shop/z-last-card",
];
const sitemapHttp = new PoliteHttpClient({
  minHostDelayMs: 0,
  maxRetries: 0,
  fetcher: async (input, init) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /");
    if (url === sitemapEndpoint) {
      return new Response(`<urlset>${sitemapPages.map(page => `<url><loc>${page}</loc></url>`).join("")}</urlset>`);
    }
    if (url.includes("/dead-card")) return new Response("Not Found", { status: 404 });
    if (url.endsWith("/products/live-card.json") || url.endsWith("/shop/a-live-card")) {
      assert.equal(new Headers(init?.headers).get("if-none-match"), '"existing"');
      return new Response(null, { status: 304 });
    }
    return new Response("<html></html>");
  },
});
const sitemap = new JsonLdSitemapAdapter(sitemapHttp);
const sitemapOptions = {
  endpointUrl: sitemapEndpoint,
  currency: "USD",
  pageSize: 5,
  extractedAt,
  existingPageEtags: Object.fromEntries(sitemapPages.map(page => [
    `sitemap:${page}`, { etag: '"existing"', lastModified: null },
  ])),
};
const unchangedSitemap = await sitemap.ingestFeed(ldEntry, { ...sitemapOptions, startPage: 2, maxPages: 2 });
assert.equal(unchangedSitemap.notModifiedPages, 2);
assert.equal(unchangedSitemap.paginationStatus, "CAPPED");
assert.equal(unchangedSitemap.nextPage, 4);

const staleSitemap = await sitemap.ingestFeed(ldEntry, { ...sitemapOptions, maxPages: 1 });
assert.equal(staleSitemap.paginationStatus, "CAPPED");
assert.equal(staleSitemap.nextPage, 2);
assert.equal(staleSitemap.pageEtags[`sitemap:${sitemapPages[0]}`], undefined);

const exhaustedSitemap = await sitemap.ingestFeed(ldEntry, { ...sitemapOptions, startPage: 4, maxPages: 1 });
assert.equal(exhaustedSitemap.paginationStatus, "EXHAUSTED");
assert.equal(exhaustedSitemap.nextPage, 5);
console.log("PASS sitemap continuation advances across missing products and unchanged pages");

const colHttp = new PoliteHttpClient({
  minHostDelayMs: 0,
  maxRetries: 0,
  fetcher: async input => {
    const u = String(input);
    if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /");
    if (u.includes("/collections.json")) {
      return Response.json({
        collections: [
          { handle: "all", title: "All", products_count: 60000 },
          { handle: "mtg-singles", title: "MTG Singles", products_count: 18000 },
          { handle: "mtg-singles", title: "Duplicate", products_count: 18000 },
          { handle: "empty-col", title: "Empty", products_count: 0 },
          { handle: "huge-col", title: "Huge", products_count: 32000 },
        ],
      });
    }
    return new Response("Not Found", { status: 404 });
  },
});
const subfeeds = await discoverShopifyCollectionFeeds(colHttp, "https://bigstore.example/products.json");
assert.equal(subfeeds.length, 2);
assert.equal(subfeeds[0]?.handle, "mtg-singles");
assert.equal(subfeeds[0]?.fitsUnder25kLimit, true);
assert.equal(subfeeds[1]?.handle, "huge-col");
assert.equal(subfeeds[1]?.fitsUnder25kLimit, false);
console.log("PASS Shopify collection sub-feed discovery deduplicates and flags 25k limit");

// 7. SSRF, DNS pinning, redirect hardening, normalizer collector/set fixes, and honest unknown shipping.
for (const unsafeIp of [
  "127.0.0.1", "10.0.0.1", "172.16.5.4", "192.168.1.1", "169.254.169.254",
  "100.64.0.1", "0.0.0.0", "224.0.0.1", "198.18.0.1", "::1", "::",
  "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254",
  "::ffff:7f00:1", "64:ff9b::10.0.0.1", "2001:db8::1",
]) {
  assert.equal(isUnsafeIpAddress(unsafeIp), true, `Expected unsafe IP: ${unsafeIp}`);
}
for (const publicIp of ["93.184.216.34", "1.1.1.1", "2606:4700:4700::1111"]) {
  assert.equal(isUnsafeIpAddress(publicIp), false, `Expected safe public IP: ${publicIp}`);
}

// Pinned-socket responses: malformed status lines become TcgHttpError instead of crashing the process.
function fakeIncoming(statusCode: number, statusMessage: string, body = "") {
  const stream = Object.assign(new PassThrough(), {
    statusCode, statusMessage, headers: { "content-type": "text/plain", "set-cookie": ["a=1", "b=2"] },
  });
  stream.end(body);
  return stream;
}
for (const [status, message] of [[999, "Weird"], [101, "Switching"], [200, "Bad\u0100Text"]] as const) {
  const res = fakeIncoming(status, message, "x");
  if (status === 200) {
    const ok = incomingMessageToResponse(res, "https://example.com/");
    assert.equal(ok.statusText, "");
    assert.equal(await ok.text(), "x");
  } else {
    assert.throws(() => incomingMessageToResponse(res, "https://example.com/"), (e: unknown) => e instanceof TcgHttpError && e.code === "NETWORK");
  }
}
const converted = incomingMessageToResponse(fakeIncoming(200, "OK", "body"), "https://example.com/");
assert.equal(converted.headers.get("content-type"), "text/plain");
assert.equal(await converted.text(), "body");
assert.equal(incomingMessageToResponse(fakeIncoming(301, "Moved"), "https://example.com/").body, null);

let ssrfFetchCalls = 0;
const ssrfHttp = new PoliteHttpClient({
  minHostDelayMs: 0,
  maxRetries: 0,
  respectRobots: false,
  dnsLookup: async host => {
    if (host === "rebind.example") return [{ address: "169.254.169.254", family: 4 }];
    if (host === "mixed.example") return [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.2", family: 4 }];
    if (host === "cdn.safe.example") return [{ address: "127.0.0.1", family: 4 }];
    return [{ address: "93.184.216.34", family: 4 }];
  },
  fetcher: async input => {
    ssrfFetchCalls++;
    const u = String(input);
    if (u === "https://safe.example/redirect-evil") {
      return new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } });
    }
    if (u === "https://safe.example/redirect-private-dns") {
      return new Response(null, { status: 302, headers: { Location: "https://cdn.safe.example/secret" } });
    }
    if (u === "https://safe.example/loop-a") {
      return new Response(null, { status: 302, headers: { Location: "https://safe.example/loop-b" } });
    }
    if (u === "https://safe.example/loop-b") {
      return new Response(null, { status: 302, headers: { Location: "https://safe.example/loop-a" } });
    }
    if (u === "https://safe.example/redirect-sub") {
      return new Response(null, { status: 302, headers: { Location: "https://sub.safe.example/ok" } });
    }
    if (u === "https://sub.safe.example/ok") {
      return Response.json({ ok: true });
    }
    return new Response("ok", { status: 200 });
  },
});

for (const badUrl of [
  "http://safe.example/products.json",
  "https://user:pass@safe.example/products.json",
  "https://safe.example:8443/products.json",
  "https://localhost/products.json",
  "https://metadata.google.internal/computeMetadata/v1/",
  "https://redis/info",
  "https://[::ffff:127.0.0.1]/admin",
  "https://rebind.example/products.json",
  "https://mixed.example/products.json",
]) {
  await assert.rejects(
    ssrfHttp.fetchText(badUrl),
    err => err instanceof TcgHttpError && (err.code === "INVALID_URL" || err.code === "DISALLOWED_HOST"),
    `Expected SSRF block for ${badUrl}`,
  );
}
assert.equal(ssrfFetchCalls, 0, "DNS/URL SSRF blocks must prevent fetcher invocation");

await assert.rejects(
  ssrfHttp.fetchText("https://safe.example/redirect-evil"),
  err => err instanceof TcgHttpError && err.code === "DISALLOWED_HOST",
);
await assert.rejects(
  ssrfHttp.fetchText("https://safe.example/redirect-private-dns"),
  err => err instanceof TcgHttpError && err.code === "DISALLOWED_HOST",
);
await assert.rejects(
  ssrfHttp.fetchText("https://safe.example/loop-a"),
  err => err instanceof TcgHttpError && err.code === "REDIRECT_LOOP",
);
const subRedirected = await ssrfHttp.fetchJson<{ ok: boolean }>("https://safe.example/redirect-sub");
assert.equal(subRedirected.data.ok, true);

// Normalizer regressions: numeric-prefix bracket codes, misprint/reprint parens, LIST/PLIST -> PLST
const [ygoNumericPrefix] = normalizeShopifyProduct(
  {
    id: 9201,
    title: "A Case for K9 (Secret Rare) [26LP-EN011] Secret Rare",
    handle: "a-case-for-k9",
    product_type: "Yu-Gi-Oh! Singles",
    variants: [{ id: 92011, title: "Near Mint", price: "2.00", available: true }],
  },
  { retailerSlug: "dapper", retailerName: "Dapper", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.equal(ygoNumericPrefix?.collectorNumber, "26LP-EN011");
assert.equal(ygoNumericPrefix?.setCode, "26LP");

const [misprintSingle] = normalizeShopifyProduct(
  {
    id: 9202,
    title: "Trade-In (Unlimited Misprint) [SDWD-EN025] Common",
    handle: "trade-in-sdwd",
    product_type: "Yu-Gi-Oh! Singles",
    variants: [{ id: 92021, title: "Near Mint", price: "1.00", available: true }],
  },
  { retailerSlug: "dapper", retailerName: "Dapper", baseUrl: "https://shop.example/", currency: "USD", extractedAt },
);
assert.notEqual(misprintSingle?.setName, "Unlimited Misprint");
assert.equal(misprintSingle?.collectorNumber, "SDWD-EN025");

const recoveredList = recoverPendingListingAttributes({
  title: "Arasta of the Endless Web [The List]",
  url: "https://shop.example/products/arasta-the-list",
  game: "MTG",
  productCategory: "SINGLE",
  setCode: "PLIST",
  setName: "The List",
  collectorNumber: "205",
  language: "English",
  finish: "Normal",
  isGraded: false,
  cardCondition: "NM",
  gradingCompany: null,
  grade: null,
});
assert.equal(recoveredList.setCode, "PLST");

// Honest shipping in compareTcgOffers: unknown shipping on an active competitor withholds cheapest delivered winner.
const partialShipCmp = compareTcgOffers(reference, [
  { ...reference, priceCents: 9000, shippingCents: 500 },
  { ...cheaperMatching, priceCents: 8000, shippingCents: null },
]);
assert.equal(partialShipCmp.lowestTotalCents, null);
assert.equal(partialShipCmp.cheapestOffers.length, 0);
console.log("PASS SSRF/DNS/redirect hardening, normalizer collector fixes, and honest unknown shipping");

console.log("PASS universal franchises (TCG/Sports/Non-Sports), subdomain redirects, WooCommerce, JSON-LD Sitemap, and pending recovery");
console.log("All offline TCG ingestion tests passed.");
