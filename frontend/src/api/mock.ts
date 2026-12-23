import { ApiError, type ApiResult, type QueryParams } from "./client";
import { ITEMS, SUMMARY, makeDetail, makeSuggestions } from "./fixtures";

/**
 * Explicit mock transport for isolated UI development (VITE_USE_MOCKS=true). It is never used
 * as a silent fallback: when the real API fails, the UI shows an error state instead.
 */
export async function mockTransport(path: string, params: QueryParams, signal?: AbortSignal): Promise<ApiResult<unknown>> {
  await new Promise(r => setTimeout(r, 120));
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  if (path === "/api/catalog/summary") return { data: SUMMARY };
  if (path === "/api/catalog/suggestions") return { data: makeSuggestions(String(params.q ?? "")) };
  if (path === "/api/catalog/search") {
    const q = String(params.q ?? "").toLowerCase();
    const items = ITEMS.filter(
      c =>
        (!q || c.name.toLowerCase().includes(q)) &&
        (!params.category || c.category === params.category) &&
        (!params.game || c.game === params.game) &&
        (!params.domain || c.domain === params.domain) &&
        (!params.minStores || c.storeCount >= Number(params.minStores)) &&
        (!params.inStock || c.price?.isCurrent === true),
    );
    const limit = Number(params.limit ?? 24);
    const page = Number(params.page ?? 1);
    return {
      data: items.slice((page - 1) * limit, page * limit),
      pagination: { page, limit, total: items.length, totalPages: Math.ceil(items.length / limit) },
    };
  }
  const id = /^\/api\/catalog\/items\/(s?\d+)$/.exec(path)?.[1];
  const item = ITEMS.find(c => c.id === id);
  if (item) return { data: { ...makeDetail(), item } };
  throw new ApiError("http", 404, "Not found");
}
