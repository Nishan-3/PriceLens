import { SUMMARY, makeDetail } from "../api/fixtures";
import { SavedCatalog, ageDetail } from "./savedCatalog";
import { describe, expect, it } from "vitest";
import {
  allStaleGroup,
  hpSingleRetailerGroup,
  japaneseGradedGroup,
  lpDeliveredGroup,
  makeOffer,
  nmItemGroup,
} from "../api/fixtures";
import { ApiError, parseRetryAfter } from "../api/client";
import { retryDelay, shouldRetry } from "../api/queries";
import {
  currentOffers,
  lowestListingIds,
  lowestRecommendation,
  recordedOffers,
  summarizeGroup,
  pickDefaultGroup,
  variantOptions,
} from "./comparison";
import { centsToDollarsInput, dollarsInputToCents, formatCents } from "./money";
import { activeNav, parseSearchParams, searchHref, toApiParams, toSearchParams, withChange } from "./searchState";
import { describeShipping } from "./shipping";
import { formatRecorded, safeHttpUrl } from "./format";
import { sizedImageUrl } from "./image";
import { cleanSetName, displayTitle } from "./title";
import { numberParts, sealedKind } from "../components/ProductArt";
import { ITEMS, makeItem } from "../api/fixtures";

describe("store titles", () => {
  const shop = (name: string, over = {}) => displayTitle(makeItem({ kind: "STORE_ITEM", name, setName: null, setCode: null, number: null, ...over }));
  it("splits what the store wrote, and invents nothing", () => {
    expect(shop("Rintaro Suna (UC) – HV-P02-028 – The Greatest Contender")).toEqual({ name: "Rintaro Suna", line: "The Greatest Contender · HV-P02-028", tags: ["UC"], number: "HV-P02-028", setCode: null });
    expect(shop("AZKi (OSR) – hBP07-006 – Diva Fever")).toMatchObject({ name: "AZKi", number: "hBP07-006" });
    expect(shop("PRE-ORDER 2026 Panini Prizm Football Hobby Box", { category: "SEALED", game: "FOOTBALL" })).toMatchObject({ name: "2026 Panini Prizm Football Hobby Box", line: "Football", tags: ["Pre-order"], number: null });
    expect(shop("Union Arena: Chainsaw Man [UE22BT] Booster Box", { category: "SEALED", game: "UNION_ARENA" })).toMatchObject({ name: "Chainsaw Man Booster Box", setCode: "UE22BT" });
    expect(shop("1980 Topps Larry Bird/ Magic Johnson RC PSA 7 NM", { game: "UNKNOWN" })).toEqual({ name: "1980 Topps Larry Bird/ Magic Johnson RC PSA 7 NM", line: "", tags: [], number: null, setCode: null });
    expect(shop("Magic Johnson 1980").name).toBe("Magic Johnson 1980");
  });
  it("draws the number and the kind of sealed product the title states", () => {
    expect(numberParts("HV-P02-028", null)).toEqual({ big: "028", small: "HV-P02" });
    expect(numberParts("4/102", "BS")).toEqual({ big: "4/102", small: "BS" });
    expect(numberParts(null, null)).toEqual({ big: "", small: "" });
    expect(["Elite Trainer Box", "Booster Pack", "Starter Deck", "Sleeved Booster", "Mystery"].map(sealedKind)).toEqual(["box", "pack", "deck", "pack", "box"]);
  });
});

describe("integer-cent money", () => {
  it("formats integer cents in the returned currency", () => {
    expect(formatCents(0, "USD")).toBe("$0.00");
    expect(formatCents(1, "USD")).toBe("$0.01");
    expect(formatCents(4800, "USD")).toBe("$48.00");
    expect(formatCents(123456789, "USD")).toBe("$1,234,567.89");
    expect(formatCents(2599, "CAD")).toBe("CA$25.99");
  });

  it("returns null (never $0.00) for null, fractional, negative or currency-less values", () => {
    expect(formatCents(null, "USD")).toBeNull();
    expect(formatCents(12.5, "USD")).toBeNull();
    expect(formatCents(-1, "USD")).toBeNull();
    expect(formatCents(100, null)).toBeNull();
    expect(formatCents(100, "usd")).toBeNull();
  });

  it("parses dollar input to integer cents without floating-point error", () => {
    expect(dollarsInputToCents("0.29")).toBe(29);
    expect(dollarsInputToCents("12")).toBe(1200);
    expect(dollarsInputToCents("12.5")).toBe(1250);
    expect(dollarsInputToCents("$1,234.56")).toBe(123456);
    expect(dollarsInputToCents("19.99")).toBe(1999); // 19.99 * 100 = 1998.9999… in floats
    expect(dollarsInputToCents("1.234")).toBeNull();
    expect(dollarsInputToCents("-5")).toBeNull();
    expect(dollarsInputToCents("abc")).toBeNull();
    expect(dollarsInputToCents("")).toBeNull();
    expect(centsToDollarsInput(1999)).toBe("19.99");
    expect(centsToDollarsInput(null)).toBe("");
  });
});

describe("URL ⇄ search state", () => {
  it("round-trips documented parameters with exact backend names", () => {
    const sp = new URLSearchParams(
      "q=charizard&domain=TCG&game=POKEMON&category=SEALED&set=fossil&condition=PSA&minStores=2&inStock=true&minPriceCents=500&maxPriceCents=2500&sort=price_asc&page=3",
    );
    const s = parseSearchParams(sp);
    expect(toSearchParams(s).toString()).toBe(sp.toString());
    expect(toApiParams(s)).toMatchObject({ domain: "TCG", category: "SEALED", minPriceCents: 500, page: 3, limit: 24 });
  });

  it("drops invalid or unsupported values instead of sending them to the API", () => {
    const s = parseSearchParams(new URLSearchParams("domain=CARS&condition=MINT&sort=random&page=-2&minPriceCents=1.5&bogus=1"));
    expect(s).toEqual({});
    const r = parseSearchParams(new URLSearchParams("sort=relevance"));
    expect(r.sort).toBeUndefined(); // relevance requires q
  });

  it("drops a maximum below the minimum and keeps deep pages reachable", () => {
    expect(parseSearchParams(new URLSearchParams("minPriceCents=900&maxPriceCents=100")).maxPriceCents).toBeUndefined();
    expect(parseSearchParams(new URLSearchParams("page=42986")).page).toBe(42986);
  });

  it("shows the whole catalog unless the user narrows it", () => {
    expect(toApiParams(parseSearchParams(new URLSearchParams("q=lapras")))).toEqual({ q: "lapras", page: 1, limit: 24 });
  });

  it("resets pagination when a filter changes", () => {
    const next = withChange({ domain: "TCG", page: 4 }, { inStock: true });
    expect(next.page).toBeUndefined();
    expect(withChange({ domain: "TCG" }, { page: 2 }).page).toBe(2);
  });

  it("treats domains and Sealed as independent navigation dimensions", () => {
    expect(searchHref({ domain: "SPORTS" })).toBe("/search?domain=SPORTS");
    expect(searchHref({ category: "SEALED" })).toBe("/search?category=SEALED");
    expect(activeNav({ domain: "TCG", category: "SEALED" })).toEqual(["SEALED"]);
    expect(activeNav({ category: "SINGLE" })).toEqual(["SINGLE"]);
  });
});

describe("shipping copy", () => {
  it("never turns unknown shipping into zero or free shipping", () => {
    for (const basis of ["UNKNOWN", "UNSUPPORTED", "MINIMUM_NOT_MET"] as const) {
      const d = describeShipping(makeOffer({ shippingBasis: basis, shippingCents: null, shippingStatus: "UNKNOWN" }));
      expect(d.label).not.toMatch(/free|\$0/i);
      expect(d.totalLabel).toBeNull();
    }
    // Even if a malformed payload carried 0 cents with UNKNOWN basis, it is still unknown.
    const odd = describeShipping(makeOffer({ shippingBasis: "UNKNOWN", shippingCents: 0 }));
    expect(odd.label).toBe("Shipping not listed");
  });

  it("only says free shipping for an exact, known zero", () => {
    const exact0 = describeShipping(makeOffer({ shippingBasis: "EXACT", shippingStatus: "KNOWN", shippingCents: 0, deliveredPriceCents: 4800 }));
    expect(exact0.label).toBe("Free shipping");
    expect(exact0.totalLabel).toBe("$48.00 delivered");
  });

  it("labels estimated shipping and estimated delivered totals as estimates", () => {
    const est = describeShipping(
      makeOffer({ shippingBasis: "ESTIMATED", shippingStatus: "KNOWN", estimatedShippingCents: 499, estimatedDeliveredPriceCents: 5299 }),
    );
    expect(est.label).toBe("Est. +$4.99 shipping");
    expect(est.totalLabel).toBe("Est. $52.99 delivered");
  });

  it("explains unsupported and minimum-not-met separately", () => {
    expect(describeShipping(makeOffer({ shippingBasis: "UNSUPPORTED" })).kind).toBe("unsupported");
    expect(describeShipping(makeOffer({ shippingBasis: "MINIMUM_NOT_MET" })).kind).toBe("minimum");
  });
});

describe("comparison rules", () => {
  it("never recommends a stale offer even when it is cheaper", () => {
    const g = nmItemGroup(); // stale excluded offer at $19.99, fresh offers from $48.00
    const rec = lowestRecommendation(g)!;
    expect(rec.priceCents).toBe(4800);
    expect(rec.offer.freshness.isFresh).toBe(true);
    expect(recordedOffers(g).map(o => o.itemPriceCents)).toEqual([1999, 2500]);
    expect(currentOffers(g).every(o => o.freshness.isFresh)).toBe(true);
  });

  it("moves a stale offer that appears in `offers` out of the current list", () => {
    const g = nmItemGroup();
    const staleInOffers = makeOffer({ itemPriceCents: 100, hoursAgo: 48 });
    g.offers.unshift(staleInOffers);
    expect(lowestRecommendation(g)!.priceCents).toBe(4800);
    expect(currentOffers(g)).not.toContain(staleInOffers);
    expect(recordedOffers(g)).toContain(staleInOffers);
  });

  it("uses item price (not delivered) when the basis is ITEM, even if one offer has exact shipping", () => {
    const rec = lowestRecommendation(nmItemGroup())!;
    expect(rec.basis).toBe("ITEM");
  });

  it("uses exact delivered totals only when the basis is DELIVERED", () => {
    const rec = lowestRecommendation(lpDeliveredGroup())!;
    expect(rec.basis).toBe("DELIVERED");
    expect(rec.priceCents).toBe(4325); // 4325 + 0 beats 4100 + 399
  });

  it("returns no recommendation when the basis is NONE", () => {
    expect(lowestRecommendation(allStaleGroup())).toBeNull();
  });

  it("headlines a current price over a cheaper old one, and dates a price that is only on record", () => {
    expect(summarizeGroup(nmItemGroup())).toMatchObject({ cents: 4800, isCurrent: true, inStockStores: 3 });
    expect(summarizeGroup(allStaleGroup())).toMatchObject({ cents: 900, isCurrent: false, inStockStores: 0 });
  });

  it("dates a price with the year once it is not this year", () => {
    expect(formatRecorded("2026-12-18T18:00:00Z", Date.parse("2026-12-22T00:00:00Z"))).toBe("Dec 18");
    expect(formatRecorded("2025-12-18T18:00:00Z", Date.parse("2026-12-22T00:00:00Z"))).toBe("Dec 18, 2025");
  });

  it("leads with the lowest price in stock when last seen, and with a sold-out one only when nothing else is left", () => {
    const g = allStaleGroup();
    const past = (itemPriceCents: number, inStock: boolean | null) => makeOffer({ itemPriceCents, inStock, hoursAgo: 90 });
    g.offers = [];
    g.excludedOffers = [past(100, false), past(300, null), past(900, true), past(700, true)];
    expect(summarizeGroup(g)).toMatchObject({ cents: 700, stock: "IN", isCurrent: false });
    expect(recordedOffers(g).map(o => o.itemPriceCents)).toEqual([700, 900, 300, 100]);
    g.excludedOffers = [past(100, false), past(300, null)];
    expect(summarizeGroup(g)).toMatchObject({ cents: 300, stock: "UNKNOWN" });
    g.excludedOffers = [past(200, false), past(100, false)];
    expect(summarizeGroup(g)).toMatchObject({ cents: 100, stock: "OUT" });
  });

  it("opens a condition some store had in stock before a better one that is sold out", () => {
    const group = (key: string, condition: string, inStock: boolean) => {
      const g = allStaleGroup();
      return { ...g, groupKey: key, compatibility: { ...g.compatibility, condition }, offers: [], excludedOffers: [makeOffer({ itemPriceCents: 500, inStock, hoursAgo: 90 })] };
    };
    expect(pickDefaultGroup([group("nm", "NM", false), group("lp", "LP", true)])!.groupKey).toBe("lp");
    expect(pickDefaultGroup([group("nm", "NM", true), group("lp", "LP", true)])!.groupKey).toBe("nm");
  });

  it("only claims a cross-retailer comparison with two or more distinct eligible retailers", () => {
    expect(lowestRecommendation(nmItemGroup())!.isCrossRetailer).toBe(true);
    const single = lowestRecommendation(hpSingleRetailerGroup())!;
    expect(single.retailerCount).toBe(1);
    expect(single.isCrossRetailer).toBe(false);
  });

  it("never ranks incompatible variants together", () => {
    const groups = [japaneseGradedGroup(), nmItemGroup()];
    const variants = variantOptions(groups);
    expect(variants).toHaveLength(2);
    // The cheaper Japanese PSA 10 offer ($9.99) never leaks into the English NM recommendation.
    expect(lowestRecommendation(groups[1]!)!.priceCents).toBe(4800);
    expect(lowestRecommendation(groups[1]!)!.offer.language).toBe("English");
  });

  it("marks every tied lowest offer, and only fresh eligible ones", () => {
    const g = nmItemGroup();
    g.offers.push(makeOffer({ itemPriceCents: 4800 }));
    const ids = lowestListingIds(g, lowestRecommendation(g));
    expect(ids.size).toBe(2);
  });

  it("defaults to an ungraded Near Mint group that has a recommendation", () => {
    const pick = pickDefaultGroup([japaneseGradedGroup(), allStaleGroup(), hpSingleRetailerGroup(), lpDeliveredGroup(), nmItemGroup()]);
    expect(pick!.compatibility.condition).toBe("NM");
    expect(pick!.compatibility.isGraded).toBe(false);
  });
});

describe("API client policies", () => {
  it("parses Retry-After seconds and HTTP dates", () => {
    expect(parseRetryAfter("7")).toBe(7);
    expect(parseRetryAfter(new Date(Date.now() + 5000).toUTCString())).toBeGreaterThanOrEqual(4);
    expect(parseRetryAfter(null)).toBeNull();
  });

  it("retries transient errors a bounded number of times and never retries 400/404", () => {
    expect(shouldRetry(0, new ApiError("http", 500, "x"))).toBe(true);
    expect(shouldRetry(2, new ApiError("http", 500, "x"))).toBe(false);
    expect(shouldRetry(0, new ApiError("http", 400, "x"))).toBe(false);
    expect(shouldRetry(0, new ApiError("http", 404, "x"))).toBe(false);
    expect(shouldRetry(0, new ApiError("http", 429, "x", 5))).toBe(true);
    expect(shouldRetry(0, new ApiError("http", 429, "x", 120))).toBe(false);
    expect(retryDelay(0, new ApiError("http", 429, "x", 5))).toBe(5000);
  });

  it("only links to http(s) retailer URLs", () => {
    expect(safeHttpUrl("https://shop.example.com/p/1")).toBe("https://shop.example.com/p/1");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,hi")).toBeNull();
    expect(safeHttpUrl("not a url")).toBeNull();
  });
});

describe("item line", () => {
  it("drops a collector number the catalog appended to the set name", () => {
    expect(cleanSetName(makeItem({ setName: "SM9 - 14/181", number: "14/181" }))).toBe("SM9");
    expect(displayTitle(makeItem()).line).toBe("Fossil · 10/62");
    expect(displayTitle(makeItem({ note: "Reverse Holofoil" })).line).toBe("Fossil · 10/62 · Reverse Holofoil");
  });

  it("names the store for an item only that store lists", () => {
    expect(displayTitle(ITEMS.find(i => i.kind === "STORE_ITEM")!).line).toBe("Baseball");
  });
});

describe("image sizing", () => {
  it("asks Shopify for the displayed size and leaves other hosts alone", () => {
    expect(sizedImageUrl("https://cdn.shopify.com/s/files/a.jpg?v=1", 520)).toBe("https://cdn.shopify.com/s/files/a.jpg?v=1&width=520");
    expect(sizedImageUrl("https://shop.example.com/cdn/shop/files/a.jpg", 160)).toBe("https://shop.example.com/cdn/shop/files/a.jpg?width=160");
    expect(sizedImageUrl("https://images.example.com/a.jpg", 520)).toBe("https://images.example.com/a.jpg");
    expect(sizedImageUrl("javascript:alert(1)", 520)).toBeNull();
  });
});

describe("saved catalog", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  const offer = (cents: number, observedAt: string, isFresh: boolean) => ({
    ...makeDetail().groups[0]!.offers[0]!, currency: "USD", itemPriceCents: cents, freshness: { observedAt, lastCheckedAt: observedAt, lastSeenAt: observedAt, ageSeconds: 0, isFresh, freshnessPolicyHours: 24 },
  });
  const priced = (observedAt: string) => {
    const base = makeDetail();
    return {
      item: { ...base.item, id: "s7", kind: "STORE_ITEM" as const, name: "Lotus Box", price: { cents: 900, currency: "USD", observedAt, isCurrent: true, inStockStores: 1 } },
      groups: [{ ...base.groups[0]!, offers: [offer(900, observedAt, true)], deliveredOffers: [], excludedOffers: [offer(700, "2026-12-20T00:00:00Z", false)] }], text: " lotus box",
    };
  };

  it("stops calling a price current a day after it was checked", () => {
    const fresh = ageDetail(priced("2026-12-28T00:00:00Z"), now);
    expect(fresh.item.price).toMatchObject({ cents: 900, isCurrent: true });
    expect(fresh.groups[0]!.offers).toHaveLength(1);
    const old = ageDetail(priced("2026-12-27T11:00:00Z"), now);
    expect(old.item.price).toMatchObject({ cents: 700, isCurrent: false, inStockStores: 0, observedAt: "2026-12-20T00:00:00Z" });
    expect(old.groups[0]!.offers).toHaveLength(0);
    expect(old.groups[0]!.excludedOffers[0]!.eligibility.exclusionReasons).toContain("STALE_OBSERVATION");
    expect(old.groups[0]!.summary).toMatchObject({ availableOfferCount: 0, excludedOfferCount: 2, lowestItemPriceCents: null });
  });

  it("finds cards by word starts, puts priced products first and declines what it cannot answer", () => {
    const cards = { games: ["MTG"], words: ["Alpha", "LEA"], id: [1000000005, 1000000009], name: ["Black Lotus", "Lotus"], number: ["232", null], game: [0, 0], set: [0, 0], code: [1, 1], rarity: [-1, -1],
      artwork: [-1, -1], note: [-1, -1], year: [1993, null], promo: [0, 0] as (0 | 1)[], sealed: [0, 0] as (0 | 1)[] };
    const catalog = new SavedCatalog(cards, { builtAt: "2026-12-28T00:00:00Z", products: [priced("2026-12-28T00:00:00Z")] }, { ...SUMMARY, multiStoreCards: 0 }, now);
    expect(catalog.search({ q: "lotus" }, 10)!.items.map(i => i.id)).toEqual(["s7", "1000000009", "1000000005"]);
    expect(catalog.search({ q: "mtg black lot alpha" }, 10)!.items.map(i => i.name)).toEqual(["Black Lotus"]);
    expect(catalog.search({ q: "otus" }, 10)!.total).toBe(0);
    expect(catalog.search({ q: "blakc lotus" }, 10)).toMatchObject({ corrected: "black lotus", total: 1 });
    expect(catalog.search({ q: "black lotus" }, 10)!.corrected).toBeUndefined();
    expect(catalog.search({ q: "zzzzzz" }, 10)).toMatchObject({ total: 0 });
    expect(catalog.search({ inStock: true }, 10)!.total).toBe(1);
    expect(catalog.search({ condition: "NM" }, 10)).toBeNull();
    expect(catalog.item("1000000005")).toMatchObject({ item: { name: "Black Lotus", setCode: "LEA", price: null }, groups: [] });
    expect(catalog.suggest("lot", 5).suggestions.map(s => s.text)).toEqual(["Lotus Box", "Lotus", "Black Lotus"]);
  });
});
