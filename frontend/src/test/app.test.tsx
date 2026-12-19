import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ApiError, type ApiResult } from "../api/client";
import {
  CARDS,
  STATS,
  allStaleGroup,
  hpSingleRetailerGroup,
  japaneseGradedGroup,
  lpDeliveredGroup,
  makeCardDetail,
  makeHistory,
  makeOffersComparison,
  makeSuggestions,
  nmItemGroup,
} from "../api/fixtures";
import { SUGGEST_DEBOUNCE_MS } from "../components/SearchBox";
import { renderApp, type Call, type Handler } from "./render";

const defaultHandler: Handler = ({ path, params }: Call): ApiResult<unknown> => {
  if (path === "/api/cards/stats") return { data: STATS };
  if (path === "/api/cards/suggestions") return { data: makeSuggestions(String(params.q)) };
  if (path === "/api/cards") {
    return { data: CARDS, pagination: { page: Number(params.page ?? 1), limit: 24, total: 60, totalPages: 3 } };
  }
  if (path === "/api/cards/152168") return { data: makeCardDetail() };
  if (path === "/api/cards/152168/offers") return { data: makeOffersComparison() };
  if (path === "/api/cards/152168/price-history") {
    const obs = makeHistory().filter(o => o.variantId === params.variantId);
    return { data: { observations: obs }, pagination: { page: 1, limit: 100, total: obs.length, totalPages: 1 } };
  }
  throw new ApiError("http", 404, "Not found");
};

describe("global navigation", () => {
  it("links to the approved domain and category routes on every page", async () => {
    for (const url of ["/", "/search?q=lapras", "/cards/152168"]) {
      const { unmount } = renderApp(url, defaultHandler);
      const nav = await screen.findByRole("navigation", { name: "Browse" });
      const href = (name: string) => within(nav).getByRole("link", { name }).getAttribute("href");
      expect(href("TCG")).toBe("/search?domain=TCG");
      expect(href("Sports")).toBe("/search?domain=SPORTS");
      expect(href("Non-Sports")).toBe("/search?domain=NON_SPORTS");
      expect(href("Sealed")).toBe("/search?category=SEALED");
      expect(within(screen.getByRole("banner")).getByRole("link", { name: "PriceLens home" })).toHaveAttribute("href", "/");
      unmount();
    }
  });

  it("marks domain and Sealed independently as active", async () => {
    renderApp("/search?domain=TCG&category=SEALED", defaultHandler);
    const nav = await screen.findByRole("navigation", { name: "Browse" });
    expect(within(nav).getByRole("link", { name: "TCG" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Sealed" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Sports" })).not.toHaveAttribute("aria-current");
  });

  it("shows the compact search on search and detail pages but not on the homepage", async () => {
    const home = renderApp("/", defaultHandler);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getAllByRole("combobox", { name: "Search trading cards" })).toHaveLength(1); // hero only
    home.unmount();
    renderApp("/search?q=lapras", defaultHandler);
    await screen.findByRole("heading", { name: /Results for/ });
    expect(within(screen.getByRole("banner")).getByRole("combobox", { name: "Search trading cards" })).toBeInTheDocument();
    expect(screen.getAllByRole("combobox", { name: "Search trading cards" })).toHaveLength(1);
  });
});

describe("search results", () => {
  it("keeps filters in the URL and sends exact backend parameters", async () => {
    const user = userEvent.setup();
    const { router, calls } = renderApp("/search?domain=TCG&page=2", defaultHandler);
    await screen.findByRole("heading", { name: "TCG cards" });
    const firstSearch = calls.find(c => c.path === "/api/cards")!;
    expect(firstSearch.params).toMatchObject({ domain: "TCG", page: 2, limit: 24 });

    const sidebar = screen.getByRole("complementary", { name: "Filters" });
    await user.click(within(sidebar).getByRole("checkbox", { name: /In stock/ }));
    await waitFor(() => expect(router.state.location.search).toBe("?domain=TCG&inStockOnly=true"));
    await waitFor(() =>
      expect(calls.filter(c => c.path === "/api/cards").at(-1)!.params).toMatchObject({ inStockOnly: true, page: 1 }),
    );

    await user.click(within(sidebar).getAllByRole("radio", { name: "Near Mint" })[0]!);
    await waitFor(() => expect(router.state.location.search).toContain("condition=NM"));

    // Price inputs are dollars in the UI and integer cents in the URL/API.
    await user.type(within(sidebar).getByLabelText("Min (USD)"), "19.99");
    await user.click(within(sidebar).getByRole("button", { name: "Apply price" }));
    await waitFor(() => expect(router.state.location.search).toContain("minPriceCents=1999"));

    // Removing a chip updates the URL; browser history restores it.
    await user.click(screen.getByRole("button", { name: "Remove filter Near Mint" }));
    await waitFor(() => expect(router.state.location.search).not.toContain("condition"));
    await act(() => router.navigate(-1));
    await waitFor(() => expect(router.state.location.search).toContain("condition=NM"));
  });

  it("labels the starting price as any-condition item price, never as Near Mint", async () => {
    renderApp("/search?q=lapras", defaultHandler);
    const card = (await screen.findAllByRole("article"))[0]!;
    expect(within(card).getByText("$14.50")).toBeInTheDocument();
    expect(card).toHaveTextContent(/Item price · any condition/);
    expect(card).not.toHaveTextContent(/near mint|ungraded/i);
  });

  it("shows an error state and recovers on retry", async () => {
    const user = userEvent.setup();
    let fail = true;
    renderApp("/search?q=lapras", call => {
      if (call.path === "/api/cards" && fail) throw new ApiError("http", 503, "Database unavailable");
      return defaultHandler(call);
    });
    expect(await screen.findByText("Temporarily unavailable")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("article")).not.toHaveLength(0);
  });

  it("explains rate limiting using Retry-After", async () => {
    renderApp("/search?q=lapras", call => {
      if (call.path === "/api/cards") throw new ApiError("http", 429, "Too many", 42);
      return defaultHandler(call);
    });
    expect(await screen.findByText(/Try again in 42 seconds/)).toBeInTheDocument();
  });
});

describe("autocomplete", () => {
  it("cancels superseded requests and never shows results for older keystrokes", async () => {
    const user = userEvent.setup();
    const pending = new Map<string, (v: ApiResult<unknown>) => void>();
    const { calls } = renderApp("/", call => {
      if (call.path !== "/api/cards/suggestions") return defaultHandler(call);
      return new Promise(resolve => pending.set(String(call.params.q), resolve));
    });
    const box = await screen.findByRole("combobox", { name: "Search trading cards" });
    await user.type(box, "char");
    await waitFor(() => expect(pending.has("char")).toBe(true));
    await user.type(box, "zard");
    await waitFor(() => expect(pending.has("charzard")).toBe(true));

    const first = calls.find(c => c.params.q === "char")!;
    expect(first.signal?.aborted).toBe(true); // superseded request was cancelled

    // A late response for the old query must not render.
    await act(async () => pending.get("char")!({ data: { ...makeSuggestions("char"), suggestions: [{ ...makeSuggestions("lapras").suggestions[0]!, text: "STALE RESULT" }] } }));
    expect(screen.queryByText("STALE RESULT")).not.toBeInTheDocument();

    await act(async () => pending.get("charzard")!({ data: makeSuggestions("charzard") }));
    expect(await screen.findByText("Charizard", { selector: "strong" })).toBeInTheDocument(); // did you mean
  });

  it("is keyboard accessible and opens a filtered search, not a sample product", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", defaultHandler);
    const box = await screen.findByRole("combobox", { name: "Search trading cards" });
    await user.type(box, "lapras");
    await screen.findByRole("option", { name: /Lapras/ });
    await user.keyboard("{ArrowDown}");
    expect(box).toHaveAttribute("aria-activedescendant");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.pathname).toBe("/search"));
    expect(router.state.location.search).toBe("?q=Lapras&game=POKEMON");
  });

  it("keeps search usable when autocomplete fails", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", call => {
      if (call.path === "/api/cards/suggestions") throw new ApiError("http", 500, "boom");
      return defaultHandler(call);
    });
    const box = await screen.findByRole("combobox", { name: "Search trading cards" });
    await user.type(box, "lapras");
    expect(await screen.findByText(/Suggestions are unavailable/, {}, { timeout: SUGGEST_DEBOUNCE_MS + 1500 })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe("?q=lapras"));
  });
});

describe("card detail and comparison", () => {
  it("recommends only fresh eligible offers and labels the item-price basis honestly", async () => {
    renderApp("/cards/152168", defaultHandler);
    const panel = await screen.findByRole("region", { name: /Lowest item price · Near Mint/ });
    expect(within(panel).getByText("$48.00")).toBeInTheDocument();
    // The cheaper stale ($19.99) offer is never the recommendation.
    expect(panel).not.toHaveTextContent("$19.99");
    expect(panel).not.toHaveTextContent(/delivered price|cheapest|best deal|guarantee|save/i);
    expect(panel).toHaveTextContent(/compared by item price/);
    expect(panel).toHaveTextContent(/Compared across 3 retailers/);

    const table = screen.getByRole("table", { name: /Current offers/ });
    expect(within(table).queryByText("$19.99")).not.toBeInTheDocument();
    expect(within(table).getByText("Shipping unknown")).toBeInTheDocument();
    expect(within(table).getByText("Free shipping")).toBeInTheDocument(); // exact, known $0
    expect(within(table).getByText("Est. +$4.99 shipping")).toBeInTheDocument();
    expect(within(table).getByText("Est. $57.99")).toBeInTheDocument();
    expect(within(table).getAllByText("Lowest item price")).toHaveLength(1);
  });

  it("lists stale offers separately and never marks them lowest", async () => {
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    const stale = screen.getByRole("table", { name: "Stale offers" });
    expect(within(stale).getByText("$19.99")).toBeInTheDocument();
    expect(within(stale).queryByText(/Lowest/)).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: /Not ranked · not checked in the last 24 hours/ })).toContainElement(stale);
  });

  it("claims a delivered price only for a DELIVERED-basis group", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    await user.click(screen.getByRole("radio", { name: /Lightly Played/ }));
    const panel = await screen.findByRole("region", { name: /Lowest delivered price · Lightly Played/ });
    expect(within(panel).getByText("$43.25")).toBeInTheDocument();
  });

  it("does not imply competition for single-retailer groups", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    await user.click(screen.getByRole("radio", { name: /Heavily Played/ }));
    const panel = await screen.findByRole("region", { name: /Lowest item price · Heavily Played/ });
    expect(panel).toHaveTextContent(/Only one retailer has a current offer/);
    expect(panel).not.toHaveTextContent(/Compared across/);
    const table = screen.getByRole("table", { name: /Current offers/ });
    expect(within(table).getByText("Below order minimum")).toBeInTheDocument();
    expect(within(table).getByText("Shipping not calculated")).toBeInTheDocument();
  });

  it("keeps printings separate: switching to the Japanese graded printing shows only its group", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    // The $9.99 Japanese PSA 10 offer must not appear while English NM is selected.
    expect(screen.getByRole("region", { name: /Lowest item price · Near Mint/ })).not.toHaveTextContent("$9.99");
    await user.click(screen.getByRole("radio", { name: /Japanese/ }));
    const panel = await screen.findByRole("region", { name: /Lowest item price · .*PSA 10/ });
    expect(within(panel).getByText("$9.99")).toBeInTheDocument();
  });

  it("shows no recommendation when every offer in the group is stale", async () => {
    renderApp("/cards/152168", ({ path, ...rest }) =>
      path === "/api/cards/152168/offers"
        ? { data: makeOffersComparison([allStaleGroup()]) }
        : defaultHandler({ path, ...rest }),
    );
    const panel = await screen.findByRole("region", { name: /No current offer/ });
    expect(panel).not.toHaveTextContent("$");
  });

  it("charts only observations compatible with the selected group", async () => {
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    fireEvent.click(await screen.findByText("View observations as a table"));
    const table = await screen.findByRole("table", { name: /Price observations/ });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    expect(table).not.toHaveTextContent("$1.00"); // DMG observation
    expect(table).not.toHaveTextContent("$0.50"); // other variant
    expect(screen.getByText(/Based on all 4 observations/)).toBeInTheDocument();
  });

  it("renders a 404 empty state for unknown cards and rejects malformed IDs without a request", async () => {
    const { unmount } = renderApp("/cards/999", defaultHandler);
    expect(await screen.findByText("Not found")).toBeInTheDocument();
    unmount();
    const { calls } = renderApp("/cards/abc", defaultHandler);
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(calls.some(c => c.path.startsWith("/api/cards/abc"))).toBe(false);
  });
});

// Keep fixtures referenced for clarity of the scenarios above.
void [hpSingleRetailerGroup, japaneseGradedGroup, lpDeliveredGroup, nmItemGroup];
