import { useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useSuggestions } from "../api/queries";
import { formatCount, gameLabel } from "../lib/format";
import { searchHref } from "../lib/searchState";
import { useDebouncedValue } from "../lib/useDebouncedValue";
import styles from "./SearchBox.module.css";

interface Props {
  variant: "hero" | "compact";
  initialQuery?: string;
  autoFocus?: boolean;
}

type Option =
  | { kind: "didYouMean"; text: string }
  | { kind: "suggestion"; text: string; game: string; itemCount: number };

export const SUGGEST_DEBOUNCE_MS = 200;

export function SearchBox({ variant, initialQuery = "", autoFocus = false }: Props) {
  const navigate = useNavigate();
  const [value, setValue] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const labelId = useId();
  const debounced = useDebouncedValue(value, SUGGEST_DEBOUNCE_MS);
  const suggestions = useSuggestions(debounced);

  // Results are only shown for the text currently in the box: a response for an
  // older keystroke (still in flight or cached) is never displayed.
  const isCurrent = debounced.trim() === value.trim();
  const options = useMemo<Option[]>(() => {
    const data = suggestions.data;
    if (!data || !isCurrent) return [];
    const out: Option[] = [];
    if (data.didYouMean && data.didYouMean.toLowerCase() !== value.trim().toLowerCase()) {
      out.push({ kind: "didYouMean", text: data.didYouMean });
    }
    for (const s of data.suggestions) out.push({ kind: "suggestion", text: s.text, game: s.game, itemCount: s.itemCount });
    return out;
  }, [suggestions.data, isCurrent, value]);

  const showList = open && value.trim().length >= 2;
  const loading = showList && (suggestions.isFetching || !isCurrent) && options.length === 0;
  const failed = showList && isCurrent && suggestions.isError;

  function go(option: Option | null) {
    const q = (option ? option.text : value).trim();
    setOpen(false);
    setActive(-1);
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
        setOpen(false);
        setActive(-1);
      }
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  const activeId = active >= 0 && showList && options[active] ? `${listId}-opt-${active}` : undefined;

  return (
    <form role="search" className={`${styles.form} ${styles[variant]}`} onSubmit={onSubmit} aria-labelledby={labelId}>
      <span id={labelId} className="visually-hidden">
        Search trading cards
      </span>
      <div className={styles.field}>
        <svg className={styles.icon} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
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
          placeholder={variant === "hero" ? "Card name, set or number" : "Search cards"}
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
        {variant === "hero" && (
          <button type="submit" className={styles.submit}>
            Search
          </button>
        )}
        {variant === "compact" && (
          <button type="submit" className={styles.submitCompact} aria-label="Search">
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>

      <div className={styles.popover} hidden={!showList}>
        <ul id={listId} role="listbox" aria-label="Search suggestions" className={styles.list}>
          {options.map((o, i) => (
            <li
              key={`${o.kind}-${o.text}-${o.kind === "suggestion" ? o.game : ""}`}
              id={`${listId}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              className={styles.option}
              data-active={i === active || undefined}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => go(o)}
            >
              {o.kind === "didYouMean" ? (
                <span className={styles.didYouMean}>
                  Did you mean <strong>{o.text}</strong>?
                </span>
              ) : (
                <>
                  <span className={styles.optText}>{o.text}</span>
                  <span className={styles.optMeta}>
                    {gameLabel(o.game)} · <span className="num">{formatCount(o.itemCount)}</span>{" "}
                    {o.itemCount === 1 ? "item" : "items"}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
        {loading && <p className={styles.status}>Searching…</p>}
        {failed && <p className={styles.status}>Suggestions are unavailable. Press Enter to search.</p>}
        {showList && isCurrent && !loading && !failed && suggestions.isSuccess && options.length === 0 && (
          <p className={styles.status}>No suggestions. Press Enter to search all cards.</p>
        )}
      </div>
    </form>
  );
}
