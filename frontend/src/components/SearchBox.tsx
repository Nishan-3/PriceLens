import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useSearch, useSuggestions } from "../api/queries";
import type { CatalogItem } from "../api/types";
import { formatCount, gameLabel } from "../lib/format";
import { formatCents } from "../lib/money";
import { searchHref } from "../lib/searchState";
import { useDebouncedValue } from "../lib/useDebouncedValue";
import { CardImage } from "./CardImage";
import { displayTitle } from "../lib/title";
import { PriceStatus, itemHref } from "./ProductCard";
import styles from "./SearchBox.module.css";

interface Props {
  initialQuery?: string;
  autoFocus?: boolean;
  /** "hero" is the large homepage field; "header" is the compact one on every other page. */
  size?: "header" | "hero";
}

/** Bold the part of a suggestion that matches what was typed (prefix match only). */
function Highlight({ text, typed }: { text: string; typed: string }) {
  const t = typed.trim();
  if (t && text.toLowerCase().startsWith(t.toLowerCase())) {
    return (
      <>
        <strong className={styles.match}>{text.slice(0, t.length)}</strong>
        {text.slice(t.length)}
      </>
    );
  }
  return <>{text}</>;
}

type Option =
  | { kind: "didYouMean"; text: string }
  | { kind: "suggestion"; text: string; game: string; itemCount: number }
  | { kind: "product"; card: CatalogItem }
  | { kind: "all"; text: string; total: number };

export const SUGGEST_DEBOUNCE_MS = 200;
const MATCH_LIMIT = 4;

function optionKey(o: Option): string {
  if (o.kind === "product") return `p-${o.card.id}`;
  if (o.kind === "suggestion") return `s-${o.text}-${o.game}`;
  return `${o.kind}-${o.text}`;
}

export function SearchBox({ initialQuery = "", autoFocus = false, size = "header" }: Props) {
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
  // Matching cards are an independent request: if it is slow or fails, suggestions and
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
    const prod: Option[] = (m?.items ?? []).map(card => ({ kind: "product", card }));
    const seeAll: Option[] = m && m.pagination.total > m.items.length ? [{ kind: "all", text: matchTerm, total: m.pagination.total }] : [];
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
      navigate(itemHref(option.card));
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

  // The list scrolls when it is taller than the space below the field; keep the row chosen by keyboard in view.
  useEffect(() => {
    if (active >= 0) document.getElementById(`${listId}-opt-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, listId]);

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
          No exact match for “{value.trim()}”. Did you mean <span className={styles.dymTerm}>{o.text}</span>?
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
          <span className={styles.optText}>
            <Highlight text={o.text} typed={value} />
          </span>
          <span className={styles.optGame}>in {gameLabel(o.game)}</span>
          <span className={styles.optMeta}>
            <span className="num">{formatCount(o.itemCount)}</span> {o.itemCount === 1 ? "product" : "products"}
          </span>
        </div>
      );
    }
    if (o.kind === "product") {
      const c = o.card;
      const price = c.price && formatCents(c.price.cents, c.price.currency);
      return (
        <div key={optionKey(o)} {...common} className={styles.product}>
          <span className={styles.productImg}>
            <CardImage item={c} size="thumb" />
          </span>
          <span className={styles.productBody}>
            <span className={styles.optText}>{displayTitle(c).name}</span>
            <span className={styles.optMeta}>{displayTitle(c).line}</span>
          </span>
          {price && (
            <span className={styles.productPrice}>
              <span className="num">{price}</span>
              <span className={styles.productStores}>
                <PriceStatus item={c} />
              </span>
            </span>
          )}
        </div>
      );
    }
    return (
      <div key={optionKey(o)} {...common} className={styles.seeAll}>
        <span>
          See all <span className="num">{formatCount(o.total)}</span> results for “{o.text}”
        </span>
        <span className={styles.enter} aria-hidden="true">
          Enter
        </span>
      </div>
    );
  };

  const hasAny = options.length > 0;

  return (
    <form role="search" className={`${styles.form} ${size === "hero" ? styles.hero : ""}`} onSubmit={onSubmit} aria-labelledby={labelId}>
      <span id={labelId} className="visually-hidden">
        Search trading cards
      </span>
      <div className={styles.field}>
        <svg className={styles.icon} width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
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
          placeholder={size === "hero" ? "Card, set or number" : "Search cards or sets"}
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
          {named.length > 0 && (
            <div role="group" aria-labelledby={`${listId}-g1`}>
              <p id={`${listId}-g1`} role="presentation" className={styles.groupHead}>
                Names
              </p>
              {named.map(renderOption)}
            </div>
          )}
          {products.length > 0 && (
            <div role="group" aria-labelledby={`${listId}-g2`} className={styles.groupProducts}>
              <p id={`${listId}-g2`} role="presentation" className={styles.groupHead}>
                Products
              </p>
              {products.map(renderOption)}
            </div>
          )}
          {all.map(renderOption)}
        </div>
        {loading && (
          <p className={styles.status} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            Searching…
          </p>
        )}
        {failed && (
          <div className={styles.statusBox} role="status">
            <p className={styles.statusTitle}>Suggestions aren't loading right now</p>
            <p>Press Enter to search for “{value.trim()}”.</p>
          </div>
        )}
        {showList && isCurrent && !loading && !failed && suggestions.isSuccess && !hasAny && (
          <div className={styles.statusBox} role="status">
            <p className={styles.statusTitle}>No matches for “{value.trim()}”</p>
            <p>Check the spelling, or try a set name or collector number such as 10/62. Press Enter to search anyway.</p>
          </div>
        )}
      </div>
    </form>
  );
}
