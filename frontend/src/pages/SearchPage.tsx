import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useSearch } from "../api/queries";
import { ProductCard } from "../components/ProductCard";
import { Pagination } from "../components/Pagination";
import { EmptyState, ErrorState, Skeleton } from "../components/States";
import { CONDITION_LABELS, DOMAIN_LABELS, formatCount, gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import {
  PAGE_SIZE,
  SORT_LABELS,
  SORTS,
  effectiveSort,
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

export function filterChips(s: SearchState): Chip[] {
  const chips: Chip[] = [];
  const usd = (c: number) => formatCents(c, "USD") ?? String(c);
  if (s.domain) chips.push({ key: "domain", label: DOMAIN_LABELS[s.domain] ?? s.domain, remove: { domain: undefined } });
  if (s.category) chips.push({ key: "category", label: s.category === "SEALED" ? "Sealed" : "Singles", remove: { category: undefined } });
  if (s.game) chips.push({ key: "game", label: gameLabel(s.game), remove: { game: undefined } });
  if (s.inStockOnly) chips.push({ key: "inStockOnly", label: "In stock", remove: { inStockOnly: undefined } });
  if (s.condition) chips.push({ key: "condition", label: CONDITION_LABELS[s.condition] ?? s.condition, remove: { condition: undefined } });
  if (s.isGraded !== undefined) chips.push({ key: "isGraded", label: s.isGraded ? "Graded" : "Ungraded", remove: { isGraded: undefined } });
  if (s.gradingCompany) chips.push({ key: "gradingCompany", label: s.gradingCompany, remove: { gradingCompany: undefined } });
  if (s.grade) chips.push({ key: "grade", label: `Grade ${s.grade}`, remove: { grade: undefined } });
  if (s.minPriceCents !== undefined) chips.push({ key: "min", label: `Min ${usd(s.minPriceCents)}`, remove: { minPriceCents: undefined } });
  if (s.maxPriceCents !== undefined) chips.push({ key: "max", label: `Max ${usd(s.maxPriceCents)}`, remove: { maxPriceCents: undefined } });
  if (s.set) chips.push({ key: "set", label: `Set: ${s.set}`, remove: { set: undefined } });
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
  const sort = effectiveSort(state);
  const chips = filterChips(state);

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
  const sortOptions = SORTS.filter(s => s !== "relevance" || state.q);
  const data = result.data;
  const total = data?.pagination.total ?? 0;
  const totalPages = data?.pagination.totalPages ?? 0;

  return (
    <div className={`page ${styles.layout}`}>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title} ref={resultsRef} tabIndex={-1}>
            {heading(state)}
          </h1>
          <p className={styles.count} aria-live="polite">
            {data ? (
              <>
                <span className="num">{formatCount(total)}</span> {total === 1 ? "result" : "results"}
                {result.isFetching && <span className={styles.updating}> · updating…</span>}
              </>
            ) : result.isPending ? (
              "Loading results…"
            ) : null}
          </p>
        </div>
        <label className={styles.sort}>
          <span>Sort</span>
          <select value={sort} onChange={e => update({ sort: e.target.value as Sort })}>
            {sortOptions.map(s => (
              <option key={s} value={s}>
                {SORT_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className={styles.toolbar}>
        <button
          type="button"
          className={styles.filterButton}
          onClick={() => drawerRef.current?.showModal()}
          aria-haspopup="dialog"
        >
          Filters{chips.length ? ` (${chips.length})` : ""}
        </button>
        {chips.length > 0 && (
          <ul role="list" className={styles.chips} aria-label="Applied filters">
            {chips.map(c => (
              <li key={c.key}>
                <button
                  type="button"
                  className={styles.chip}
                  onClick={() => update(c.remove)}
                  aria-label={`Remove filter ${c.label}`}
                >
                  {c.label}
                  <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
            <li>
              <button type="button" className={styles.clear} onClick={() => navigate(searchHref(state.q ? { q: state.q } : {}))}>
                Clear all
              </button>
            </li>
          </ul>
        )}
      </div>

      <aside className={styles.sidebar} aria-label="Filters">
        <FilterPanel state={state} onChange={update} />
      </aside>

      <dialog ref={drawerRef} className={styles.drawer} aria-label="Filters">
        <div className={styles.drawerHead}>
          <h2>Filters</h2>
          <button type="button" className={styles.close} onClick={() => drawerRef.current?.close()}>
            Done
          </button>
        </div>
        <FilterPanel state={state} onChange={update} />
      </dialog>

      <section className={styles.results} aria-label="Search results" aria-busy={result.isFetching}>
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
          <EmptyState title="No cards match these filters">
            <p>
              {chips.length ? "Try removing a filter" : "Try a different spelling, a set name or a collector number"}.
              {state.inStockOnly && " In-stock results only include offers checked in the last 24 hours."}
            </p>
          </EmptyState>
        ) : (
          <>
            {result.isError && <ErrorState error={result.error} onRetry={() => void result.refetch()} compact />}
            <ul role="list" className={`${styles.grid} ${result.isPlaceholderData ? styles.stale : ""}`}>
              {data.cards.map((c, i) => (
                <li key={c.id}>
                  <ProductCard card={c} eagerImage={i < 4} />
                </li>
              ))}
            </ul>
            <div className={styles.footer}>
              <p className={styles.pageInfo}>
                Showing <span className="num">{formatCount((page - 1) * PAGE_SIZE + 1)}</span>–
                <span className="num">{formatCount((page - 1) * PAGE_SIZE + data.cards.length)}</span> of{" "}
                {plural(total, "result")}
              </p>
              <Pagination page={page} totalPages={totalPages} hrefFor={p => searchHref({ ...state, page: p })} />
            </div>
          </>
        )}
      </section>
    </div>
  );
}
