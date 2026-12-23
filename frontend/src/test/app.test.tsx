import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ApiResult } from "../api/client";
import {
  CARDS,
  STATS,
  allStaleGroup,
  hpSingleRetailerGroup,
  japaneseGradedGroup,
  lpDeliveredGroup,
  makeCard,
  makeCardDetail,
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
    // Real card images, with the cards shown named for the curious.
    await waitFor(() => expect(pokemon).toHaveAttribute("title", expect.stringMatching(/^Shown: Lapras/)));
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
    await waitFor(() => expect(document.querySelectorAll('a[title^="Shown: Lapras"]')).toHaveLength(4)); // all but the stalled MTG tile
    const box = screen.getByRole("combobox", { name: "Search trading cards" });
    await user.type(box, "pikachu{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe("?q=pikachu"));
  });
});

describe("hosted beta mode", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("says it is a beta and shows only games the catalog has", async () => {
    vi.stubEnv("VITE_BETA", "true");
    renderApp("/", call =>
      call.path === "/api/cards/stats"
        ? { data: { ...STATS, totalItems: 21, activeListings: 21, stockedRetailers: 2, domains: [{ domain: "TCG", itemCount: 21 }], games: [{ domain: "TCG", game: "UNION_ARENA", itemCount: 5 }] } }
        : defaultHandler(call),
    );
    expect(screen.getByRole("complementary", { name: "Beta notice" })).toHaveTextContent("Confirm the price at the store");
    const tiles = screen.getByRole("heading", { name: "Browse by game" }).closest("section")!;
    expect(await within(tiles).findByRole("link", { name: /^Union Arena 5 products$/ })).toHaveAttribute("href", "/search?domain=TCG&game=UNION_ARENA");
    expect(screen.queryByRole("link", { name: /^Yu-Gi-Oh/ })).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Premium picks" })).toBeInTheDocument();
    expect(screen.getByText(/21 products/)).toHaveTextContent("21 products · 21 offers · 2 stores");
    // Sports has nothing, so the menu does not offer it.
    expect(within(screen.getByRole("navigation", { name: "Browse" })).queryByRole("link", { name: "Sports" })).not.toBeInTheDocument();
  });

  it("shows store comparisons only when two stores really sell the same card", async () => {
    vi.stubEnv("VITE_BETA", "true");
    const shelf = (retailerCount: number) => (call: Parameters<typeof defaultHandler>[0]) =>
      call.path === "/api/cards"
        ? { data: [makeCard({ retailerCount })], pagination: { page: 1, limit: 12, total: 1, totalPages: 1 } }
        : defaultHandler(call);
    const { unmount } = renderApp("/", shelf(1));
    await screen.findByRole("heading", { name: "Premium picks" });
    await screen.findAllByRole("article");
    expect(screen.queryByRole("heading", { name: "Compare stores" })).not.toBeInTheDocument();
    unmount();
    renderApp("/", shelf(2));
    expect(await screen.findByRole("heading", { name: "Compare stores" })).toBeInTheDocument();
  });

  it("explains an empty shelf by age instead of claiming cards are out of stock", async () => {
    vi.stubEnv("VITE_BETA", "true");
    renderApp("/", call =>
      call.path === "/api/cards"
        ? { data: [], pagination: { page: 1, limit: 12, total: 0, totalPages: 0 } }
        : defaultHandler(call),
    );
    expect(await screen.findByText(/No price has been recorded in the last 24 hours/)).toBeInTheDocument();
  });

  it("shows no beta notice in a normal build", async () => {
    renderApp("/", defaultHandler);
    await screen.findByRole("heading", { name: "Pokémon singles under $30" });
    expect(screen.queryByRole("complementary", { name: "Beta notice" })).not.toBeInTheDocument();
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

  it("offers the rarities the catalog records, and none when it records none", async () => {
    const user = userEvent.setup();
    const withRarities = (rarities: { rarity: string; itemCount: number }[]) => (call: Parameters<typeof defaultHandler>[0]) =>
      call.path === "/api/cards/stats" ? { data: { ...STATS, rarities } } : defaultHandler(call);
    const { router, calls, unmount } = renderApp("/search", withRarities([{ rarity: "Secret Rare", itemCount: 3 }]));
    await user.selectOptions(await screen.findByRole("combobox", { name: "Rarity" }), "Secret Rare");
    await waitFor(() => expect(router.state.location.search).toBe("?rarity=Secret+Rare"));
    expect(calls.some(c => c.path === "/api/cards" && c.params.rarity === "Secret Rare")).toBe(true);
    unmount();
    renderApp("/search", withRarities([]));
    await screen.findAllByRole("article");
    expect(screen.queryByRole("combobox", { name: "Rarity" })).not.toBeInTheDocument();
  });

  it("labels the starting price as any-condition item price, never as Near Mint", async () => {
    renderApp("/search?q=lapras", defaultHandler);
    const card = (await screen.findAllByRole("article"))[0]!;
    expect(within(card).getByText(/\$14\.50/)).toBeInTheDocument();
    // Stated once for the whole grid instead of repeated on every card…
    expect(await screen.findByText(/lowest price in any condition/)).toBeInTheDocument();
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
  const offerList = () => screen.findByRole("list", { name: /Store offers, Near Mint/ });

  it("ranks fresh eligible offers on item price and shows each price and visit action once", async () => {
    renderApp("/cards/152168", defaultHandler);
    const list = await offerList();
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/Dapper Games.*\$48\.00.*Lowest price/);
    expect(rows[1]).toHaveTextContent(/\+\$3\.00/);
    // The cheaper stale ($19.99) offer is never shown as a current offer.
    expect(list).not.toHaveTextContent("$19.99");
    expect(list).not.toHaveTextContent(/cheapest|best deal|guarantee|save/i);
    // Unknown shipping is never "free"; exact $0 is; estimated is labelled.
    expect(rows[0]).toHaveTextContent("Shipping not listed");
    expect(rows[1]).toHaveTextContent("Free shipping");
    expect(rows[2]).toHaveTextContent("Est. +$4.99 shipping");
    expect(list).toHaveTextContent(/recorded/);
    // One visit action per offer, and only one price block on the page for each store.
    const visits = within(list).getAllByRole("link", { name: /^Visit store at/ });
    expect(visits).toHaveLength(3);
    expect(screen.getAllByRole("link", { name: /^Visit store at Dapper Games/ })).toHaveLength(1);
    expect(screen.getAllByText("$48.00")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: /3 stores in stock/ })).toBeInTheDocument();
  });

  it("collapses stale and unavailable offers and never ranks them", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await offerList();
    const toggle = screen.getByRole("button", { name: "2 unavailable offers" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(list).toBeVisible();
    expect(list).toHaveTextContent(/\$19\.99.*Not checked in the last 24 hours/);
    expect(list).toHaveTextContent(/\$25\.00.*Out of stock/);
    expect(list).not.toHaveTextContent(/Lowest/);
  });

  it("shows conditions with stock first and tucks the rest behind one control", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await offerList();
    expect(screen.getByRole("radio", { name: /Near Mint 3 stores/ })).toBeChecked();
    expect(screen.queryByRole("radio", { name: /Moderately Played/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "+1 without offers" }));
    expect(screen.getByRole("radio", { name: /Moderately Played No offers/ })).toBeInTheDocument();
  });

  it("claims a delivered price only for a DELIVERED-basis group", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await offerList();
    await user.click(screen.getByRole("radio", { name: /Lightly Played/ }));
    const list = await screen.findByRole("list", { name: /Store offers, Lightly Played/ });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(/\$43\.25.*Lowest delivered/);
    expect(rows[0]).toHaveTextContent(/Item \$43\.25 free shipping/);
    expect(rows[1]).toHaveTextContent(/\$44\.99/);
  });

  it("does not imply competition for single-retailer groups", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await offerList();
    await user.click(screen.getByRole("radio", { name: /Heavily Played/ }));
    const list = await screen.findByRole("list", { name: /Store offers, Heavily Played/ });
    expect(screen.getByRole("heading", { name: /1 store in stock/ })).toBeInTheDocument();
    expect(list).not.toHaveTextContent(/Lowest/);
    expect(list).toHaveTextContent("Item price");
    expect(list).toHaveTextContent("Below order minimum");
    expect(list).toHaveTextContent("Shipping not calculated");
  });

  it("keeps printings separate: switching to the Japanese graded printing shows only its group", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    expect(await offerList()).not.toHaveTextContent("$9.99");
    const printing = screen.getByRole("combobox", { name: "Printing" });
    const japanese = within(printing).getByRole("option", { name: /Japanese/ }) as HTMLOptionElement;
    await user.selectOptions(printing, japanese);
    const list = await screen.findByRole("list", { name: /Store offers, .*PSA 10/ });
    expect(list).toHaveTextContent("$9.99");
    expect(list).not.toHaveTextContent("$48.00");
  });

  it("shows no offer and no visit action when every offer in the group is stale", async () => {
    renderApp("/cards/152168", ({ path, ...rest }) =>
      path === "/api/cards/152168/offers" ? { data: makeOffersComparison([allStaleGroup()]) } : defaultHandler({ path, ...rest }),
    );
    expect(await screen.findByRole("heading", { name: /No prices checked in the last 24 hours/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Visit store/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1 older price" })).toBeInTheDocument();
  });

  it("opens a larger view of the card image", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", call =>
      call.path === "/api/cards/152168" ? { data: makeCardDetail({ imageUrl: "https://images.example.com/lapras.jpg" }) } : defaultHandler(call),
    );
    await user.click(await screen.findByRole("button", { name: /Enlarge image/ }));
    expect(screen.getByRole("button", { name: "Close image" })).toBeInTheDocument();
  });

  it("dates every price and has no price history", async () => {
    const { calls } = renderApp("/cards/152168", defaultHandler);
    const list = await offerList();
    for (const row of within(list).getAllByRole("listitem")) expect(row).toHaveTextContent(/recorded \w{3} \d{1,2}, \d{4}, \d{1,2}:\d{2}/);
    expect(screen.queryByText(/price history/i)).not.toBeInTheDocument();
    expect(calls.some(c => c.path.includes("price-history"))).toBe(false);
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
