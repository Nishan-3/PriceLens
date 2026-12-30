import { useCallback } from "react";
import { QueryClient, keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiGet } from "./client";
import { liveOrSaved, savedCatalog, savedSummary } from "./saved";
import type { CatalogItem, CatalogSummary, ItemDetail, Pagination, Suggestions } from "./types";
import { PAGE_SIZE, toApiParams, withChange, type SearchState } from "../lib/searchState";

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
  const client = useQueryClient();
  return useQuery({
    queryKey: ["summary"],
    queryFn: ({ signal }) => liveOrSaved(client, ["summary"], async () => (await apiGet<CatalogSummary>("/api/catalog/summary", {}, signal)).data,
      async () => (await import("../lib/savedCatalog")).ageSummary(await savedSummary()), signal),
    staleTime: 10 * 60_000,
  });
}

export interface SearchResult {
  corrected?: string;
  items: CatalogItem[];
  pagination: Pagination;
}

export async function fetchSearch(s: SearchState, signal?: AbortSignal, limit?: number): Promise<SearchResult> {
  const res = await apiGet<CatalogItem[]>("/api/catalog/search", toApiParams(s, limit), signal);
  return {
    items: res.data,
    pagination: res.pagination ?? { page: 1, limit: res.data.length, total: res.data.length, totalPages: 1 },
    ...(res.corrected && { corrected: res.corrected }),
  };
}

async function savedSearch(s: SearchState, limit = PAGE_SIZE): Promise<SearchResult | null> {
  const found = (await savedCatalog()).search({ ...s, minStores: toApiParams(s).minStores as number | undefined }, limit);
  return found && { items: found.items, pagination: { page: s.page ?? 1, limit, total: found.total, totalPages: Math.ceil(found.total / limit) }, ...(found.corrected && { corrected: found.corrected }) };
}

const searchKey = (s: SearchState, limit?: number) => ["search", toApiParams(s, limit)] as const;

export function useSearch(s: SearchState, options: { enabled?: boolean; limit?: number } = {}) {
  const { enabled = true, limit } = options;
  const client = useQueryClient();
  return useQuery({
    queryKey: searchKey(s, limit),
    queryFn: ({ signal }) => liveOrSaved(client, searchKey(s, limit), () => fetchSearch(s, signal, limit), () => savedSearch(s, limit), signal),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Loads a results page when a visitor points at its link, so the click feels instant and unused pages cost nothing. */
export function usePrefetchPage(s: SearchState): (page: number) => void {
  const client = useQueryClient();
  return useCallback(page => {
    const state = page > 1 ? { ...s, page } : withChange(s, {});
    void client.prefetchQuery({ queryKey: searchKey(state), queryFn: ({ signal }) => fetchSearch(state, signal) });
  }, [client, s]);
}

export function useSuggestions(q: string) {
  const trimmed = q.trim();
  const client = useQueryClient();
  const queryKey = ["suggestions", trimmed.toLowerCase()];
  return useQuery({
    queryKey,
    // TanStack Query aborts the signal when the key changes, cancelling superseded requests.
    queryFn: ({ signal }) => liveOrSaved(client, queryKey, async () => (await apiGet<Suggestions>("/api/catalog/suggestions", { q: trimmed, limit: 6 }, signal)).data,
      async () => (await savedCatalog()).suggest(trimmed, 6), signal),
    enabled: trimmed.length >= 2,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useItem(id: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["item", id],
    queryFn: ({ signal }) => liveOrSaved(client, ["item", id], async () => (await apiGet<ItemDetail>(`/api/catalog/items/${encodeURIComponent(id)}`, {}, signal)).data,
      async () => (await savedCatalog()).item(id), signal),
  });
}
