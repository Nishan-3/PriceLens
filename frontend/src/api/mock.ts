import { ApiError, type ApiResult, type QueryParams } from "./client";
import { CARDS, STATS, makeCardDetail, makeHistory, makeOffersComparison, makeSuggestions } from "./fixtures";

/**
 * Explicit mock transport for isolated UI development (VITE_USE_MOCKS=true). It is never used
 * as a silent fallback: when the real API fails, the UI shows an error state instead.
 */
export async function mockTransport(path: string, params: QueryParams, signal?: AbortSignal): Promise<ApiResult<unknown>> {
  await new Promise(r => setTimeout(r, 120));
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  if (path === "/api/cards/stats") return { data: STATS };
  if (path === "/api/cards/suggestions") return { data: makeSuggestions(String(params.q ?? "")) };
  if (path === "/api/cards") {
    const q = String(params.q ?? "").toLowerCase();
    let cards = CARDS.filter(c => !q || c.name.toLowerCase().includes(q));
    if (params.category) cards = cards.filter(c => c.category === params.category);
    if (params.game) cards = cards.filter(c => c.game === params.game);
    if (params.domain) cards = cards.filter(c => c.collectibleDomain === params.domain);
    if (params.inStockOnly) cards = cards.filter(c => c.lowestInStockPriceCents !== null);
    const limit = Number(params.limit ?? 24);
    const page = Number(params.page ?? 1);
    return {
      data: cards.slice((page - 1) * limit, page * limit),
      pagination: { page, limit, total: cards.length, totalPages: Math.max(1, Math.ceil(cards.length / limit)) },
    };
  }
  const m = /^\/api\/cards\/(\d+)(\/offers|\/price-history|\/variants)?$/.exec(path);
  if (m) {
    const card = CARDS.find(c => c.id === m[1]);
    if (!card) throw new ApiError("http", 404, "Card not found");
    if (!m[2]) return { data: makeCardDetail(card) };
    if (m[2] === "/offers") return { data: { ...makeOffersComparison(), card } };
    if (m[2] === "/price-history") {
      const obs = makeHistory().filter(o => o.variantId === params.variantId && o.currency === params.currency);
      return {
        data: { card, summary: { totalObservations: obs.length }, observations: obs },
        pagination: { page: 1, limit: 100, total: obs.length, totalPages: 1 },
      };
    }
  }
  throw new ApiError("http", 404, "Not found");
}
