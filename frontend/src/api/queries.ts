import { QueryClient, keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiGet } from "./client";
import type {
  CardDetail,
  CardSummary,
  CatalogStats,
  HistoryObservation,
  OffersComparison,
  Pagination,
  Suggestions,
} from "./types";
import { pickSpotlight, type Spotlight } from "../lib/spotlight";
import { toApiParams, type SearchState } from "../lib/searchState";

const MAX_RETRIES = 2;
const MAX_RETRY_AFTER_SECONDS = 30;

export function retryDelay(attempt: number, error: unknown): number {
  if (error instanceof ApiError && error.retryAfterSeconds !== null) return error.retryAfterSeconds * 1000;
  return Math.min(4000, 500 * 2 ** attempt);
}

export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (!(error instanceof ApiError) || !error.isTransient) return false;
  // A long Retry-After is surfaced to the user instead of silently waiting.
  if (error.retryAfterSeconds !== null && error.retryAfterSeconds > MAX_RETRY_AFTER_SECONDS) return false;
  return failureCount < MAX_RETRIES;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: shouldRetry,
        retryDelay,
      },
    },
  });
}

export const keys = {
  stats: ["stats"] as const,
  search: (s: SearchState, limit?: number) => ["search", toApiParams(s, limit)] as const,
  suggestions: (q: string) => ["suggestions", q] as const,
  card: (id: string) => ["card", id] as const,
  offers: (id: string) => ["offers", id] as const,
  spotlight: (ids: string[]) => ["spotlight", ids] as const,
  history: (id: string, variantId: string, currency: string, from: string | undefined) =>
    ["history", id, variantId, currency, from ?? "all"] as const,
};

export function useStats() {
  return useQuery({
    queryKey: keys.stats,
    queryFn: async ({ signal }) => (await apiGet<CatalogStats>("/api/cards/stats", {}, signal)).data,
    staleTime: 10 * 60_000,
  });
}

export interface SearchResult {
  cards: CardSummary[];
  pagination: Pagination;
}

export async function fetchSearch(s: SearchState, signal?: AbortSignal, limit?: number): Promise<SearchResult> {
  const res = await apiGet<CardSummary[]>("/api/cards", toApiParams(s, limit), signal);
  return {
    cards: res.data,
    pagination: res.pagination ?? { page: 1, limit: res.data.length, total: res.data.length, totalPages: 1 },
  };
}

export function useSearch(s: SearchState, options: { enabled?: boolean; limit?: number; keepPrevious?: boolean } = {}) {
  const { enabled = true, limit, keepPrevious = true } = options;
  return useQuery({
    queryKey: keys.search(s, limit),
    queryFn: ({ signal }) => fetchSearch(s, signal, limit),
    placeholderData: keepPrevious ? keepPreviousData : undefined,
    enabled,
  });
}

export async function fetchOffers(id: string, signal?: AbortSignal): Promise<OffersComparison> {
  return (await apiGet<OffersComparison>(`/api/cards/${encodeURIComponent(id)}/offers`, {}, signal)).data;
}

/** How many candidates the homepage spotlight inspects, one offers request at a time. */
export const SPOTLIGHT_MAX_CANDIDATES = 4;

/**
 * Homepage spotlight: walks the candidates in order and returns the first card with a genuinely
 * comparable group (see pickSpotlight). A candidate that disappeared (404) is skipped; any other
 * failure is surfaced so the section can show its own error without affecting the rest of the page.
 */
export function useSpotlight(candidates: CardSummary[] | undefined) {
  const client = useQueryClient();
  const ids = (candidates ?? []).slice(0, SPOTLIGHT_MAX_CANDIDATES).map(c => c.id);
  return useQuery({
    queryKey: keys.spotlight(ids),
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }): Promise<Spotlight | null> => {
      for (const card of (candidates ?? []).slice(0, SPOTLIGHT_MAX_CANDIDATES)) {
        let offers: OffersComparison;
        try {
          offers = await fetchOffers(card.id, signal);
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) continue;
          throw error;
        }
        // The card page can open instantly with the same comparison data.
        client.setQueryData(keys.offers(card.id), offers);
        const pick = pickSpotlight(card, offers);
        if (pick) return pick;
      }
      return null;
    },
  });
}

export function useSuggestions(q: string) {
  const trimmed = q.trim();
  return useQuery({
    queryKey: keys.suggestions(trimmed.toLowerCase()),
    // TanStack Query aborts the signal when the key changes, cancelling superseded requests.
    queryFn: async ({ signal }) =>
      (await apiGet<Suggestions>("/api/cards/suggestions", { q: trimmed, limit: 8 }, signal)).data,
    enabled: trimmed.length >= 2,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useCard(id: string) {
  return useQuery({
    queryKey: keys.card(id),
    queryFn: async ({ signal }) => (await apiGet<CardDetail>(`/api/cards/${encodeURIComponent(id)}`, {}, signal)).data,
  });
}

export function useOffers(id: string) {
  return useQuery({
    queryKey: keys.offers(id),
    queryFn: ({ signal }) => fetchOffers(id, signal),
  });
}

export const HISTORY_PAGE_LIMIT = 100;
export const HISTORY_MAX_PAGES = 5;

export interface HistoryResult {
  observations: HistoryObservation[];
  total: number;
  /** True only when every observation in the requested range was loaded. */
  complete: boolean;
}

/** Loads the newest observations first, up to a bounded number of pages. */
export async function fetchHistory(
  id: string,
  variantId: string,
  currency: string,
  from: string | undefined,
  signal?: AbortSignal,
): Promise<HistoryResult> {
  const observations: HistoryObservation[] = [];
  let total = 0;
  for (let page = 1; page <= HISTORY_MAX_PAGES; page++) {
    const res = await apiGet<{ observations: HistoryObservation[] }>(
      `/api/cards/${encodeURIComponent(id)}/price-history`,
      { variantId, currency, from, sort: "observed_desc", page, limit: HISTORY_PAGE_LIMIT },
      signal,
    );
    observations.push(...res.data.observations);
    total = res.pagination?.total ?? observations.length;
    const totalPages = res.pagination?.totalPages ?? 1;
    if (page >= totalPages) break;
  }
  return { observations, total, complete: observations.length >= total };
}

export function useHistory(id: string, variantId: string | null, currency: string | null, from: string | undefined) {
  return useQuery({
    queryKey: keys.history(id, variantId ?? "", currency ?? "", from),
    queryFn: ({ signal }) => fetchHistory(id, variantId!, currency!, from, signal),
    enabled: Boolean(variantId && currency),
    placeholderData: keepPreviousData,
  });
}
