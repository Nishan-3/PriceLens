import { describe, expect, it } from "vitest";
import {
  allStaleGroup,
  compat,
  hpSingleRetailerGroup,
  japaneseGradedGroup,
  lpDeliveredGroup,
  makeHistory,
  makeOffer,
  nmItemGroup,
} from "../api/fixtures";
import { ApiError, parseRetryAfter } from "../api/client";
import { retryDelay, shouldRetry } from "../api/queries";
import {
  currentOffers,
  lowestListingIds,
  lowestRecommendation,
  partitionExcluded,
  pickDefaultGroup,
  variantOptions,
} from "./comparison";
import { buildSeries, compatibleObservations, computeStats } from "./history";
import { centsToDollarsInput, dollarsInputToCents, formatCents } from "./money";
import { activeNav, parseSearchParams, searchHref, toApiParams, toSearchParams, withChange } from "./searchState";
import { describeShipping } from "./shipping";
import { safeHttpUrl } from "./format";
import { pickSpotlight } from "./spotlight";
import { cleanSetName, exactPrinting } from "../components/ProductCard";
import { makeCard, makeOffersComparison } from "../api/fixtures";
import { isInStockOnly } from "./searchState";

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
      "q=charizard&domain=TCG&game=POKEMON&category=SEALED&condition=NM&isGraded=true&gradingCompany=PSA&grade=10&minPriceCents=500&maxPriceCents=2500&inStockOnly=false&sort=price_asc&page=3",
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

  it("enforces API constraints: min ≤ max, grading company requires isGraded ≠ false", () => {
    expect(parseSearchParams(new URLSearchParams("minPriceCents=900&maxPriceCents=100")).maxPriceCents).toBeUndefined();
    const s = parseSearchParams(new URLSearchParams("isGraded=false&gradingCompany=PSA&grade=10"));
    expect(s.gradingCompany).toBeUndefined();
    expect(s.grade).toBeUndefined();
  });

  it("resets pagination when a filter changes", () => {
    const next = withChange({ domain: "TCG", page: 4 }, { inStockOnly: true });
    expect(next.page).toBeUndefined();
    expect(withChange({ domain: "TCG" }, { page: 2 }).page).toBe(2);
  });

  it("treats domains and Sealed as independent navigation dimensions", () => {
    expect(searchHref({ domain: "SPORTS" })).toBe("/search?domain=SPORTS");
    expect(searchHref({ category: "SEALED" })).toBe("/search?category=SEALED");
    expect(activeNav({ domain: "TCG", category: "SEALED" })).toEqual(["TCG", "SEALED"]);
    expect(activeNav({ category: "SINGLE" })).toEqual([]);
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
    expect(odd.label).toBe("Shipping unknown");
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
    const { stale } = partitionExcluded(g);
    expect(stale.map(o => o.itemPriceCents)).toContain(1999);
    expect(currentOffers(g).every(o => o.freshness.isFresh)).toBe(true);
  });

  it("moves a stale offer that appears in `offers` out of the current list", () => {
    const g = nmItemGroup();
    const staleInOffers = makeOffer({ itemPriceCents: 100, hoursAgo: 48 });
    g.offers.unshift(staleInOffers);
    expect(lowestRecommendation(g)!.priceCents).toBe(4800);
    expect(currentOffers(g)).not.toContain(staleInOffers);
    expect(partitionExcluded(g).stale).toContain(staleInOffers);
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

describe("price history", () => {
  it("keeps only observations of the selected variant, currency and condition", () => {
    const obs = compatibleObservations(makeHistory(), compat());
    expect(obs.every(o => o.cardCondition === "NM" && o.variantId === "201783")).toBe(true);
    expect(obs.map(o => o.priceCents)).not.toContain(100); // DMG
    expect(obs.map(o => o.priceCents)).not.toContain(50); // other variant
  });

  it("plots only actual observations (no interpolation) and computes low/high/latest from them", () => {
    const series = buildSeries(compatibleObservations(makeHistory(), compat()));
    const total = series.reduce((n, s) => n + s.points.length, 0);
    expect(total).toBe(4);
    const stats = computeStats(series)!;
    expect(stats).toMatchObject({ lowCents: 4800, highCents: 5200, observationCount: 4 });
    expect(stats.latest.priceCents).toBe(4800);
  });

  it("matches graded observations by grading company and grade", () => {
    const graded = compat({ isGraded: true, condition: null, gradingCompany: "PSA", grade: "10" });
    const obs = compatibleObservations(makeHistory(), graded);
    expect(obs).toHaveLength(0);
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

describe("chart axis labels", () => {
  it("matches label precision to the span", async () => {
    const { formatAxisTime } = await import("./format");
    const t = Date.parse("2026-12-18T18:04:00Z");
    expect(formatAxisTime(t, 3_600_000)).toMatch(/\d{1,2}:\d{2}/);
    expect(formatAxisTime(t, 10 * 86_400_000)).toMatch(/^Dec 1[89]$/);
  });
});

describe("in-stock default", () => {
  it("searches fresh, purchasable listings unless the user opts out in the URL", () => {
    const s = parseSearchParams(new URLSearchParams("q=lapras"));
    expect(isInStockOnly(s)).toBe(true);
    expect(toApiParams(s).inStockOnly).toBe(true);
    expect(toSearchParams(s).toString()).toBe("q=lapras");
    const all = parseSearchParams(new URLSearchParams("q=lapras&inStockOnly=false"));
    expect(toApiParams(all).inStockOnly).toBeUndefined();
    expect(toSearchParams(all).toString()).toBe("q=lapras&inStockOnly=false");
    // A legacy `inStockOnly=true` link still means in stock.
    expect(isInStockOnly(parseSearchParams(new URLSearchParams("inStockOnly=true")))).toBe(true);
  });
});

describe("homepage spotlight", () => {
  it("features the genuinely comparable group with the most fresh retailers", () => {
    const pick = pickSpotlight(makeCard(), makeOffersComparison())!;
    expect(pick.group.compatibility.condition).toBe("NM");
    expect(pick.rec.retailerCount).toBe(3);
    expect(pick.rec.isCrossRetailer).toBe(true);
  });

  it("builds the condition ladder from the same printing only, each group priced on its own basis", () => {
    const pick = pickSpotlight(makeCard(), makeOffersComparison())!;
    // The Japanese PSA 10 ($9.99) is a different printing; the all-stale MP group has no current price.
    expect(pick.ladder.map(l => [l.label, l.priceCents, l.basis])).toEqual([
      ["Near Mint", 4800, "ITEM"],
      ["Lightly Played", 4325, "DELIVERED"],
      ["Heavily Played", 2900, "ITEM"],
    ]);
  });

  it("returns nothing when no group has two or more fresh, eligible retailers", () => {
    const offers = makeOffersComparison([hpSingleRetailerGroup(), japaneseGradedGroup(), allStaleGroup()]);
    expect(pickSpotlight(makeCard(), offers)).toBeNull();
  });
});

describe("printing line", () => {
  it("drops a collector number the catalog appended to the set name", () => {
    expect(cleanSetName(makeCard({ setName: "SM9 - 14/181", collectorNumber: "14/181" }))).toBe("SM9");
    expect(cleanSetName(makeCard({ setName: "Fossil", collectorNumber: "10/62" }))).toBe("Fossil");
  });

  it("does not repeat an edition already in the set name or placeholder rarities", () => {
    const card = makeCard({ setName: "Base Set Unlimited", edition: "Unlimited", rarity: "Unspecified", artworkVariant: null, parallelName: null, isPromo: false });
    expect(exactPrinting(card)).toBe("Base Set Unlimited");
  });
});
