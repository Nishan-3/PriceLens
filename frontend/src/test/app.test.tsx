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

const IMAGED = CARDS.map((c, i) => (i === 0 ? { ...c, imageUrl: "https://images.example.com/lapras.jpg" } : c));

const defaultHandler: Handler = ({ path, params }: Call): ApiResult<unknown> => {
  if (path === "/api/cards/stats") return { data: STATS };
  if (path === "/api/cards" && params.category === "SINGLE" && params.sort === "offers_desc" && params.maxPriceCents === undefined) {
    return { data: IMAGED, pagination: { page: 1, limit: 4, total: 4, totalPages: 1 } };
  }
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

  it("keeps exactly one search field on every page: the hero on home, the header elsewhere", async () => {
    for (const url of ["/", "/search?q=lapras", "/cards/152168"]) {
      const { unmount } = renderApp(url, defaultHandler);
      await screen.findByRole("heading", { level: 1 });
      expect(screen.getAllByRole("combobox", { name: "Search trading cards" })).toHaveLength(1);
      const inHeader = within(screen.getByRole("banner")).queryByRole("combobox", { name: "Search trading cards" });
      if (url === "/") expect(inHeader).not.toBeInTheDocument();
      else expect(inHeader).toBeInTheDocument();
      unmount();
    }
  });
});

describe("homepage discovery", () => {
  it("shows one game section with real card images that link to each game", async () => {
    renderApp("/", defaultHandler);
    const section = (await screen.findByRole("heading", { name: "Browse by game" })).closest("section")!;
    const pokemon = within(section).getByRole("link", { name: /^Pokémon/ });
    expect(pokemon).toHaveAttribute("href", "/search?domain=TCG&game=POKEMON");
    await waitFor(() => expect(pokemon).toHaveTextContent("Shown: Lapras"));
    expect(screen.queryByText(/spotlight/i)).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "More games" })).toBeInTheDocument();
  });

  it("lists only in-stock Pokémon singles under $30", async () => {
    const { calls } = renderApp("/", defaultHandler);
    const section = (await screen.findByRole("heading", { name: "Pokémon singles under $30" })).closest("section")!;
    await within(section).findByText("Lapras");
    expect(section).toHaveTextContent("Charizard Spirit Link");
    expect(section).not.toHaveTextContent("Booster Box"); // $129.99
    expect(section).not.toHaveTextContent("Black Lotus"); // no current price
    expect(calls.find(c => c.path === "/api/cards" && c.params.maxPriceCents === 2999)!.params).toMatchObject({
      game: "POKEMON",
      category: "SINGLE",
      inStockOnly: true,
      sort: "offers_desc",
    });
  });

  it("keeps every section independent: one failure or a slow query never blocks search or the rest", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", call => {
      if (call.path === "/api/cards" && call.params.maxPriceCents === 2999) throw new ApiError("http", 503, "down");
      if (call.path === "/api/cards" && call.params.game === "MTG") return new Promise<never>(() => {}); // never resolves
      return defaultHandler(call);
    });
    const under = (await screen.findByRole("heading", { name: "Pokémon singles under $30" })).closest("section")!;
    expect(await within(under).findByText("Temporarily unavailable")).toBeInTheDocument();
    expect((await screen.findAllByText("Shown: Lapras", { exact: false })).length).toBe(4); // every tile but the stalled MTG one
    const box = screen.getByRole("combobox", { name: "Search trading cards" });
    await user.type(box, "pikachu{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe("?q=pikachu"));
  });
});

describe("search results", () => {
  it("keeps filters in the URL and sends exact backend parameters", async () => {
    const user = userEvent.setup();
    const { router, calls } = renderApp("/search?domain=TCG&page=2", defaultHandler);
    await screen.findByRole("heading", { name: "TCG cards" });
    const firstSearch = calls.find(c => c.path === "/api/cards")!;
    // Fresh, purchasable listings are the default.
    expect(firstSearch.params).toMatchObject({ domain: "TCG", page: 2, limit: 24, inStockOnly: true });

    // Users can opt in to unavailable cards; the choice lives in the URL.
    const sidebar = screen.getByRole("complementary", { name: "Filters" });
    const include = within(sidebar).getByRole("switch", { name: /Include out-of-stock/ });
    expect(include).not.toBeChecked();
    await user.click(include);
    await waitFor(() => expect(router.state.location.search).toBe("?domain=TCG&inStockOnly=false"));
    await waitFor(() => {
      const last = calls.filter(c => c.path === "/api/cards").at(-1)!.params;
      expect(last).toMatchObject({ page: 1 });
      expect(last.inStockOnly).toBeUndefined();
    });

    // Less frequent filters start collapsed.
    const condition = within(sidebar).getByRole("button", { name: /Condition/ });
    expect(condition).toHaveAttribute("aria-expanded", "false");
    await user.click(condition);
    await user.click(within(sidebar).getAllByRole("radio", { name: "Near Mint" })[0]!);
    await waitFor(() => expect(router.state.location.search).toContain("condition=NM"));

    // Price inputs are dollars in the UI and integer cents in the URL/API.
    await user.type(within(sidebar).getByLabelText("Min (USD)"), "19.99");
    await user.click(within(sidebar).getByRole("button", { name: "Apply price" }));
    await waitFor(() => expect(router.state.location.search).toContain("minPriceCents=1999"));

    expect(screen.getByRole("list", { name: "Applied filters" })).toHaveTextContent("Including out-of-stock");

    // Removing a chip updates the URL; browser history restores it.
    await user.click(screen.getByRole("button", { name: "Remove filter Near Mint" }));
    await waitFor(() => expect(router.state.location.search).not.toContain("condition"));
    await act(() => router.navigate(-1));
    await waitFor(() => expect(router.state.location.search).toContain("condition=NM"));
  });

  it("labels the starting price as any-condition item price, never as Near Mint", async () => {
    renderApp("/search?q=lapras", defaultHandler);
    const card = (await screen.findAllByRole("article"))[0]!;
    expect(within(card).getByText(/\$14\.50/)).toBeInTheDocument();
    // Stated once for the whole grid instead of repeated on every card…
    expect(await screen.findByText(/Prices are the lowest in-stock item price in any condition/)).toBeInTheDocument();
    // …and still available to screen readers on each card.
    expect(card).toHaveTextContent(/lowest in-stock item price, any condition/);
    expect(card).not.toHaveTextContent(/near mint|ungraded/i);
    // The whole card is one link with an accurately labelled store count.
    expect(within(card).getByRole("link")).toHaveAttribute("href", expect.stringMatching(/^\/cards\/152168/));
    expect(card).toHaveTextContent(/4 stores/);
  });

  it("offers unavailable cards when nothing in stock matches", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/search?q=zzz", call =>
      call.path === "/api/cards"
        ? { data: [], pagination: { page: 1, limit: 24, total: 0, totalPages: 0 } }
        : defaultHandler(call),
    );
    await user.click(await screen.findByRole("button", { name: "Include out-of-stock cards" }));
    await waitFor(() => expect(router.state.location.search).toBe("?q=zzz&inStockOnly=false"));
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

    const first = calls.find(c => c.path === "/api/cards/suggestions" && c.params.q === "char")!;
    expect(first.signal?.aborted).toBe(true); // superseded request was cancelled

    // A late response for the old query must not render.
    await act(async () => pending.get("char")!({ data: { ...makeSuggestions("char"), suggestions: [{ ...makeSuggestions("lapras").suggestions[0]!, text: "STALE RESULT" }] } }));
    expect(screen.queryByText("STALE RESULT")).not.toBeInTheDocument();

    await act(async () => pending.get("charzard")!({ data: makeSuggestions("charzard") }));
    expect(await screen.findByText(/Did you mean/)).toHaveTextContent("Did you mean Charizard?");
  });

  it("is keyboard accessible and opens a filtered search, not a sample product", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", defaultHandler);
    const box = await screen.findByRole("combobox", { name: "Search trading cards" });
    await user.type(box, "lapras");
    // The first option is the name suggestion; in-stock product matches follow it.
    await screen.findByRole("option", { name: /Lapras.*Pokémon/ });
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
    expect(await screen.findByText(/Suggestions aren't loading right now/, {}, { timeout: SUGGEST_DEBOUNCE_MS + 1500 })).toBeInTheDocument();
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
    expect(panel).toHaveTextContent(/at Dapper Games/);
    expect(panel).toHaveTextContent(/Shipping not listed · checked/);
    expect(within(panel).getByRole("link", { name: /Visit Dapper Games/ })).toHaveAttribute("target", "_blank");

    const table = screen.getByRole("table", { name: /Store offers for Lapras, Near Mint/ });
    expect(within(table).queryByText("$19.99")).not.toBeInTheDocument();
    expect(within(table).getByText("Shipping not listed")).toBeInTheDocument(); // unknown is never "free"
    expect(within(table).getByText("Free shipping")).toBeInTheDocument(); // exact, known $0
    expect(table).toHaveTextContent(/\+\$4\.99 shipping · estimated/);
    // Item basis: no delivered column, and the note says why.
    expect(within(table).queryByRole("columnheader", { name: /Delivered/ })).not.toBeInTheDocument();
    expect(screen.getByText(/compared by item price and there's no delivered-price column/)).toBeInTheDocument();
    expect(within(table).getAllByText("Lowest")).toHaveLength(1);
    expect(within(table).getByText("+$3.00")).toBeInTheDocument();
  });

  it("collapses stale and unavailable offers under Not compared and never marks them lowest", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    const toggle = screen.getByRole("button", { name: /Not compared \(2\)/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent(/Out of stock, not checked recently/);
    await user.click(toggle);
    const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(list).toBeVisible();
    expect(list).toHaveTextContent(/\$19\.99.*Not checked in the last 24 hours/);
    expect(list).toHaveTextContent(/\$25\.00.*Out of stock/);
    expect(list).not.toHaveTextContent(/Lowest/);
  });

  it("shows how many stores have each condition in stock", async () => {
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    expect(screen.getByRole("radio", { name: /Near Mint 3 stores in stock/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Moderately Played No current offer/ })).toBeInTheDocument();
  });

  it("claims a delivered price only for a DELIVERED-basis group", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    await user.click(screen.getByRole("radio", { name: /Lightly Played/ }));
    const panel = await screen.findByRole("region", { name: /Lowest delivered price · Lightly Played/ });
    expect(within(panel).getByText("$43.25")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: /Lightly Played/ });
    expect(within(table).getByRole("columnheader", { name: "Delivered price" })).toBeInTheDocument();
    expect(within(table).getByText("Lowest delivered")).toBeInTheDocument();
  });

  it("does not imply competition for single-retailer groups", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    await user.click(screen.getByRole("radio", { name: /Heavily Played/ }));
    const panel = await screen.findByRole("region", { name: /Lowest item price · Heavily Played/ });
    expect(panel).toHaveTextContent(/only one store has a current offer/);
    expect(screen.getByRole("heading", { name: /Store offers · Heavily Played/ })).toBeInTheDocument();
    const table = screen.getByRole("table", { name: /Heavily Played/ });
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
      path === "/api/cards/152168/offers" ? { data: makeOffersComparison([allStaleGroup()]) } : defaultHandler({ path, ...rest }),
    );
    const panel = await screen.findByRole("region", { name: /No current offer/ });
    expect(panel).not.toHaveTextContent("$");
    expect(screen.queryByRole("link", { name: /^Visit / })).not.toBeInTheDocument();
  });

  it("charts only observations compatible with the selected group, behind a disclosure", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await screen.findByRole("region", { name: /Lowest item price/ });
    const toggle = await screen.findByRole("button", { name: /Price history · Near Mint/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    fireEvent.click(await screen.findByText("View observations as a table"));
    const table = await screen.findByRole("table", { name: /Price observations/ });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    expect(table).not.toHaveTextContent("$1.00"); // DMG observation
    expect(table).not.toHaveTextContent("$0.50"); // other variant
    expect(screen.getByText(/Based on all 4 observations/)).toBeInTheDocument();
  });

  it("shows a limited-history state without a trend line when each store was checked once", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", call => {
      if (call.path === "/api/cards/152168/price-history") {
        const obs = makeHistory().filter(o => o.variantId === call.params.variantId && (o.listingId === "6002" || o.priceCents === 4800));
        return { data: { observations: obs }, pagination: { page: 1, limit: 100, total: obs.length, totalPages: 1 } };
      }
      return defaultHandler(call);
    });
    const toggle = await screen.findByRole("button", { name: /Price history · Near Mint.*Limited history/ });
    await user.click(toggle);
    const strip = screen.getByRole("list", { name: /Prices seen per store/ });
    expect(within(strip).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText(/never joined into one line/)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Date range" })).not.toBeInTheDocument();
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
