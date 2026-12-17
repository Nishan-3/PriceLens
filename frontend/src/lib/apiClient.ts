import type {
  ApiEnvelope,
  CardCatalogStats,
  CardDetail,
  CardOffersComparison,
  CardPriceHistoryData,
  CardSearchParams,
  CardSearchSuggestionsResult,
  CardSummary,
  CardVariant,
  CollectibleDomain,
  PaginationMeta,
  ProductCategory,
} from "../types/api";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

function buildUrl(path: string, params?: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") {
        qs.set(key, String(value));
      }
    }
  }
  const queryString = qs.toString();
  return `${API_BASE}${path}${queryString ? `?${queryString}` : ""}`;
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<ApiEnvelope<T>> {
  const res = await fetch(url, {
    signal,
    headers: { Accept: "application/json" },
  });
  let payload: ApiEnvelope<T> | null = null;
  try {
    payload = (await res.json()) as ApiEnvelope<T>;
  } catch {
    throw new ApiError(res.status, `Unexpected response (HTTP ${res.status})`);
  }
  if (!res.ok || !payload.success) {
    throw new ApiError(res.status, payload.message ?? `Request failed (HTTP ${res.status})`);
  }
  return payload;
}

export async function fetchCardStats(signal?: AbortSignal): Promise<CardCatalogStats> {
  const res = await fetchJson<CardCatalogStats>(buildUrl("/api/cards/stats"), signal);
  return res.data;
}

export async function searchCards(
  params: CardSearchParams,
  signal?: AbortSignal,
): Promise<{ cards: CardSummary[]; pagination: PaginationMeta }> {
  const url = buildUrl("/api/cards", {
    q: params.q,
    domain: params.domain,
    game: params.game,
    category: params.category,
    set: params.set,
    collectorNumber: params.collectorNumber,
    rarity: params.rarity,
    condition: params.condition,
    language: params.language,
    finish: params.finish,
    isGraded: params.isGraded,
    gradingCompany: params.gradingCompany,
    grade: params.grade,
    retailer: params.retailer,
    inStockOnly: params.inStockOnly,
    minPriceCents: params.minPriceCents,
    maxPriceCents: params.maxPriceCents,
    currency: params.currency,
    page: params.page ?? 1,
    limit: params.limit ?? 24,
    sort: params.sort,
  });
  const res = await fetchJson<CardSummary[]>(url, signal);
  return {
    cards: res.data,
    pagination: res.pagination ?? { page: 1, limit: 24, total: res.data.length, totalPages: 1 },
  };
}

export async function fetchCardDetail(id: string, signal?: AbortSignal): Promise<CardDetail> {
  const res = await fetchJson<CardDetail>(buildUrl(`/api/cards/${encodeURIComponent(id)}`), signal);
  return res.data;
}

export async function fetchCardVariants(
  id: string,
  params: { page?: number; limit?: number; sort?: string } = {},
  signal?: AbortSignal,
): Promise<{ variants: CardVariant[]; pagination: PaginationMeta }> {
  const url = buildUrl(`/api/cards/${encodeURIComponent(id)}/variants`, params);
  const res = await fetchJson<CardVariant[]>(url, signal);
  return {
    variants: res.data,
    pagination: res.pagination ?? { page: 1, limit: 50, total: res.data.length, totalPages: 1 },
  };
}

export async function fetchCardOffers(
  id: string,
  params: {
    variantId?: string;
    language?: string;
    finish?: string;
    condition?: string;
    isGraded?: boolean;
    gradingCompany?: string;
    grade?: string;
    currency?: string;
    includeIneligible?: boolean;
  } = {},
  signal?: AbortSignal,
): Promise<CardOffersComparison> {
  const url = buildUrl(`/api/cards/${encodeURIComponent(id)}/offers`, params);
  const res = await fetchJson<CardOffersComparison>(url, signal);
  return res.data;
}

export async function fetchCardPriceHistory(
  id: string,
  params: {
    from?: string;
    to?: string;
    variantId?: string;
    retailer?: string;
    currency?: string;
    page?: number;
    limit?: number;
    sort?: "observed_desc" | "observed_asc";
  } = {},
  signal?: AbortSignal,
): Promise<{ data: CardPriceHistoryData; pagination: PaginationMeta }> {
  const url = buildUrl(`/api/cards/${encodeURIComponent(id)}/price-history`, params);
  const res = await fetchJson<CardPriceHistoryData>(url, signal);
  return {
    data: res.data,
    pagination: res.pagination ?? { page: 1, limit: 50, total: res.data.observations.length, totalPages: 1 },
  };
}

export async function fetchCardSuggestions(
  params: {
    q: string;
    domain?: CollectibleDomain;
    game?: string;
    category?: ProductCategory;
    limit?: number;
  },
  signal?: AbortSignal,
): Promise<CardSearchSuggestionsResult> {
  const url = buildUrl("/api/cards/suggestions", params);
  const res = await fetchJson<CardSearchSuggestionsResult>(url, signal);
  return res.data;
}
