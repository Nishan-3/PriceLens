import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { SearchBar } from "../components/SearchBar";
import { Layout } from "../components/Layout";
import { SearchPage } from "../pages/SearchPage";
import * as apiClient from "../lib/apiClient";
import { mockCardSummary, mockCatalogStats } from "./fixtures";

function renderSearchBar(onSubmitSearch = vi.fn()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    onSubmitSearch,
    ...render(
      <QueryClientProvider client={queryClient}>
        <div data-testid="outside">Outside</div>
        <SearchBar
          inputId="test-search"
          onSubmitSearch={onSubmitSearch}
          showSubmitButton
          submitButtonLabel="Search"
        />
      </QueryClientProvider>,
    ),
  };
}

const charSuggestions = [
  {
    text: "Charizard",
    normalizedText: "charizard",
    sampleProductId: "1",
    collectibleDomain: "TCG" as const,
    game: "POKEMON",
    itemCount: 12,
    matchType: "PREFIX" as const,
    similarity: 1,
  },
  {
    text: "Charmander",
    normalizedText: "charmander",
    sampleProductId: "2",
    collectibleDomain: "TCG" as const,
    game: "POKEMON",
    itemCount: 11,
    matchType: "PREFIX" as const,
    similarity: 1,
  },
  {
    text: "Charmeleon",
    normalizedText: "charmeleon",
    sampleProductId: "3",
    collectibleDomain: "TCG" as const,
    game: "POKEMON",
    itemCount: 9,
    matchType: "PREFIX" as const,
    similarity: 1,
  },
];

describe("SearchBar autocomplete and keyboard navigation", () => {
  it("does not request suggestions for fewer than 2 characters and debounces >= 2 characters", async () => {
    const sugSpy = vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "ch",
      normalizedQuery: "ch",
      didYouMean: null,
      suggestions: [charSuggestions[0]!],
    });

    const user = userEvent.setup();
    renderSearchBar();
    const input = screen.getByRole("combobox");

    await user.type(input, "c");
    await new Promise(r => setTimeout(r, 320));
    expect(sugSpy).not.toHaveBeenCalled();

    await user.type(input, "h");
    await waitFor(() => {
      expect(sugSpy).toHaveBeenCalledWith(
        expect.objectContaining({ q: "ch", limit: 8 }),
        expect.any(AbortSignal),
      );
    });
    expect(await screen.findByText("Charizard")).toBeInTheDocument();
  });

  it("displays 'Did you mean?' for typo queries and executes search on click", async () => {
    vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "charizad",
      normalizedQuery: "charizad",
      didYouMean: "Charizard",
      suggestions: [
        {
          ...charSuggestions[0]!,
          matchType: "FUZZY",
          similarity: 0.5833,
        },
      ],
    });

    const user = userEvent.setup();
    const { onSubmitSearch } = renderSearchBar();
    const input = screen.getByRole("combobox");

    await user.type(input, "charizad");
    expect(await screen.findByText(/Did you mean/i)).toBeInTheDocument();

    const didYouMeanBtn = screen.getByRole("button", { name: "Charizard" });
    await user.click(didYouMeanBtn);

    expect(onSubmitSearch).toHaveBeenCalledTimes(1);
    expect(onSubmitSearch).toHaveBeenCalledWith("Charizard");
  });

  it("ArrowDown followed by Enter selects the first suggestion without duplicate submission", async () => {
    vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "char",
      normalizedQuery: "char",
      didYouMean: null,
      suggestions: charSuggestions,
    });

    const user = userEvent.setup();
    const { onSubmitSearch } = renderSearchBar();
    const input = screen.getByRole("combobox");

    await user.type(input, "char");
    expect(await screen.findByText("Charizard")).toBeInTheDocument();

    await user.keyboard("{ArrowDown}");
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", options[0]!.id);

    await user.keyboard("{Enter}");
    expect(onSubmitSearch).toHaveBeenCalledTimes(1);
    expect(onSubmitSearch).toHaveBeenCalledWith("Charizard");
    expect(input).toHaveValue("Charizard");
    expect(input).toHaveFocus();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("multiple ArrowDown presses followed by Enter selects the highlighted suggestion", async () => {
    vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "char",
      normalizedQuery: "char",
      didYouMean: null,
      suggestions: charSuggestions,
    });

    const user = userEvent.setup();
    const { onSubmitSearch } = renderSearchBar();
    const input = screen.getByRole("combobox");

    await user.type(input, "char");
    expect(await screen.findByText("Charmeleon")).toBeInTheDocument();

    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
    expect(onSubmitSearch).toHaveBeenCalledTimes(1);
    expect(onSubmitSearch).toHaveBeenCalledWith("Charmeleon");
  });

  it("supports ArrowUp navigation and wrapping", async () => {
    vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "char",
      normalizedQuery: "char",
      didYouMean: null,
      suggestions: charSuggestions,
    });

    const user = userEvent.setup();
    const { onSubmitSearch } = renderSearchBar();
    const input = screen.getByRole("combobox");

    await user.type(input, "char");
    expect(await screen.findByText("Charmeleon")).toBeInTheDocument();

    // ArrowUp from -1 wraps to last item (Charmeleon), then up to Charmander
    await user.keyboard("{ArrowUp}");
    expect(screen.getAllByRole("option")[2]).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowUp}{Enter}");
    expect(onSubmitSearch).toHaveBeenCalledTimes(1);
    expect(onSubmitSearch).toHaveBeenCalledWith("Charmander");
  });

  it("Enter without an active suggestion submits the typed query", async () => {
    vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "sol ring",
      normalizedQuery: "sol ring",
      didYouMean: null,
      suggestions: [],
    });

    const user = userEvent.setup();
    const { onSubmitSearch } = renderSearchBar();
    const input = screen.getByRole("combobox");

    await user.type(input, "  sol   ring  ");
    await user.keyboard("{Enter}");
    expect(onSubmitSearch).toHaveBeenCalledTimes(1);
    expect(onSubmitSearch).toHaveBeenCalledWith("sol ring");
  });

  it("Escape dismisses suggestions while preserving focus, and outside click closes dropdown", async () => {
    vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "char",
      normalizedQuery: "char",
      didYouMean: null,
      suggestions: charSuggestions,
    });

    const user = userEvent.setup();
    renderSearchBar();
    const input = screen.getByRole("combobox");

    await user.type(input, "char");
    expect(await screen.findByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveFocus();

    // Re-open with ArrowDown (immediately highlights first suggestion), then close on outside click
    await user.keyboard("{ArrowDown}");
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");

    await user.click(screen.getByTestId("outside"));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("SearchPage does not revert keyboard-selected suggestion back to stale debounced query", async () => {
    vi.spyOn(apiClient, "fetchCardStats").mockResolvedValue(mockCatalogStats);
    const searchSpy = vi.spyOn(apiClient, "searchCards").mockResolvedValue({
      cards: [mockCardSummary],
      pagination: { page: 1, limit: 24, total: 1, totalPages: 1 },
    });
    vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "char",
      normalizedQuery: "char",
      didYouMean: null,
      suggestions: charSuggestions,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/search"]}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/search" element={<SearchPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const toolbarInput = await screen.findByPlaceholderText(/Filter by card name/i);
    await user.type(toolbarInput, "char");
    expect(await screen.findByText("Charizard")).toBeInTheDocument();

    // Wait for SearchPage 300ms debounce to sync q=char, then select Charizard via keyboard
    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ q: "char" }),
        expect.any(AbortSignal),
      );
    });

    await user.keyboard("{ArrowDown}{Enter}");
    expect(toolbarInput).toHaveValue("Charizard");

    await waitFor(() => {
      expect(searchSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "Charizard" }),
        expect.any(AbortSignal),
      );
    });

    // Ensure stale debounced value does not overwrite back to "char"
    await new Promise(r => setTimeout(r, 360));
    expect(toolbarInput).toHaveValue("Charizard");
  });
});
