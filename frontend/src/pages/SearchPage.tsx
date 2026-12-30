import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { usePrefetchPage, useSearch, useSummary } from "../api/queries";
import { ProductCard } from "../components/ProductCard";
import { Pagination } from "../components/Pagination";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { CONDITION_LABELS, DOMAIN_LABELS, PRINTING_LABELS, formatCount, gameLabel } from "../lib/format";
import { formatCents } from "../lib/money";
import {
  PAGE_SIZE,
  SORT_LABELS,
  SORTS,
  effectiveSort,
  parseSearchParams,
  searchHref,
  viewOf,
  withChange,
  type SearchState,
  type Sort,
} from "../lib/searchState";
import { FilterPanel } from "./search/FilterPanel";
import { cleanSetName } from "../lib/title";
import styles from "./SearchPage.module.css";

interface Chip {
  key: string;
  label: string;
  remove: Partial<SearchState>;
}

/** Active filters as removable chips. */
export function filterChips(s: SearchState): Chip[] {
  const chips: Chip[] = [];
  const usd = (c: number) => formatCents(c, "USD") ?? String(c);
  const { domain, category, game, set, condition, minStores, minPriceCents: min, maxPriceCents: max } = s;
  if (domain) chips.push({ key: "domain", label: DOMAIN_LABELS[domain] ?? domain, remove: { domain: undefined } });
  if (category) chips.push({ key: "category", label: category === "SEALED" ? "Sealed" : "Singles", remove: { category: undefined } });
  if (game) chips.push({ key: "game", label: gameLabel(game), remove: { game: undefined } });
  if (s.inStock) chips.push({ key: "inStock", label: "In stock", remove: { inStock: undefined } });
  if (minStores) chips.push({ key: "minStores", label: `${minStores}+ stores`, remove: { minStores: undefined } });
  if (condition) chips.push({ key: "condition", label: condition === "UNKNOWN" ? "Condition not stated" : (CONDITION_LABELS[condition] ?? `${condition} graded`), remove: { condition: undefined } });
  if (s.printing) chips.push({ key: "printing", label: PRINTING_LABELS[s.printing] ?? s.printing, remove: { printing: undefined } });
  if (min !== undefined) chips.push({ key: "min", label: `From ${usd(min)}`, remove: { minPriceCents: undefined } });
  if (max !== undefined) chips.push({ key: "max", label: `Up to ${usd(max)}`, remove: { maxPriceCents: undefined } });
  if (set) chips.push({ key: "set", label: `Set: ${set}`, remove: { set: undefined } });
  return chips;
}

function heading(s: SearchState): string {
  if (s.q) return `Results for “${s.q}”`;
  if (s.game === "UNKNOWN") return gameLabel(s.game);
  if (s.game) return `${gameLabel(s.game)}${s.category === "SEALED" ? " sealed products" : " cards"}`;
  if (s.domain && s.category === "SEALED") return `${DOMAIN_LABELS[s.domain]} sealed products`;
  if (s.domain) return `${DOMAIN_LABELS[s.domain]} cards`;
  if (s.category === "SEALED") return "Sealed products";
  if (s.category === "SINGLE") return "Singles";
  return viewOf(s) === "priced" ? "Cards and sealed products" : "Full catalog";
}

export default function SearchPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const state = parseSearchParams(params);
  const page = state.page ?? 1;
  const result = useSearch(state);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const resultsRef = useRef<HTMLHeadingElement>(null);
  const [filtersHidden, setFiltersHidden] = useState(false);
  const summary = useSummary().data;
  const multiStore = summary?.multiStoreCards !== 0;
  const view = viewOf(state);
  // Only a catalog with cards nobody sells has two ways to browse.
  const twoViews = state.view !== undefined || (summary?.priced !== undefined && summary.priced < summary.products);
  const sort = effectiveSort(state);
  const chips = filterChips(state);
  const prefetch = usePrefetchPage(state);

  useEffect(() => {
    document.title = `${heading(state)} · PriceLens`;
  });

  // Scroll back to the top of the results when the page changes.
  const prevPage = useRef(page);
  useEffect(() => {
    if (prevPage.current !== page) {
      window.scrollTo({ top: 0 });
      resultsRef.current?.focus({ preventScroll: true });
    }
    prevPage.current = page;
  }, [page]);

  const update = (patch: Partial<SearchState>) => navigate(searchHref(withChange(state, patch)));
  const reset = () => navigate(searchHref({ ...(state.q && { q: state.q }), ...(state.view && { view: state.view }) }));
  const sortOptions = SORTS.filter(s => (s !== "relevance" || state.q) && (s !== "popular" || multiStore || !state.q || sort === s));
  const data = result.data;
  const total = data?.pagination.total ?? 0;
  const totalPages = data?.pagination.totalPages ?? 0;
  // Priced products come first in every order but the one by name, so an unpriced first page means there are none.
  const unpriced = total > 0 && page === 1 && sort !== "name_asc" && data!.items.every(i => !i.price);
  const resultsWord = total === 1 ? "result" : "results";

  const sortControl = (id: string) => (
    <div className={styles.sort}>
      <label htmlFor={id}>Sort</label>
      <select id={id} value={sort} onChange={e => update({ sort: e.target.value as Sort })}>
        {sortOptions.map(s => (
          <option key={s} value={s}>
            {s === "popular" && !multiStore ? "Recommended" : SORT_LABELS[s]}
          </option>
        ))}
      </select>
    </div>
  );

  const sets = [...new Set((data?.items ?? []).map(cleanSetName).filter((n): n is string => n !== null))].sort();

  return (
    <div className={`page-wide ${styles.wrap}`}>
      <div className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 id="results-title" className={styles.title} ref={resultsRef} tabIndex={-1}>
            {state.q && data ? (
              <>
                <span className="num">{formatCount(total)}</span> {resultsWord} for “{data.corrected ?? state.q}”
              </>
            ) : (
              heading(state)
            )}
          </h1>
          <p className={styles.count} aria-live="polite">
            {data ? (
              <>
                {data.corrected && <>Nothing matched “{state.q}”. </>}
                {!state.q && (
                  <>
                    <span className="num">{formatCount(total)}</span> {resultsWord} ·{" "}
                  </>
                )}
                {unpriced ? "No store prices for these yet" : state.condition && state.condition !== "UNKNOWN" ? `Lowest in-stock price for ${CONDITION_LABELS[state.condition] ?? `${state.condition} graded`}` : "Lowest in-stock price, any condition. Sold-out prices are marked"}
                {result.isFetching && <span> · updating…</span>}
              </>
            ) : result.isPending ? (
              "Loading results…"
            ) : null}
          </p>
        </div>
        <div className={styles.controls}>
          <button
            type="button"
            className={`${styles.filterButton} ${filtersHidden ? styles.showOnDesktop : ""}`}
            onClick={() => {
              if (window.matchMedia("(min-width: 961px)").matches) setFiltersHidden(false);
              else drawerRef.current?.showModal();
            }}
            aria-haspopup="dialog"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M2 4h14M5 9h8M7.5 14h3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            {filtersHidden ? "Show filters" : "Filters"}
            {chips.length ? ` (${chips.length})` : ""}
          </button>
          {sortControl("sort")}
        </div>
      </div>

      {twoViews && (
        <nav className={styles.views} aria-label="What to show">
          <Link to={searchHref(withChange(state, { view: "priced" }))} aria-current={view === "priced" ? "true" : undefined}>
            With prices
          </Link>
          <Link to={searchHref(withChange(state, { view: "all", minStores: undefined }))} aria-current={view === "all" ? "true" : undefined}>
            Full catalog
          </Link>
        </nav>
      )}

      {chips.length > 0 && (
        <ul role="list" className={styles.chips} aria-label="Applied filters">
          {chips.map(c => (
            <li key={c.key}>
              <button type="button" className={styles.chip} onClick={() => update(c.remove)} aria-label={`Remove filter ${c.label}`}>
                {c.label}
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            </li>
          ))}
          <li>
            <button type="button" className={styles.clear} onClick={reset}>
              Clear all
            </button>
          </li>
        </ul>
      )}

      <div className={styles.layout} data-filters-hidden={filtersHidden || undefined}>
        {!filtersHidden && (
          <aside className={styles.sidebar} aria-label="Filters">
            <FilterPanel state={state} sets={sets} onChange={update} onHide={() => setFiltersHidden(true)} />
          </aside>
        )}

        <dialog ref={drawerRef} className={styles.drawer} aria-labelledby="drawer-title">
          <div className={styles.drawerHead}>
            <h2 id="drawer-title">Filters</h2>
            <button type="button" className={styles.close} onClick={() => drawerRef.current?.close()} aria-label="Close filters">
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div className={styles.drawerBody}>
            <FilterPanel state={state} sets={sets} onChange={update} />
          </div>
          <div className={styles.drawerFoot}>
            <button type="button" className={styles.drawerClear} onClick={reset}>
              Clear all
            </button>
            <button type="button" className={styles.showResults} onClick={() => drawerRef.current?.close()}>
              {data ? `Show ${formatCount(total)} ${resultsWord}` : "Done"}
            </button>
          </div>
        </dialog>

        <section className={styles.results} aria-labelledby="results-title" aria-busy={result.isFetching}>
          <h2 className="visually-hidden">Products</h2>
          {result.isError && !data ? (
            <ErrorState error={result.error} onRetry={() => void result.refetch()} />
          ) : !data ? (
            <ul role="list" className={styles.grid}>
              {Array.from({ length: 12 }, (_, i) => (
                <li key={i}>
                  <Skeleton className={styles.cardSkeleton} />
                </li>
              ))}
            </ul>
          ) : data.items.length === 0 ? (
            <EmptyState title={chips.length ? "Nothing matches these filters" : view === "priced" ? "No store prices yet" : "Nothing found"}>
              <p>
                {state.inStock
                  ? "No store has this in stock today, as far as PriceLens knows."
                  : chips.length
                    ? "Try removing a filter."
                    : view === "priced"
                      ? "The stores PriceLens covers so far do not list this. The full catalog may still have the card."
                      : "Try a different spelling, a set name or a collector number."}
              </p>
              <div className={styles.emptyActions}>
                {state.inStock && (
                  <button type="button" className={styles.primary} onClick={() => update({ inStock: undefined })}>
                    Show all recorded prices
                  </button>
                )}
                {view === "priced" && twoViews && !state.inStock && (
                  <Link className={styles.primary} to={searchHref(withChange(state, { view: "all", minStores: undefined }))}>
                    Search the full catalog
                  </Link>
                )}
                {chips.length > 0 && (
                  <button type="button" className={styles.secondary} onClick={reset}>
                    Clear all filters
                  </button>
                )}
              </div>
            </EmptyState>
          ) : (
            <>
              {result.isError && <ErrorState error={result.error} onRetry={() => void result.refetch()} compact />}
              <ul role="list" className={`${styles.grid} ${result.isPlaceholderData ? styles.stale : ""}`}>
                {data.items.map((c, i) => (
                  <li key={c.id}>
                    <ProductCard item={c} eagerImage={i < 5} />
                  </li>
                ))}
              </ul>
              <div className={styles.footer}>
                <Pagination
                  onIntent={prefetch} page={page} totalPages={totalPages} hrefFor={p => searchHref({ ...state, page: p })} />
                <p className={styles.pageInfo}>
                  <span className="num">{formatCount((page - 1) * PAGE_SIZE + 1)}</span>–
                  <span className="num">{formatCount((page - 1) * PAGE_SIZE + data.items.length)}</span> of{" "}
                  <span className="num">{formatCount(total)}</span>
                </p>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
