import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useSearch } from "../api/queries";
import { ProductCard } from "../components/ProductCard";
import { Pagination } from "../components/Pagination";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { CONDITION_LABELS, DOMAIN_LABELS, formatCount, gameLabel } from "../lib/format";
import { formatCents } from "../lib/money";
import {
  PAGE_SIZE,
  SORT_LABELS,
  SORTS,
  effectiveSort,
  isInStockOnly,
  parseSearchParams,
  searchHref,
  withChange,
  type SearchState,
  type Sort,
} from "../lib/searchState";
import { FilterPanel } from "./search/FilterPanel";
import styles from "./SearchPage.module.css";

interface Chip {
  key: string;
  label: string;
  remove: Partial<SearchState>;
}

/** Active filters as removable chips. In stock is the default, so only opting out shows a chip. */
export function filterChips(s: SearchState): Chip[] {
  const chips: Chip[] = [];
  const usd = (c: number) => formatCents(c, "USD") ?? String(c);
  if (s.domain) chips.push({ key: "domain", label: DOMAIN_LABELS[s.domain] ?? s.domain, remove: { domain: undefined } });
  if (s.category) chips.push({ key: "category", label: s.category === "SEALED" ? "Sealed" : "Singles", remove: { category: undefined } });
  if (s.game) chips.push({ key: "game", label: gameLabel(s.game), remove: { game: undefined } });
  if (!isInStockOnly(s)) chips.push({ key: "inStockOnly", label: "Including out-of-stock", remove: { inStockOnly: undefined } });
  if (s.condition) chips.push({ key: "condition", label: CONDITION_LABELS[s.condition] ?? s.condition, remove: { condition: undefined } });
  if (s.isGraded !== undefined) chips.push({ key: "isGraded", label: s.isGraded ? "Graded" : "Ungraded", remove: { isGraded: undefined } });
  if (s.gradingCompany) chips.push({ key: "gradingCompany", label: s.gradingCompany, remove: { gradingCompany: undefined } });
  if (s.grade) chips.push({ key: "grade", label: `Grade ${s.grade}`, remove: { grade: undefined } });
  if (s.minPriceCents !== undefined) chips.push({ key: "min", label: `From ${usd(s.minPriceCents)}`, remove: { minPriceCents: undefined } });
  if (s.maxPriceCents !== undefined) chips.push({ key: "max", label: `Up to ${usd(s.maxPriceCents)}`, remove: { maxPriceCents: undefined } });
  if (s.set) chips.push({ key: "set", label: `Set: ${s.set}`, remove: { set: undefined } });
  if (s.rarity) chips.push({ key: "rarity", label: `Rarity: ${s.rarity}`, remove: { rarity: undefined } });
  if (s.edition) chips.push({ key: "edition", label: `Edition: ${s.edition}`, remove: { edition: undefined } });
  if (s.language) chips.push({ key: "language", label: `Language: ${s.language}`, remove: { language: undefined } });
  if (s.finish) chips.push({ key: "finish", label: `Finish: ${s.finish}`, remove: { finish: undefined } });
  return chips;
}

function heading(s: SearchState): string {
  if (s.q) return `Results for “${s.q}”`;
  if (s.game) return `${gameLabel(s.game)}${s.category === "SEALED" ? " sealed products" : " cards"}`;
  if (s.domain && s.category === "SEALED") return `${DOMAIN_LABELS[s.domain]} sealed products`;
  if (s.domain) return `${DOMAIN_LABELS[s.domain]} cards`;
  if (s.category === "SEALED") return "Sealed products";
  return "All cards";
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
  const sort = effectiveSort(state);
  const chips = filterChips(state);
  const inStock = isInStockOnly(state);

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
  const reset = () => navigate(searchHref(state.q ? { q: state.q } : {}));
  const sortOptions = SORTS.filter(s => s !== "relevance" || state.q);
  const data = result.data;
  const total = data?.pagination.total ?? 0;
  const totalPages = data?.pagination.totalPages ?? 0;
  const resultsWord = total === 1 ? "result" : "results";

  const sortControl = (id: string) => (
    <div className={styles.sort}>
      <label htmlFor={id}>Sort</label>
      <select id={id} value={sort} onChange={e => update({ sort: e.target.value as Sort })}>
        {sortOptions.map(s => (
          <option key={s} value={s}>
            {SORT_LABELS[s]}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <div className={`page-wide ${styles.wrap}`}>
      <div className={styles.head}>
        <div className={styles.titleBlock}>
          <h1 id="results-title" className={styles.title} ref={resultsRef} tabIndex={-1}>
            {state.q && data ? (
              <>
                <span className="num">{formatCount(total)}</span> {resultsWord} for “{state.q}”
              </>
            ) : (
              heading(state)
            )}
          </h1>
          <p className={styles.count} aria-live="polite">
            {data ? (
              <>
                {!state.q && (
                  <>
                    <span className="num">{formatCount(total)}</span> {resultsWord} ·{" "}
                  </>
                )}
                {inStock ? "In stock · lowest price in any condition" : "Including out of stock"}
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
            <FilterPanel state={state} onChange={update} onHide={() => setFiltersHidden(true)} />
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
            <FilterPanel state={state} onChange={update} />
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
          ) : data.cards.length === 0 ? (
            <EmptyState title={inStock ? "Nothing in stock matches" : "No cards match these filters"}>
              <p>
                {inStock
                  ? "Only cards with an in-stock offer checked in the last 24 hours are shown."
                  : chips.length
                    ? "Try removing a filter."
                    : "Try a different spelling, a set name or a collector number."}
              </p>
              <div className={styles.emptyActions}>
                {inStock && (
                  <button type="button" className={styles.primary} onClick={() => update({ inStockOnly: false })}>
                    Include out-of-stock cards
                  </button>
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
                {data.cards.map((c, i) => (
                  <li key={c.id}>
                    <ProductCard card={c} eagerImage={i < 8} />
                  </li>
                ))}
              </ul>
              <div className={styles.footer}>
                <Pagination page={page} totalPages={totalPages} hrefFor={p => searchHref({ ...state, page: p })} />
                <p className={styles.pageInfo}>
                  <span className="num">{formatCount((page - 1) * PAGE_SIZE + 1)}</span>–
                  <span className="num">{formatCount((page - 1) * PAGE_SIZE + data.cards.length)}</span> of{" "}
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
