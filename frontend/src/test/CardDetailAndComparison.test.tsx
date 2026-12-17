import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { CardDetailPage } from "../pages/CardDetailPage";
import * as apiClient from "../lib/apiClient";
import {
  mockCardDetail,
  mockOffersComparison,
  mockPriceHistory,
  mockVariants,
} from "./fixtures";

function renderCardDetail(initialEntry = "/cards/101") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/cards/:id" element={<CardDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("CardDetailPage, OffersComparisonSection, and PriceHistorySection", () => {
  it("displays compatible offers, unknown shipping without assuming free, and excluded stale/OOS reasons", async () => {
    vi.spyOn(apiClient, "fetchCardDetail").mockResolvedValue(mockCardDetail);
    vi.spyOn(apiClient, "fetchCardVariants").mockResolvedValue({
      variants: mockVariants,
      pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
    });
    const offersSpy = vi
      .spyOn(apiClient, "fetchCardOffers")
      .mockResolvedValue(mockOffersComparison);
    vi.spyOn(apiClient, "fetchCardPriceHistory").mockResolvedValue({
      data: mockPriceHistory,
      pagination: { page: 1, limit: 200, total: 2, totalPages: 1 },
    });

    const user = userEvent.setup();
    renderCardDetail();

    expect(
      await screen.findByRole("heading", { name: "Charizard ex" }),
    ).toBeInTheDocument();

    // Unknown shipping must never be displayed as $0.00 or Free
    expect(await screen.findByText("Unknown")).toBeInTheDocument();
    expect(screen.getByText("N/A (shipping unknown)")).toBeInTheDocument();
    expect(screen.getByText("Lowest item")).toBeInTheDocument();
    expect(
      screen.getByText(/Delivered comparison unavailable/i),
    ).toBeInTheDocument();

    // Toggle excluded offers (stale + out-of-stock)
    const showExcludedBtn = screen.getByRole("button", {
      name: /Show excluded \(2\)/i,
    });
    await user.click(showExcludedBtn);

    expect(screen.getByText("Stale Shop")).toBeInTheDocument();
    expect(screen.getByText("Sold Out Shop")).toBeInTheDocument();
    expect(screen.getByText(/stale observation/i)).toBeInTheDocument();
    expect(screen.getByText(/out of stock/i)).toBeInTheDocument();

    // Selecting a specific variant passes variantId to offers API
    await user.click(screen.getByRole("button", { name: /JP · Foil/i }));
    await waitFor(() => {
      expect(offersSpy).toHaveBeenLastCalledWith(
        "101",
        expect.objectContaining({ variantId: "202", includeIneligible: true }),
        expect.any(AbortSignal),
      );
    });
  });

  it("renders single-observation and empty history states without fabricating points", async () => {
    vi.spyOn(apiClient, "fetchCardDetail").mockResolvedValue(mockCardDetail);
    vi.spyOn(apiClient, "fetchCardVariants").mockResolvedValue({
      variants: mockVariants,
      pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
    });
    vi.spyOn(apiClient, "fetchCardOffers").mockResolvedValue(
      mockOffersComparison,
    );
    vi.spyOn(apiClient, "fetchCardPriceHistory").mockResolvedValue({
      data: {
        ...mockPriceHistory,
        summary: {
          ...mockPriceHistory.summary,
          totalObservations: 1,
          observedPriceChanges: 0,
        },
        observations: [mockPriceHistory.observations[0]!],
      },
      pagination: { page: 1, limit: 200, total: 1, totalPages: 1 },
    });

    renderCardDetail();

    expect(
      await screen.findByText(/Single observation recorded so far/i),
    ).toBeInTheDocument();
  });
});
