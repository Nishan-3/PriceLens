import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HomePage } from "../pages/HomePage";
import { SearchPage } from "../pages/SearchPage";
import { Layout } from "../components/Layout";
import * as apiClient from "../lib/apiClient";
import { mockCardSummary, mockCatalogStats } from "./fixtures";

function renderWithRouter(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<HomePage />} />
            <Route path="/search" element={<SearchPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("HomePage and SearchPage", () => {
  it("renders catalog statistics and navigates to /search on submit", async () => {
    vi.spyOn(apiClient, "fetchCardStats").mockResolvedValue(mockCatalogStats);
    vi.spyOn(apiClient, "searchCards").mockResolvedValue({
      cards: [mockCardSummary],
      pagination: { page: 1, limit: 24, total: 1, totalPages: 1 },
    });

    const user = userEvent.setup();
    renderWithRouter("/");

    expect(await screen.findByText("32,513")).toBeInTheDocument();
    expect(screen.getByText("78 / 142")).toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Search by card name, set, or number/i);
    await user.type(input, "Charizard");
    await user.keyboard("{Enter}");

    expect(await screen.findByText("Charizard ex")).toBeInTheDocument();
  });

  it("supports grid/list view toggle and server-side pagination", async () => {
    vi.spyOn(apiClient, "fetchCardStats").mockResolvedValue(mockCatalogStats);
    const searchSpy = vi.spyOn(apiClient, "searchCards").mockResolvedValue({
      cards: [mockCardSummary],
      pagination: { page: 1, limit: 24, total: 48, totalPages: 2 },
    });

    const user = userEvent.setup();
    renderWithRouter("/search?q=Charizard");

    expect(await screen.findByText("Charizard ex")).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Pagination" }),
    ).toHaveTextContent(/Page\s+1\s+of\s+2/i);

    await user.click(screen.getByRole("button", { name: /List view/i }));
    await user.click(screen.getByRole("button", { name: /Next/i }));

    await waitFor(() => {
      expect(searchSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "Charizard", page: 2 }),
        expect.any(AbortSignal),
      );
    });
  });

  it("renders empty and error states cleanly", async () => {
    vi.spyOn(apiClient, "fetchCardStats").mockResolvedValue(mockCatalogStats);
    vi.spyOn(apiClient, "searchCards").mockRejectedValueOnce(
      new Error("Backend unavailable"),
    );

    const user = userEvent.setup();
    renderWithRouter("/search?q=BlackLotus");

    expect(
      await screen.findByText(/Unable to load search results/i),
    ).toBeInTheDocument();

    vi.spyOn(apiClient, "searchCards").mockResolvedValueOnce({
      cards: [],
      pagination: { page: 1, limit: 24, total: 0, totalPages: 0 },
    });

    await user.click(screen.getByRole("button", { name: /Try again/i }));

    expect(
      await screen.findByText(/No matching cards found/i),
    ).toBeInTheDocument();
  });
});
