import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Filter, LayoutGrid, List, RotateCcw, X } from "lucide-react";
import { fetchCardStats, searchCards } from "../lib/apiClient";
import { formatGameLabel, formatNumber } from "../lib/format";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { CardTile } from "../components/CardTile";
import { PaginationControls } from "../components/PaginationControls";
import { SearchBar } from "../components/SearchBar";
import type {
  CardCondition,
  CardSearchParams,
  CardSortOption,
  CollectibleDomain,
  GradingCompany,
  ProductCategory,
} from "../types/api";

const CONDITIONS: CardCondition[] = ["NM", "LP", "MP", "HP", "DMG", "SEALED"];
const GRADING_COMPANIES: GradingCompany[] = ["PSA", "BGS", "CGC", "SGC", "TAG", "ACE", "OTHER"];
const CURRENCIES = ["USD"] as const;

function parseParams(sp: URLSearchParams): CardSearchParams {
  const pageRaw = Number(sp.get("page") ?? "1");
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;

  const minRaw = sp.get("minPriceCents");
  const maxRaw = sp.get("maxPriceCents");
  const minPriceCents = minRaw !== null && /^\d+$/.test(minRaw) ? Number(minRaw) : undefined;
  const maxPriceCents = maxRaw !== null && /^\d+$/.test(maxRaw) ? Number(maxRaw) : undefined;

  const isGradedRaw = sp.get("isGraded");
  const inStockRaw = sp.get("inStockOnly");

  return {
    q: sp.get("q") || undefined,
    domain: (sp.get("domain") as CollectibleDomain) || undefined,
    game: sp.get("game") || undefined,
    category: (sp.get("category") as ProductCategory) || undefined,
    set: sp.get("set") || undefined,
    collectorNumber: sp.get("collectorNumber") || undefined,
    rarity: sp.get("rarity") || undefined,
    condition: (sp.get("condition") as CardCondition) || undefined,
    language: sp.get("language") || undefined,
    finish: sp.get("finish") || undefined,
    isGraded: isGradedRaw === "true" ? true : isGradedRaw === "false" ? false : undefined,
    gradingCompany: (sp.get("gradingCompany") as GradingCompany) || undefined,
    grade: sp.get("grade") || undefined,
    retailer: sp.get("retailer") || undefined,
    inStockOnly: inStockRaw === "true" ? true : undefined,
    minPriceCents,
    maxPriceCents,
    currency: sp.get("currency") || undefined,
    page,
    limit: 24,
    sort: (sp.get("sort") as CardSortOption) || undefined,
  };
}

export function SearchPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const urlParams = useMemo(() => parseParams(searchParams), [searchParams]);

  // Local text input state synced with URL and debounced before updating URL.
  const [searchInput, setSearchInput] = useState(urlParams.q ?? "");
  const debouncedSearch = useDebouncedValue(searchInput, 300);
  const prevDebouncedRef = useRef(debouncedSearch);

  useEffect(() => {
    setSearchInput(urlParams.q ?? "");
  }, [urlParams.q]);

  useEffect(() => {
    if (prevDebouncedRef.current === debouncedSearch) {
      return;
    }
    prevDebouncedRef.current = debouncedSearch;

    const trimmed = debouncedSearch.trim().replace(/\s+/g, " ");
    const currentQ = urlParams.q ?? "";
    if (trimmed === currentQ) return;
    if (trimmed !== searchInput.trim().replace(/\s+/g, " ")) return;

    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (trimmed) next.set("q", trimmed);
      else next.delete("q");
      next.set("page", "1");
      return next;
    }, { replace: true });
  }, [debouncedSearch, searchInput, urlParams.q, setSearchParams]);

  // Local price dollar inputs synced from URL cents
  const [minDollars, setMinDollars] = useState(
    urlParams.minPriceCents !== undefined ? String(urlParams.minPriceCents / 100) : "",
  );
  const [maxDollars, setMaxDollars] = useState(
    urlParams.maxPriceCents !== undefined ? String(urlParams.maxPriceCents / 100) : "",
  );

  useEffect(() => {
    setMinDollars(urlParams.minPriceCents !== undefined ? String(urlParams.minPriceCents / 100) : "");
    setMaxDollars(urlParams.maxPriceCents !== undefined ? String(urlParams.maxPriceCents / 100) : "");
  }, [urlParams.minPriceCents, urlParams.maxPriceCents]);

  const { data: stats } = useQuery({
    queryKey: ["card-stats"],
    queryFn: ({ signal }) => fetchCardStats(signal),
    staleTime: 5 * 60_000,
  });

  const { data, isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: ["cards-search", urlParams],
    queryFn: ({ signal }) => searchCards(urlParams, signal),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  function updateFilter(updates: Record<string, string | undefined>, resetPage = true) {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(updates)) {
        if (v === undefined || v === "") next.delete(k);
        else next.set(k, v);
      }
      if (resetPage) next.set("page", "1");
      return next;
    });
  }

  function clearAllFilters() {
    setSearchInput("");
    setMinDollars("");
    setMaxDollars("");
    setSearchParams(new URLSearchParams());
  }

  function applyPriceRange() {
    const minCents = minDollars.trim() !== "" && Number(minDollars) >= 0
      ? Math.round(Number(minDollars) * 100)
      : undefined;
    const maxCents = maxDollars.trim() !== "" && Number(maxDollars) >= 0
      ? Math.round(Number(maxDollars) * 100)
      : undefined;
    if (minCents !== undefined && maxCents !== undefined && minCents > maxCents) {
      return;
    }
    updateFilter({
      minPriceCents: minCents !== undefined ? String(minCents) : undefined,
      maxPriceCents: maxCents !== undefined ? String(maxCents) : undefined,
    });
  }

  const availableGames = useMemo(() => {
    if (!stats) return [];
    const filtered = urlParams.domain
      ? stats.games.filter(g => g.domain === urlParams.domain)
      : stats.games;
    const seen = new Set<string>();
    return filtered.filter(g => {
      if (seen.has(g.game)) return false;
      seen.add(g.game);
      return true;
    });
  }, [stats, urlParams.domain]);

  const activeFilterCount = [
    urlParams.q,
    urlParams.domain,
    urlParams.game,
    urlParams.category,
    urlParams.set,
    urlParams.collectorNumber,
    urlParams.rarity,
    urlParams.condition,
    urlParams.language,
    urlParams.finish,
    urlParams.isGraded !== undefined ? "graded" : undefined,
    urlParams.gradingCompany,
    urlParams.grade,
    urlParams.retailer,
    urlParams.inStockOnly ? "stock" : undefined,
    urlParams.minPriceCents !== undefined ? "min" : undefined,
    urlParams.maxPriceCents !== undefined ? "max" : undefined,
    urlParams.currency,
  ].filter(Boolean).length;

  const filterForm = (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">Filters</h2>
        {activeFilterCount > 0 ? (
          <button
            type="button"
            onClick={clearAllFilters}
            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Reset ({activeFilterCount})
          </button>
        ) : null}
      </div>

      {/* Domain */}
      <div>
        <label htmlFor="filter-domain" className="block text-xs font-medium text-slate-700">
          Collectible Domain
        </label>
        <select
          id="filter-domain"
          value={urlParams.domain ?? ""}
          onChange={e => updateFilter({ domain: e.target.value || undefined, game: undefined })}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
        >
          <option value="">All Domains</option>
          <option value="TCG">Trading Card Games</option>
          <option value="SPORTS">Sports Cards</option>
          <option value="NON_SPORTS">Non-Sports</option>
        </select>
      </div>

      {/* Game */}
      <div>
        <label htmlFor="filter-game" className="block text-xs font-medium text-slate-700">
          Game / Franchise
        </label>
        <select
          id="filter-game"
          value={urlParams.game ?? ""}
          onChange={e => updateFilter({ game: e.target.value || undefined })}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
        >
          <option value="">All Games</option>
          {availableGames.map(g => (
            <option key={g.game} value={g.game}>
              {formatGameLabel(g.game)} ({formatNumber(g.itemCount)})
            </option>
          ))}
        </select>
      </div>

      {/* Category */}
      <div>
        <label htmlFor="filter-category" className="block text-xs font-medium text-slate-700">
          Product Category
        </label>
        <select
          id="filter-category"
          value={urlParams.category ?? ""}
          onChange={e => updateFilter({ category: e.target.value || undefined })}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
        >
          <option value="">Singles &amp; Sealed</option>
          <option value="SINGLE">Single Cards</option>
          <option value="SEALED">Sealed Products</option>
        </select>
      </div>

      {/* Availability */}
      <div className="flex items-center gap-2 pt-1">
        <input
          id="filter-in-stock"
          type="checkbox"
          checked={Boolean(urlParams.inStockOnly)}
          onChange={e => updateFilter({ inStockOnly: e.target.checked ? "true" : undefined })}
          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
        />
        <label htmlFor="filter-in-stock" className="text-sm font-medium text-slate-700">
          In-stock offers only
        </label>
      </div>

      {/* Set & Collector Number */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="filter-set" className="block text-xs font-medium text-slate-700">
            Set Code / Name
          </label>
          <input
            id="filter-set"
            type="text"
            value={urlParams.set ?? ""}
            onChange={e => updateFilter({ set: e.target.value.trim() || undefined })}
            placeholder="e.g. sv3pt5"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </div>
        <div>
          <label htmlFor="filter-number" className="block text-xs font-medium text-slate-700">
            Card #
          </label>
          <input
            id="filter-number"
            type="text"
            value={urlParams.collectorNumber ?? ""}
            onChange={e => updateFilter({ collectorNumber: e.target.value.trim() || undefined })}
            placeholder="e.g. 199/165"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </div>
      </div>

      {/* Language & Finish */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="filter-language" className="block text-xs font-medium text-slate-700">
            Language
          </label>
          <input
            id="filter-language"
            type="text"
            value={urlParams.language ?? ""}
            onChange={e => updateFilter({ language: e.target.value.trim() || undefined })}
            placeholder="English"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </div>
        <div>
          <label htmlFor="filter-finish" className="block text-xs font-medium text-slate-700">
            Finish
          </label>
          <input
            id="filter-finish"
            type="text"
            value={urlParams.finish ?? ""}
            onChange={e => updateFilter({ finish: e.target.value.trim() || undefined })}
            placeholder="Holofoil"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </div>
      </div>

      {/* Rarity & Condition */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="filter-rarity" className="block text-xs font-medium text-slate-700">
            Rarity
          </label>
          <input
            id="filter-rarity"
            type="text"
            value={urlParams.rarity ?? ""}
            onChange={e => updateFilter({ rarity: e.target.value.trim() || undefined })}
            placeholder="Rare"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </div>
        <div>
          <label htmlFor="filter-condition" className="block text-xs font-medium text-slate-700">
            Condition
          </label>
          <select
            id="filter-condition"
            value={urlParams.condition ?? ""}
            onChange={e => updateFilter({ condition: e.target.value || undefined })}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          >
            <option value="">Any</option>
            {CONDITIONS.map(c => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Grading */}
      <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <div className="flex items-center gap-2">
          <input
            id="filter-graded"
            type="checkbox"
            checked={urlParams.isGraded === true}
            onChange={e =>
              updateFilter({
                isGraded: e.target.checked ? "true" : undefined,
                gradingCompany: e.target.checked ? urlParams.gradingCompany : undefined,
                grade: e.target.checked ? urlParams.grade : undefined,
              })
            }
            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
          />
          <label htmlFor="filter-graded" className="text-xs font-semibold text-slate-800">
            Graded Slabs Only
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="filter-grader" className="sr-only">
              Grading Company
            </label>
            <select
              id="filter-grader"
              value={urlParams.gradingCompany ?? ""}
              onChange={e =>
                updateFilter({
                  isGraded: e.target.value ? "true" : urlParams.isGraded ? "true" : undefined,
                  gradingCompany: e.target.value || undefined,
                })
              }
              className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
            >
              <option value="">Company</option>
              {GRADING_COMPANIES.map(gc => (
                <option key={gc} value={gc}>
                  {gc}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="filter-grade" className="sr-only">
              Grade
            </label>
            <input
              id="filter-grade"
              type="text"
              value={urlParams.grade ?? ""}
              onChange={e =>
                updateFilter({
                  isGraded: e.target.value.trim() ? "true" : urlParams.isGraded ? "true" : undefined,
                  grade: e.target.value.trim() || undefined,
                })
              }
              placeholder="Grade (10)"
              className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
            />
          </div>
        </div>
      </div>

      {/* Retailer */}
      <div>
        <label htmlFor="filter-retailer" className="block text-xs font-medium text-slate-700">
          Retailer
        </label>
        <select
          id="filter-retailer"
          value={urlParams.retailer ?? ""}
          onChange={e => updateFilter({ retailer: e.target.value || undefined })}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
        >
          <option value="">All Retailers</option>
          {(stats?.retailers ?? []).map(r => (
            <option key={r.id} value={r.slug}>
              {r.name}
            </option>
          ))}
        </select>
      </div>

      {/* Currency & Price Range */}
      <div className="space-y-2 border-t border-slate-200 pt-4">
        <label htmlFor="filter-currency" className="block text-xs font-medium text-slate-700">
          Currency &amp; Price Range
        </label>
        <select
          id="filter-currency"
          value={urlParams.currency ?? ""}
          onChange={e => updateFilter({ currency: e.target.value || undefined })}
          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
        >
          <option value="">Any Currency</option>
          {CURRENCIES.map(cur => (
            <option key={cur} value={cur}>
              {cur}
            </option>
          ))}
        </select>

        <div className="grid grid-cols-2 gap-2">
          <input
            aria-label="Minimum price"
            type="number"
            min="0"
            step="0.01"
            value={minDollars}
            onChange={e => setMinDollars(e.target.value)}
            placeholder="Min ($)"
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
          <input
            aria-label="Maximum price"
            type="number"
            min="0"
            step="0.01"
            value={maxDollars}
            onChange={e => setMaxDollars(e.target.value)}
            placeholder="Max ($)"
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </div>
        <button
          type="button"
          onClick={applyPriceRange}
          className="w-full rounded-lg border border-slate-300 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          Apply Price Filter
        </button>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Top search & sort toolbar */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 md:flex-row md:items-center md:justify-between">
        <div className="flex-1 max-w-xl">
          <SearchBar
            inputId="search-page-input"
            variant="toolbar"
            value={searchInput}
            onValueChange={setSearchInput}
            onSubmitSearch={normalized => {
              setSearchInput(normalized);
              setSearchParams(prev => {
                const next = new URLSearchParams(prev);
                if (normalized) next.set("q", normalized);
                else next.delete("q");
                next.set("page", "1");
                return next;
              });
            }}
            placeholder="Filter by card name, set, or collector number..."
            ariaLabel="Search cards"
            domain={urlParams.domain}
            game={urlParams.game}
            category={urlParams.category}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileFiltersOpen(prev => !prev)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 lg:hidden"
          >
            <Filter className="h-4 w-4" aria-hidden="true" />
            <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
          </button>

          <div className="flex items-center gap-2">
            <label htmlFor="sort-select" className="text-xs font-medium text-slate-600">
              Sort:
            </label>
            <select
              id="sort-select"
              value={urlParams.sort ?? (urlParams.q ? "relevance" : "available_first")}
              onChange={e => updateFilter({ sort: e.target.value })}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              {urlParams.q ? <option value="relevance">Relevance (Available First)</option> : null}
              <option value="available_first">Available First (Default)</option>
              <option value="name_asc">Name (A–Z)</option>
              <option value="name_desc">Name (Z–A)</option>
              <option value="price_asc">Lowest Price</option>
              <option value="price_desc">Highest Price</option>
              <option value="offers_desc">Most In-Stock Offers</option>
              <option value="newest">Newest Catalog Items</option>
            </select>
          </div>

          <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5" role="group" aria-label="View mode">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              aria-pressed={viewMode === "grid"}
              aria-label="Grid view"
              className={`rounded-md p-1.5 ${
                viewMode === "grid" ? "bg-indigo-50 text-indigo-600" : "text-slate-500 hover:text-slate-900"
              }`}
            >
              <LayoutGrid className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              aria-pressed={viewMode === "list"}
              aria-label="List view"
              className={`rounded-md p-1.5 ${
                viewMode === "list" ? "bg-indigo-50 text-indigo-600" : "text-slate-500 hover:text-slate-900"
              }`}
            >
              <List className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div className="mt-6 grid gap-8 lg:grid-cols-[260px_1fr]">
        {/* Desktop Sidebar */}
        <aside aria-label="Search filters" className="hidden lg:block">
          <div className="rounded-xl border border-slate-200 bg-white p-5">{filterForm}</div>
        </aside>

        {/* Mobile Filter Drawer */}
        {mobileFiltersOpen ? (
          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:hidden">
            <div className="mb-3 flex justify-end">
              <button
                type="button"
                onClick={() => setMobileFiltersOpen(false)}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                Close
              </button>
            </div>
            {filterForm}
          </div>
        ) : null}

        {/* Results */}
        <section aria-label="Search results">
          {isLoading ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="h-80 animate-pulse rounded-xl border border-slate-200 bg-white" />
              ))}
            </div>
          ) : isError ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-center">
              <h3 className="text-base font-semibold text-red-900">Unable to load search results</h3>
              <p className="mt-1 text-sm text-red-700">
                {error instanceof Error ? error.message : "An unexpected error occurred."}
              </p>
              <button
                type="button"
                onClick={() => void refetch()}
                className="mt-4 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
              >
                Try again
              </button>
            </div>
          ) : !data || data.cards.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <h3 className="text-base font-semibold text-slate-900">No matching cards found</h3>
              <p className="mt-1 text-sm text-slate-600">
                Try broadening your search terms or clearing active filters.
              </p>
              {activeFilterCount > 0 ? (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                >
                  Clear all filters
                </button>
              ) : null}
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    Found <span className="font-semibold text-slate-900">{formatNumber(data.pagination.total)}</span>{" "}
                    {data.pagination.total === 1 ? "item" : "items"}
                  </span>
                  {!urlParams.sort && (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                      {urlParams.q ? "Relevance · Available First" : "Available First"}
                    </span>
                  )}
                </div>
                {isFetching ? <span className="text-xs text-indigo-600">Refreshing…</span> : null}
              </div>

              <div
                className={
                  viewMode === "grid"
                    ? "grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
                    : "flex flex-col gap-3"
                }
              >
                {data.cards.map(card => (
                  <CardTile key={card.id} card={card} viewMode={viewMode} />
                ))}
              </div>

              <PaginationControls
                pagination={data.pagination}
                isFetching={isFetching}
                onPageChange={nextPage => {
                  updateFilter({ page: String(nextPage) }, false);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
