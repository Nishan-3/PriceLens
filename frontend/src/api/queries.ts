import { useEffect } from "react";
import { QueryClient, keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiGet } from "./client";
import type { CatalogItem, CatalogSummary, ItemDetail, Pagination, Suggestions } from "./types";
import { parseSearchParams, toApiParams, toSearchParams, type SearchState } from "../lib/searchState";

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

export function useSummary() {
  return useQuery({
    queryKey: ["summary"],
    queryFn: async ({ signal }) => (await apiGet<CatalogSummary>("/api/catalog/summary", {}, signal)).data,
    staleTime: 10 * 60_000,
  });
}

export interface SearchResult {
  items: CatalogItem[];
  pagination: Pagination;
}

export async function fetchSearch(s: SearchState, signal?: AbortSignal, limit?: number): Promise<SearchResult> {
  const res = await apiGet<CatalogItem[]>("/api/catalog/search", toApiParams(s, limit), signal);
  return {
    items: res.data,
    pagination: res.pagination ?? { page: 1, limit: res.data.length, total: res.data.length, totalPages: 1 },
  };
}

const searchKey = (s: SearchState, limit?: number) => ["search", toApiParams(s, limit)] as const;

export function useSearch(s: SearchState, options: { enabled?: boolean; limit?: number } = {}) {
  const { enabled = true, limit } = options;
  return useQuery({
    queryKey: searchKey(s, limit),
    queryFn: ({ signal }) => fetchSearch(s, signal, limit),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Loads the next page ahead of the click, so paging through results feels instant. */
export function usePrefetchNextPage(s: SearchState, result: SearchResult | undefined) {
  const client = useQueryClient();
  const page = s.page ?? 1;
  const next = result && result.pagination.page === page && page < result.pagination.totalPages ? toSearchParams({ ...s, page: page + 1 }).toString() : null;
  useEffect(() => {
    if (next === null) return;
    const state = parseSearchParams(new URLSearchParams(next));
    void client.prefetchQuery({ queryKey: searchKey(state), queryFn: ({ signal }) => fetchSearch(state, signal) });
  }, [client, next]);
}

export function useSuggestions(q: string) {
  const trimmed = q.trim();
  return useQuery({
    queryKey: ["suggestions", trimmed.toLowerCase()],
    // TanStack Query aborts the signal when the key changes, cancelling superseded requests.
    queryFn: async ({ signal }) => (await apiGet<Suggestions>("/api/catalog/suggestions", { q: trimmed, limit: 6 }, signal)).data,
    enabled: trimmed.length >= 2,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useItem(id: string) {
  return useQuery({
    queryKey: ["item", id],
    queryFn: async ({ signal }) => (await apiGet<ItemDetail>(`/api/catalog/items/${encodeURIComponent(id)}`, {}, signal)).data,
  });
}
