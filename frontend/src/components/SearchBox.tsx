import { useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useSearch, useSuggestions } from "../api/queries";
import type { CardSummary } from "../api/types";
import { formatCount, gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { searchHref } from "../lib/searchState";
import { useDebouncedValue } from "../lib/useDebouncedValue";
import { CardImage } from "./CardImage";
import { cleanSetName } from "./ProductCard";
import styles from "./SearchBox.module.css";

interface Props {
  initialQuery?: string;
  autoFocus?: boolean;
}

type Option =
  | { kind: "didYouMean"; text: string }
  | { kind: "suggestion"; text: string; game: string; itemCount: number }
  | { kind: "product"; card: CardSummary }
  | { kind: "all"; text: string; total: number };

export const SUGGEST_DEBOUNCE_MS = 200;
const MATCH_LIMIT = 3;

function optionKey(o: Option): string {
  if (o.kind === "product") return `p-${o.card.id}`;
  if (o.kind === "suggestion") return `s-${o.text}-${o.game}`;
  return `${o.kind}-${o.text}`;
}

export function SearchBox({ initialQuery = "", autoFocus = false }: Props) {
  const navigate = useNavigate();
  const [value, setValue] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const labelId = useId();
  const debounced = useDebouncedValue(value, SUGGEST_DEBOUNCE_MS);
  const trimmed = debounced.trim();
  const showList = open && value.trim().length >= 2;
  const suggestions = useSuggestions(debounced);
  // Results are only shown for the text currently in the box: a response for an
  // older keystroke (still in flight or cached) is never displayed.
  const isCurrent = trimmed === value.trim();
  // In-stock matches are an independent request: if it is slow or fails, suggestions and
  // plain search still work. For a likely typo they follow the API's "did you mean".
  const corrected = isCurrent && suggestions.data?.query.trim() === trimmed ? suggestions.data.didYouMean : null;
  const matchTerm = corrected ?? trimmed;
  const matches = useSearch({ q: matchTerm }, { limit: MATCH_LIMIT, enabled: showList && trimmed.length >= 2 });
  const { didYouMean, named, products, all } = useMemo(() => {
    const data = isCurrent ? suggestions.data : undefined;
    const dym: Option[] =
      data?.didYouMean && data.didYouMean.toLowerCase() !== value.trim().toLowerCase()
        ? [{ kind: "didYouMean", text: data.didYouMean }]
        : [];
    const sug: Option[] = (data?.suggestions ?? []).map(s => ({
      kind: "suggestion",
      text: s.text,
      game: s.game,
      itemCount: s.itemCount,
    }));
    const m = isCurrent && matches.data && !matches.isPlaceholderData ? matches.data : undefined;
    const prod: Option[] = (m?.cards ?? []).map(card => ({ kind: "product", card }));
    const seeAll: Option[] = m && m.pagination.total > m.cards.length ? [{ kind: "all", text: matchTerm, total: m.pagination.total }] : [];
    return { didYouMean: dym, named: sug, products: prod, all: seeAll };
  }, [suggestions.data, matches.data, matches.isPlaceholderData, isCurrent, value, matchTerm]);
  const options = useMemo(() => [...didYouMean, ...named, ...products, ...all], [didYouMean, named, products, all]);

  const loading = showList && (suggestions.isFetching || !isCurrent) && named.length === 0 && didYouMean.length === 0;
  const failed = showList && isCurrent && suggestions.isError;

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function go(option: Option | null) {
    close();
    if (option?.kind === "product") {
      inputRef.current?.blur();
      navigate(`/cards/${encodeURIComponent(option.card.id)}`);
      return;
    }
    const q = (option && option.kind !== "all" ? option.text : option?.text ?? value).trim();
    if (!q) return;
    setValue(q);
    inputRef.current?.blur();
    navigate(searchHref(option?.kind === "suggestion" ? { q, game: option.game } : { q }));
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    go(active >= 0 ? (options[active] ?? null) : null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      if (options.length) setActive(i => (i + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (options.length) setActive(i => (i <= 0 ? options.length - 1 : i - 1));
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        close();
      }
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  const activeId = active >= 0 && showList && options[active] ? `${listId}-opt-${active}` : undefined;
  const renderOption = (o: Option) => {
    const i = options.indexOf(o);
    const common = {
      id: `${listId}-opt-${i}`,
      role: "option" as const,
      "aria-selected": i === active,
      "data-active": i === active || undefined,
      onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
      onMouseEnter: () => setActive(i),
      onClick: () => go(o),
    };
    if (o.kind === "didYouMean") {
      return (
        <div key={optionKey(o)} {...common} className={styles.didYouMean}>
          Did you mean <strong>{o.text}</strong>?
        </div>
      );
    }
    if (o.kind === "suggestion") {
      return (
        <div key={optionKey(o)} {...common} className={styles.option}>
          <svg className={styles.optIcon} width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span className={styles.optText}>{o.text}</span>
          <span className={styles.optMeta}>
            {gameLabel(o.game)} · <span className="num">{formatCount(o.itemCount)}</span> {o.itemCount === 1 ? "item" : "items"}
          </span>
        </div>
      );
    }
    if (o.kind === "product") {
      const c = o.card;
      const price = formatCents(c.lowestInStockPriceCents, c.lowestInStockCurrency);
      return (
        <div key={optionKey(o)} {...common} className={styles.product}>
          <span className={styles.productImg}>
            <CardImage src={c.imageUrl} alt="" size="thumb" />
          </span>
          <span className={styles.productBody}>
            <span className={styles.optText}>{c.name}</span>
            <span className={styles.optMeta}>
              {[cleanSetName(c), c.collectorNumber].filter(Boolean).join(" · ")}
            </span>
          </span>
          {price && (
            <span className={styles.productPrice}>
              <span className="num">{price}</span>
              <span className={styles.productStores}>{plural(c.retailerCount, "store")}</span>
            </span>
          )}
        </div>
      );
    }
    return (
      <div key={optionKey(o)} {...common} className={styles.seeAll}>
        See all <span className="num">{formatCount(o.total)}</span> in-stock results for “{o.text}”
      </div>
    );
  };

  const hasAny = options.length > 0;

  return (
    <form role="search" className={styles.form} onSubmit={onSubmit} aria-labelledby={labelId}>
      <span id={labelId} className="visually-hidden">
        Search trading cards
      </span>
      <div className={styles.field}>
        <svg className={styles.icon} width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          className={styles.input}
          type="search"
          name="q"
          value={value}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          placeholder="Search cards, sets, collector numbers"
          role="combobox"
          aria-label="Search trading cards"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={activeId}
          onChange={e => {
            setValue(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className={styles.submit}>
          Search
        </button>
      </div>

      <div className={styles.popover} hidden={!showList}>
        <div id={listId} role="listbox" aria-label="Search suggestions" className={styles.list} hidden={!hasAny}>
          {didYouMean.map(renderOption)}
          <div role="presentation" className={styles.columns} data-single={products.length === 0 || undefined}>
            {named.length > 0 && (
              <div role="group" aria-labelledby={`${listId}-g1`} className={styles.col}>
                <p id={`${listId}-g1`} role="presentation" className={styles.colHead}>
                  Suggestions
                </p>
                {named.map(renderOption)}
              </div>
            )}
            {products.length > 0 && (
              <div role="group" aria-labelledby={`${listId}-g2`} className={`${styles.col} ${styles.colAlt}`}>
                <p id={`${listId}-g2`} role="presentation" className={styles.colHead}>
                  In stock now
                </p>
                {products.map(renderOption)}
                {all.map(renderOption)}
              </div>
            )}
          </div>
        </div>
        {loading && <p className={styles.status}>Searching…</p>}
        {failed && <p className={styles.status}>Suggestions are unavailable. Press Enter to search.</p>}
        {showList && isCurrent && !loading && !failed && suggestions.isSuccess && !hasAny && (
          <p className={styles.status}>No suggestions. Press Enter to search all cards.</p>
        )}
        {hasAny && (
          <p className={styles.hints} aria-hidden="true">
            <kbd>↑</kbd>
            <kbd>↓</kbd> to move · <kbd>Enter</kbd> to open · <kbd>Esc</kbd> to close
          </p>
        )}
      </div>
    </form>
  );
}
