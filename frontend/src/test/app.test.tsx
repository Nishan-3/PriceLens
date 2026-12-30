import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ApiResult } from "../api/client";
import { ITEMS, SUMMARY, allStaleGroup, makeDetail, makeOffer, makeSuggestions } from "../api/fixtures";
import { SUGGEST_DEBOUNCE_MS } from "../components/SearchBox";
import { pricePositions } from "../pages/HomePage";
import { renderApp, type Call, type Handler } from "./render";

// jsdom 27+ drops the space between some elements in accessible names (" ?" below); journey.spec.ts checks the first two exactly.
const SEARCH = "/api/catalog/search";
const SUGGEST = "/api/catalog/suggestions";
const ITEM = "/api/catalog/items/152168";

const defaultHandler: Handler = ({ path, params }: Call): ApiResult<unknown> => {
  if (path === "/api/catalog/summary") return { data: SUMMARY };
  if (path === SUGGEST) return { data: makeSuggestions(String(params.q)) };
  if (path === SEARCH) return { data: ITEMS, pagination: { page: Number(params.page ?? 1), limit: 24, total: 60, totalPages: 3 } };
  if (path === ITEM) return { data: makeDetail() };
  throw new ApiError("http", 404, "Not found");
};

afterEach(() => vi.unstubAllEnvs());

describe("hosted beta build", () => {
  it("shows the beta notice, and an illustration where there is no photo", async () => {
    vi.stubEnv("VITE_BETA", "true");
    renderApp("/search", defaultHandler);
    expect(await screen.findByRole("complementary", { name: "Beta notice" })).toBeInTheDocument();
    expect((await screen.findAllByRole("article")).length).toBeGreaterThan(0);
    for (const card of screen.getAllByRole("article")) {
      expect(card.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
      expect(card.querySelector("img")).toBeNull();
    }
    expect(screen.getByText(/Pictures are PriceLens illustrations, not photos/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "licenses" })).toHaveAttribute("href", "/licenses.txt");
  });

  const HOSTED = { ...SUMMARY, products: 131000, priced: 1081, multiStoreCards: 0, shelves: [], shop: {
    games: [{ domain: "TCG", game: "POKEMON", priced: 37 }, { domain: "TCG", game: "UNKNOWN", priced: 5 }], conditions: ["NM", "UNKNOWN", "PSA"],
    premium: [{ ...ITEMS[0]!, id: "s21", name: "Premium Pick" }], singles: [{ ...ITEMS[0]!, id: "s22", name: "Single Pick" }], sealed: [{ ...ITEMS[3]!, id: "s23", name: "Sealed Pick" }], budget: [{ ...ITEMS[0]!, id: "s24", name: "Budget Pick" }],
  } };
  const hosted: Handler = call => (call.path === "/api/catalog/summary" ? { data: HOSTED } : defaultHandler(call));

  it("browses products with prices first, and the full catalog one click away", async () => {
    vi.stubEnv("VITE_BETA", "true");
    const user = userEvent.setup();
    const { router, calls } = renderApp("/search?category=SINGLE", hosted);
    const views = await screen.findByRole("navigation", { name: "What to show" });
    expect(within(views).getByRole("link", { name: "With prices" })).toHaveAttribute("aria-current", "true");
    expect(calls.find(c => c.path === SEARCH)!.params).toEqual({ category: "SINGLE", minStores: 1, page: 1, limit: 24 });
    await user.click(within(views).getByRole("link", { name: "Full catalog" }));
    await waitFor(() => expect(router.state.location.search).toBe("?category=SINGLE&view=all"));
    await waitFor(() => expect(calls.filter(c => c.path === SEARCH).at(-1)!.params).toEqual({ category: "SINGLE", page: 1, limit: 24 }));
  });

  it("searches the full catalog, so a card without a price is found", async () => {
    vi.stubEnv("VITE_BETA", "true");
    const { calls } = renderApp("/search?q=black+lotus", hosted);
    await screen.findAllByRole("article");
    expect(calls.find(c => c.path === SEARCH)!.params).toEqual({ q: "black lotus", page: 1, limit: 24 });
  });

  it("says when none of the results has a price, and leaves out a stock filter that finds nothing", async () => {
    vi.stubEnv("VITE_BETA", "true");
    renderApp("/search?q=lotus", call => {
      if (call.path === SEARCH) return { data: [ITEMS[2]], pagination: { page: 1, limit: 24, total: 1, totalPages: 1 } };
      return call.path === "/api/catalog/summary" ? { data: { ...HOSTED, inStock: [] } } : hosted(call);
    });
    expect(await screen.findByText("No store prices for these yet")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("switch", { name: "In stock today" })).not.toBeInTheDocument());
  });

  it("shows a permitted picture whole, with its credit and notice, and an illustration when it fails", async () => {
    vi.stubEnv("VITE_BETA", "true");
    const at = (w: number, h: number) => ({ url: `https://cards.scryfall.io/${w}/x.webp`, width: w, height: h });
    const image = { source: "scryfall", sizes: [at(146, 204), at(488, 680), at(672, 936)], credit: "Card image from Scryfall." };
    const { container } = renderApp("/search?q=lotus", call => {
      if (call.path === SEARCH) return { data: [{ ...ITEMS[2]!, image }], pagination: { page: 1, limit: 24, total: 1, totalPages: 1 } };
      return call.path === "/api/catalog/summary" ? { data: { ...HOSTED, imageNotices: ["Unofficial Fan Content."] } } : hosted(call);
    });
    const tile = await screen.findByRole("article");
    const img = tile.querySelector("img")!;
    expect(img).toHaveAttribute("srcset", expect.stringContaining("https://cards.scryfall.io/146/x.webp 146w"));
    expect(img).toHaveAttribute("loading", "eager");
    expect(await screen.findByText(/Unofficial Fan Content\./)).toBeInTheDocument();
    fireEvent.error(img);
    expect(container.querySelector("article img")).toBeNull();
    expect(container.querySelector("article svg")).not.toBeNull();
  });

  it("offers the full catalog when no store has a price", async () => {
    vi.stubEnv("VITE_BETA", "true");
    renderApp("/search?set=alpha", call => (call.path === SEARCH ? { data: [], pagination: { page: 1, limit: 24, total: 0, totalPages: 0 } } : hosted(call)));
    expect(await screen.findByRole("link", { name: "Search the full catalog" })).toHaveAttribute("href", "/search?set=alpha&view=all");
  });

  it("lists only conditions that exist, and filters by printing", async () => {
    vi.stubEnv("VITE_BETA", "true");
    const user = userEvent.setup();
    const { calls } = renderApp("/search?view=all", hosted);
    const sidebar = await screen.findByRole("complementary", { name: "Filters" });
    await waitFor(() => expect(within(sidebar).getByRole("option", { name: /Pokémon ?\(30,000\)/ })).toBeInTheDocument());
    await user.click(within(sidebar).getByRole("button", { name: /Condition/ }));
    expect(within(sidebar).getByRole("radio", { name: "Not stated" })).toBeInTheDocument();
    expect(within(sidebar).queryByRole("radio", { name: "Damaged" })).not.toBeInTheDocument();
    await user.click(within(sidebar).getByRole("button", { name: /Printing/ }));
    await user.click(within(sidebar).getByRole("radio", { name: "Borderless" }));
    await waitFor(() => expect(calls.some(c => c.path === SEARCH && c.params.printing === "BORDERLESS")).toBe(true));
    expect(screen.getByRole("button", { name: "Remove filter Borderless" })).toBeInTheDocument();
  });

  it("fills the homepage with products that have prices and counts games by them", async () => {
    vi.stubEnv("VITE_BETA", "true");
    // Stores that share no product: nothing on the page may speak of comparing.
    renderApp("/", call => (call.path === "/api/catalog/summary" ? { data: { ...HOSTED, multiStoreCards: 0, comparableCards: 0, shelves: [] } } : hosted(call)));
    for (const [title, name] of [["Singles", "Single Pick"], ["Sealed products", "Sealed Pick"], ["Premium collectibles", "Premium Pick"], ["$5 and under", "Budget Pick"]]) {
      expect((await screen.findByRole("heading", { name: title })).closest("section")).toHaveTextContent(name!);
    }
    const games = screen.getByRole("heading", { name: "Shop by game" }).closest("section")!;
    expect(within(games).getByRole("link", { name: /^Pokémon ?37 with prices/ })).toBeInTheDocument();
    expect(within(games).queryByRole("link", { name: /Magic/ })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/compare|popular/i);
  });
});

describe("while the API is starting", () => {
  const old = new Date(Date.now() - 30 * 3_600_000).toISOString();
  const saved: Record<string, unknown> = {
    home: { ...SUMMARY, builtAt: old, inStock: [{ ...ITEMS[0], price: { cents: 1450, currency: "USD", observedAt: old, isCurrent: true, inStockStores: 1 } }] },
    cards: { games: ["MTG"], words: ["Alpha", "LEA", "Rare"], id: [1000000005], name: ["Black Lotus"], number: ["232"], game: [0], set: [0], code: [1], rarity: [2], artwork: [-1], note: [-1], year: [1993], promo: [0], sealed: [0] },
    prices: { builtAt: old, products: [] },
  };
  const useSavedFiles = () => {
    vi.stubEnv("VITE_BETA", "true");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const name = /^\/saved\/(\w+)\.json$/.exec(url)?.[1];
      return name ? new Response(JSON.stringify(saved[name]), { headers: { "content-type": "application/json" } }) : new Response("", { status: 503 });
    }));
  };
  afterEach(() => vi.unstubAllGlobals());

  it("answers a search from the saved copy, says so, then shows the live answer", async () => {
    useSavedFiles();
    let wake = () => {};
    const started = new Promise<void>(done => { wake = done; });
    renderApp("/search?q=black+lotus", async call => { await started; return defaultHandler(call); });
    expect(await screen.findByRole("article", {}, { timeout: 4000 })).toHaveTextContent(/Black Lotus.*Alpha · 232.*No price yet/);
    expect(screen.getByRole("complementary", { name: "Beta notice" })).toHaveTextContent(/live server is starting, so this page shows a copy saved/);
    wake();
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(ITEMS.length));
    await waitFor(() => expect(screen.getByRole("complementary", { name: "Beta notice" })).not.toHaveTextContent(/live server is starting/));
  });
});

describe("global navigation", () => {
  it("links to singles, sealed products and sports on every page", async () => {
    for (const url of ["/", "/search?q=lapras", "/cards/152168"]) {
      const { unmount } = renderApp(url, defaultHandler);
      const nav = await screen.findByRole("navigation", { name: "Browse" });
      const href = (name: string) => within(nav).getByRole("link", { name }).getAttribute("href");
      expect(href("Singles")).toBe("/search?category=SINGLE");
      expect(href("Sports")).toBe("/search?domain=SPORTS");
      expect(href("Sealed")).toBe("/search?category=SEALED");
      expect(within(screen.getByRole("banner")).getByRole("link", { name: "PriceLens home" })).toHaveAttribute("href", "/");
      unmount();
    }
  });

  it("marks domain and Sealed independently as active", async () => {
    renderApp("/search?domain=SPORTS&category=SEALED", defaultHandler);
    const nav = await screen.findByRole("navigation", { name: "Browse" });
    expect(within(nav).getByRole("link", { name: "Sports" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Sealed" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Singles" })).not.toHaveAttribute("aria-current");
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

describe("homepage", () => {
  it("states the catalog size and store count from the API", async () => {
    renderApp("/", defaultHandler);
    expect(await screen.findByText("1,234,567 products with prices from 123 stores")).toBeInTheDocument();
  });

  it("counts only products with a price when most have none", async () => {
    renderApp("/", call => (call.path === "/api/catalog/summary" ? { data: { ...SUMMARY, priced: 1021 } } : defaultHandler(call)));
    expect(await screen.findByText("1,021 products with prices from 123 stores")).toBeInTheDocument();
    // Every game stays reachable, even "other cards".
    expect(within(screen.getByRole("navigation", { name: "More games and sports" })).getByRole("link", { name: "Other cards" })).toBeInTheDocument();
  });

  it("links each game to its cards and keeps unsorted cards last", async () => {
    renderApp("/", defaultHandler);
    const section = (await screen.findByRole("heading", { name: "Shop by game" })).closest("section")!;
    expect(await within(section).findByRole("link", { name: /^Pokémon ?30,000/ })).toHaveAttribute("href", "/search?game=POKEMON");
    const more = within(section).getByRole("navigation", { name: "More games and sports" });
    expect(within(more).getByRole("link", { name: "Other cards" })).toHaveAttribute("href", "/search?domain=TCG&game=UNKNOWN");
    expect(more).not.toHaveTextContent(/Pokémon/);
  });

  it("shows shelves from the API", async () => {
    renderApp("/", defaultHandler);
    const widely = (await screen.findByRole("heading", { name: "Widely stocked" })).closest("section")!;
    expect(widely).toHaveTextContent(/Pikachu.*Sol Ring.*Lapras/);
    expect(screen.getByRole("heading", { name: "In stock today" }).closest("section")).toHaveTextContent("Snorlax");
  });

  it("compares one product across stores, with a dot for each", async () => {
    const compare = [{ item: { ...ITEMS[0]!, id: "9" }, condition: "NM", prices: [1000, 1500, 4000], cheapestStore: "Dapper Games", observedAt: new Date().toISOString() }];
    renderApp("/", call => (call.path === "/api/catalog/summary" ? { data: { ...SUMMARY, compare } } : defaultHandler(call)));
    const section = (await screen.findByRole("heading", { name: "Compare prices" })).closest("section")!;
    const row = within(section).getByRole("link", { name: /Lapras/ });
    expect(row).toHaveAttribute("href", "/cards/9");
    expect(row).toHaveTextContent(/Near mint.*3 stores, \$10\.00 to \$40\.00.*\$10\.00.*Dapper Games/i);
    expect(row.querySelectorAll("i")).toHaveLength(3);
    expect(within(section).getByRole("link", { name: /See all/ })).toHaveAttribute("href", "/search?minStores=2");
    // The comparison replaces the row of widely stocked products.
    expect(screen.queryByRole("heading", { name: "Widely stocked" })).not.toBeInTheDocument();
  });

  it("shows how far apart the prices are in the largest gaps", async () => {
    const spreads = [{ item: { ...ITEMS[0]!, id: "9" }, condition: "NM", prices: [1000, 1500, 2400], cheapestStore: "Dapper Games", observedAt: "2026-12-18T12:00:00Z" }];
    renderApp("/", call => (call.path === "/api/catalog/summary" ? { data: { ...SUMMARY, spreads } } : defaultHandler(call)));
    const section = (await screen.findByRole("heading", { name: "Biggest price gaps" })).closest("section")!;
    expect(within(section).getByRole("link")).toHaveTextContent(/3 stores, \$10\.00 to \$24\.00, \$14\.00 apart.*Dapper Games, Dec 18/);
    expect(section).not.toHaveTextContent(/in stock at/i);
  });

  it("orders past prices by amount and marks the lowest one recorded", async () => {
    const group = allStaleGroup();
    group.offers = [];
    group.excludedOffers = [["a", 900, true], ["b", 700, false], ["c", 800, true]].map(([id, itemPriceCents, inStock]) => {
      const o = makeOffer({ itemPriceCents: itemPriceCents as number, inStock: inStock as boolean, hoursAgo: 90 });
      return { ...o, listingId: `x${id}`, retailer: { ...o.retailer, id: id as string, name: `Store ${id}` } };
    });
    renderApp("/cards/152168", call => (call.path === "/api/catalog/items/152168" ? { data: makeDetail([group]) } : defaultHandler(call)));
    const rows = within(await screen.findByRole("rowgroup", { name: "Past prices" })).getAllByRole("row").slice(1);
    expect(rows.map(r => within(r).getByRole("rowheader").textContent)).toEqual(["Store b", "Store c", "Store a"].map(s => expect.stringContaining(s)));
    expect(rows[0]).toHaveTextContent(/\$7\.00.*Lowest recorded.*Was sold out/);
    expect(rows[1]).not.toHaveTextContent(/Lowest/);
  });

  it("places prices by ratio, and equal prices together", () => {
    expect(pricePositions([100, 1000, 10000]).map(Math.round)).toEqual([0, 50, 100]);
    expect(pricePositions([500, 500])).toEqual([0, 0]);
    expect(pricePositions([5900, 5999])[1]).toBeLessThan(3);
  });

  it("leads with high-value products and never repeats them as in stock", async () => {
    renderApp("/", call =>
      call.path === "/api/catalog/summary" ? { data: { ...SUMMARY, inStock: [...SUMMARY.valuable, ...SUMMARY.inStock] } } : defaultHandler(call),
    );
    const picks = (await screen.findByRole("heading", { name: "Premium collectibles" })).closest("section")!;
    expect(picks).toHaveTextContent("Mewtwo Star");
    expect(within(picks).getByRole("link", { name: /See all/ })).toHaveAttribute("href", "/search?sort=price_desc");
    const stock = screen.getByRole("heading", { name: "In stock today" }).closest("section")!;
    expect(stock).toHaveTextContent("Snorlax");
    expect(stock).not.toHaveTextContent("Mewtwo Star");
  });

  describe("with a catalog that has no multi-store cards or photos", () => {
    const single: Handler = call =>
      call.path === "/api/catalog/summary"
        ? { data: { ...SUMMARY, products: 585, stores: 4, multiStoreCards: 0, comparableCards: 0, shelves: [] } }
        : defaultHandler(call);

    it("still lists the games and makes no comparison claim", async () => {
      renderApp("/", single);
      const section = (await screen.findByRole("heading", { name: "Shop by game" })).closest("section")!;
      expect(await within(section).findByRole("link", { name: /^Pokémon ?30,000/ })).toBeInTheDocument();
      expect(within(section).getByRole("link", { name: "Other cards" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Widely stocked" })).not.toBeInTheDocument();
      expect(document.title).not.toMatch(/compare/i);
      expect(document.body).not.toHaveTextContent(/compare/i);
    });

    it("offers a recommended order and hides multi-store controls", async () => {
      renderApp("/search", single);
      await waitFor(() => expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue("popular"));
      expect(await screen.findByRole("option", { name: "Recommended" })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "Most stores" })).not.toBeInTheDocument();
      expect(screen.queryByRole("switch", { name: "2 or more stores" })).not.toBeInTheDocument();
    });
  });

  it("keeps search working when the summary fails", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", call => {
      if (call.path === "/api/catalog/summary") throw new ApiError("http", 503, "down");
      return defaultHandler(call);
    });
    expect(await screen.findByText("Temporarily unavailable")).toBeInTheDocument();
    await user.type(screen.getByRole("combobox", { name: "Search trading cards" }), "pikachu{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe("?q=pikachu"));
  });
});

describe("search results", () => {
  it("keeps filters in the URL and sends exact backend parameters", async () => {
    const user = userEvent.setup();
    const { router, calls } = renderApp("/search?domain=TCG&page=2", defaultHandler);
    await screen.findByRole("heading", { name: "TCG cards" });
    // Nothing is hidden by default: no price floor, no stock or store-count filter.
    expect(calls.find(c => c.path === SEARCH)!.params).toEqual({ domain: "TCG", page: 2, limit: 24 });

    const sidebar = screen.getByRole("complementary", { name: "Filters" });
    await user.click(within(sidebar).getByRole("switch", { name: "In stock today" }));
    await waitFor(() => expect(router.state.location.search).toBe("?domain=TCG&inStock=true"));
    await user.click(within(sidebar).getByRole("switch", { name: "2 or more stores" }));
    await waitFor(() => expect(router.state.location.search).toBe("?domain=TCG&minStores=2&inStock=true"));
    await waitFor(() => expect(calls.some(c => c.path === SEARCH && c.params.minStores === 2 && c.params.inStock === true && c.params.page === 1)).toBe(true));

    // Less frequent filters start collapsed.
    const condition = within(sidebar).getByRole("button", { name: /Condition/ });
    expect(condition).toHaveAttribute("aria-expanded", "false");
    await user.click(condition);
    await user.click(within(sidebar).getByRole("radio", { name: "Near Mint" }));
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

  it("shows a current price as in stock and every other price dated, in the past tense", async () => {
    renderApp("/search?q=lapras", defaultHandler);
    const [current, past, none, , storeItem] = await screen.findAllByRole("article");
    expect(current).toHaveTextContent(/Fossil · 10\/62.*\$14\.50.*In stock.*4 stores/);
    expect(within(current!).getByRole("link")).toHaveAttribute("href", "/cards/152168");
    expect(past).toHaveTextContent(/\$0\.25.*Seen \w{3} \d+.*3 stores/);
    expect(past).not.toHaveTextContent(/in stock/i);
    expect(none).toHaveTextContent("No price yet");
    expect(none).not.toHaveTextContent("$");
    expect(storeItem).toHaveTextContent(/Baseball.*\$89\.99.*Dapper Games/);
    expect(within(storeItem!).getByRole("link")).toHaveAttribute("href", "/cards/s501");
    expect(screen.getByText(/Lowest in-stock price, any condition/)).toBeInTheDocument();
  });

  it("never presents a past or sold-out price as available, in results or in autocomplete", async () => {
    const at = (id: string, stock?: "IN" | "OUT" | "UNKNOWN") => ({ ...ITEMS[1]!, id, name: `Lapras ${id}`, price: { ...ITEMS[1]!.price!, stock } });
    const items = [at("11", "IN"), at("12", "OUT"), at("13", "UNKNOWN"), at("14")];
    const user = userEvent.setup();
    renderApp("/search?q=lapras", call => (call.path === SEARCH ? { data: items, pagination: { page: 1, limit: 24, total: 4, totalPages: 1 } } : defaultHandler(call)));
    const cards = await screen.findAllByRole("article");
    ["Was in stock", "Sold out", "Seen", "Seen"].forEach((words, i) => {
      expect(cards[i]).toHaveTextContent(new RegExp(`\\$0\\.25${words} \\w{3} \\d+`));
      expect(cards[i]!.textContent).not.toMatch(/In stock/);
    });
    await user.click(screen.getByRole("combobox", { name: "Search trading cards" }));
    expect(await screen.findByRole("option", { name: /Lapras 12.*Sold out/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /In stock/ })).not.toBeInTheDocument();
  });

  it("loads a page when its link is pointed at, and no page before that", async () => {
    const user = userEvent.setup();
    const { calls } = renderApp("/search?q=lapras", defaultHandler);
    const next = await screen.findByRole("link", { name: "Next" });
    expect(calls.some(c => c.path === SEARCH && Number(c.params.page) > 1)).toBe(false);
    await user.hover(next);
    await waitFor(() => expect(calls.filter(c => c.path === SEARCH && c.params.page === 2)).toHaveLength(1));
  });

  it("says when results are for a corrected spelling", async () => {
    renderApp("/search?q=lapars", call =>
      call.path === SEARCH ? { data: ITEMS, pagination: { page: 1, limit: 24, total: 60, totalPages: 3 }, corrected: "lapras" } : defaultHandler(call),
    );
    expect(await screen.findByRole("heading", { level: 1, name: /60 results for “lapras”/ })).toBeInTheDocument();
    expect(screen.getByText(/Nothing matched “lapars”/)).toBeInTheDocument();
  });

  it("offers recorded prices when nothing is in stock today", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/search?q=zzz&inStock=true", call =>
      call.path === SEARCH ? { data: [], pagination: { page: 1, limit: 24, total: 0, totalPages: 0 } } : defaultHandler(call),
    );
    await user.click(await screen.findByRole("button", { name: "Show all recorded prices" }));
    await waitFor(() => expect(router.state.location.search).toBe("?q=zzz"));
  });

  it("shows an error state and recovers on retry", async () => {
    const user = userEvent.setup();
    let fail = true;
    renderApp("/search?q=lapras", call => {
      if (call.path === SEARCH && fail) throw new ApiError("http", 503, "Database unavailable");
      return defaultHandler(call);
    });
    expect(await screen.findByText("Temporarily unavailable")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("article")).not.toHaveLength(0);
  });

  it("explains rate limiting using Retry-After", async () => {
    renderApp("/search?q=lapras", call => {
      if (call.path === SEARCH) throw new ApiError("http", 429, "Too many", 42);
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
      if (call.path !== SUGGEST) return defaultHandler(call);
      return new Promise(resolve => pending.set(String(call.params.q), resolve));
    });
    const box = await screen.findByRole("combobox", { name: "Search trading cards" });
    await user.type(box, "char");
    await waitFor(() => expect(pending.has("char")).toBe(true));
    await user.type(box, "zard");
    await waitFor(() => expect(pending.has("charzard")).toBe(true));

    const first = calls.find(c => c.path === SUGGEST && c.params.q === "char")!;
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
    // The first option is the name suggestion; matching cards follow it.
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
      if (call.path === SUGGEST) throw new ApiError("http", 500, "boom");
      return defaultHandler(call);
    });
    const box = await screen.findByRole("combobox", { name: "Search trading cards" });
    await user.type(box, "lapras");
    expect(await screen.findByText(/Suggestions aren't loading right now/, {}, { timeout: SUGGEST_DEBOUNCE_MS + 1500 })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.search).toBe("?q=lapras"));
  });
});

describe("card page", () => {
  const table = (label = "Near Mint") => screen.findByRole("table", { name: new RegExp(`Store prices, .*${label}`) });
  const rowsIn = (t: HTMLElement, name: string) => within(within(t).getByRole("rowgroup", { name })).getAllByRole("row");

  it("compares current offers by price with shipping, availability, check date and store link", async () => {
    renderApp("/cards/152168", defaultHandler);
    const t = await table();
    expect(within(t).getAllByRole("columnheader").map(h => h.textContent)).toEqual(["Store", "Price", "Shipping", "Availability", "Last seen", "Link"]);
    const rows = rowsIn(t, "Current offers");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/Dapper Games.*\$48\.00.*Lowest price.*At checkout.*In stock.*ago/);
    // Unknown shipping is never "free"; exact $0 is; estimated is labelled.
    expect(rows[1]).toHaveTextContent("Free shipping");
    expect(rows[2]).toHaveTextContent("Est. +$4.99 shipping");
    const link = within(rows[0]!).getByRole("link", { name: /^Visit store ?Dapper Games/ });
    expect(link).toHaveAttribute("href", expect.stringMatching(/^https:/));
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/at 3 stores/)).toHaveTextContent("In stock at 3 stores");
    expect(screen.queryByText(/price history/i)).not.toBeInTheDocument();
  });

  it("lists older records under past prices, never as in stock or lowest", async () => {
    renderApp("/cards/152168", defaultHandler);
    const past = rowsIn(await table(), "Past prices").slice(1);
    expect(past).toHaveLength(2);
    expect(past[0]).toHaveTextContent(/\$19\.99.*Was in stock/);
    expect(past[1]).toHaveTextContent(/\$25\.00.*Sold out/);
    for (const row of past) expect(row).not.toHaveTextContent(/Lowest|In stock/);
  });

  it("dates the headline when a condition has only past prices", async () => {
    renderApp("/cards/152168", call => (call.path === ITEM ? { data: makeDetail([allStaleGroup()]) } : defaultHandler(call)));
    const t = await table("Moderately Played");
    expect(within(t).queryByRole("rowgroup", { name: "Current offers" })).not.toBeInTheDocument();
    expect(screen.getAllByText(/(Was in stock|Sold out|Seen) \w{3} \d+$/)[0]).toBeInTheDocument();
    expect(screen.queryByText("In stock")).not.toBeInTheDocument();
  });

  it("shows the recorded price range, the difference and the dates", async () => {
    const recorded = { stores: 3, currentStores: 0, lowestCents: 450, highestCents: 900, spreadCents: 450, spreadPercent: 100, oldestAt: "2026-10-03T12:00:00Z", newestAt: "2026-12-20T12:00:00Z" };
    const group = { ...allStaleGroup(), recorded };
    group.excludedOffers = group.excludedOffers.map((o, i) => (i === 0 ? { ...o, language: null } : o));
    renderApp("/cards/152168", call => (call.path === ITEM ? { data: makeDetail([group]) } : defaultHandler(call)));
    const line = await screen.findByText(/^Recorded at 3 stores from/);
    expect(line).toHaveTextContent(/\$4\.50 to \$9\.00, a difference of \$4\.50\. Seen Oct 3.* to Dec 20.*none in stock in the last 24 hours/);
    expect(screen.getByText("Language not stated")).toBeInTheDocument();
  });

  it("claims a delivered price only for a DELIVERED-basis group", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await table();
    await user.click(screen.getByRole("radio", { name: /Lightly Played/ }));
    const rows = rowsIn(await table("Lightly Played"), "Current offers");
    expect(rows[0]).toHaveTextContent(/\$43\.25.*Lowest delivered.*Included \(free shipping\)/);
    expect(rows[1]).toHaveTextContent(/\$44\.99/);
  });

  it("does not imply competition for a single store", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    await table();
    await user.click(screen.getByRole("radio", { name: /Heavily Played/ }));
    const t = await table("Heavily Played");
    expect(screen.getByRole("heading", { name: /^1 store/ })).toBeInTheDocument();
    expect(t).not.toHaveTextContent(/Lowest/);
    // Two listings from the same store are one row at its lowest price.
    expect(rowsIn(t, "Current offers")).toHaveLength(1);
    expect(t).toHaveTextContent(/\$29\.00/);
    expect(t).toHaveTextContent("1 more listing from this price");
  });

  it("keeps printings separate: the Japanese graded printing shows only its own offers", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", defaultHandler);
    expect(await table()).not.toHaveTextContent("$9.99");
    const printing = screen.getByRole("combobox", { name: "Printing" });
    await user.selectOptions(printing, within(printing).getByRole("option", { name: /Japanese/ }));
    const t = await table("PSA 10");
    expect(t).toHaveTextContent("$9.99");
    expect(t).not.toHaveTextContent("$48.00");
  });

  it("says so when no store lists the card", async () => {
    renderApp("/cards/152168", call => (call.path === ITEM ? { data: makeDetail([], { price: null, storeCount: 0 }) } : defaultHandler(call)));
    expect(await screen.findByText("No store price yet")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Visit store/ })).not.toBeInTheDocument();
  });

  it("opens a larger view of the card image", async () => {
    const user = userEvent.setup();
    renderApp("/cards/152168", call =>
      call.path === ITEM ? { data: makeDetail(undefined, { imageUrl: "https://images.example.com/lapras.jpg" }) } : defaultHandler(call),
    );
    await user.click(await screen.findByRole("button", { name: /Enlarge image/ }));
    expect(screen.getByRole("button", { name: /^Close ?image$/ })).toBeInTheDocument();
  });

  it("renders a 404 state for unknown items and rejects malformed ids without a request", async () => {
    const { unmount } = renderApp("/cards/s999", defaultHandler);
    expect(await screen.findByText("Not found")).toBeInTheDocument();
    unmount();
    const { calls } = renderApp("/cards/abc", defaultHandler);
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(calls.some(c => c.path.startsWith("/api/catalog/items"))).toBe(false);
  });
});
