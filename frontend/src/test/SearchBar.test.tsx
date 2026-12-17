import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SearchBar } from "../components/SearchBar";
import * as apiClient from "../lib/apiClient";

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

describe("SearchBar autocomplete and spelling correction", () => {
  it("does not request suggestions for fewer than 2 characters and debounces >= 2 characters", async () => {
    const sugSpy = vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "ch",
      normalizedQuery: "ch",
      didYouMean: null,
      suggestions: [
        {
          text: "Charizard",
          normalizedText: "charizard",
          sampleProductId: "1",
          collectibleDomain: "TCG",
          game: "POKEMON",
          itemCount: 12,
          matchType: "PREFIX",
          similarity: 1,
        },
      ],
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
          text: "Charizard",
          normalizedText: "charizard",
          sampleProductId: "1",
          collectibleDomain: "TCG",
          game: "POKEMON",
          itemCount: 12,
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

    expect(onSubmitSearch).toHaveBeenCalledWith("Charizard");
  });

  it("supports keyboard navigation (ArrowDown, Enter, Escape) and closes on outside click", async () => {
    vi.spyOn(apiClient, "fetchCardSuggestions").mockResolvedValue({
      query: "char",
      normalizedQuery: "char",
      didYouMean: null,
      suggestions: [
        {
          text: "Charizard",
          normalizedText: "charizard",
          sampleProductId: "1",
          collectibleDomain: "TCG",
          game: "POKEMON",
          itemCount: 12,
          matchType: "PREFIX",
          similarity: 1,
        },
        {
          text: "Charmander",
          normalizedText: "charmander",
          sampleProductId: "2",
          collectibleDomain: "TCG",
          game: "POKEMON",
          itemCount: 11,
          matchType: "PREFIX",
          similarity: 1,
        },
      ],
    });

    const user = userEvent.setup();
    const { onSubmitSearch } = renderSearchBar();
    const input = screen.getByRole("combobox");

    await user.type(input, "char");
    expect(await screen.findByText("Charmander")).toBeInTheDocument();

    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(onSubmitSearch).toHaveBeenCalledWith("Charmander");

    // Re-open, Escape closes
    await user.type(input, " ");
    await user.click(input);
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    // Outside click closes
    await user.keyboard("{ArrowDown}");
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    await user.click(screen.getByTestId("outside"));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("normalizes leading, trailing, and repeated whitespace on submit", async () => {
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
    expect(onSubmitSearch).toHaveBeenCalledWith("sol ring");
  });
});
