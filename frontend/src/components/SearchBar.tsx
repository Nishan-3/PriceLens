import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Search, Sparkles } from "lucide-react";
import { fetchCardSuggestions } from "../lib/apiClient";
import { formatGameLabel } from "../lib/format";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import type {
  CardSearchSuggestionItem,
  CollectibleDomain,
  ProductCategory,
} from "../types/api";

interface SearchBarProps {
  inputId: string;
  value?: string;
  onValueChange?: (value: string) => void;
  initialValue?: string;
  onSubmitSearch: (normalizedQuery: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  showSubmitButton?: boolean;
  submitButtonLabel?: string;
  variant?: "hero" | "header" | "toolbar";
  domain?: CollectibleDomain;
  game?: string;
  category?: ProductCategory;
}

function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function SearchBar({
  inputId,
  value,
  onValueChange,
  initialValue = "",
  onSubmitSearch,
  placeholder = "Search cards, sets, numbers...",
  ariaLabel = "Search cards",
  showSubmitButton = false,
  submitButtonLabel = "Search",
  variant = "toolbar",
  domain,
  game,
  category,
}: SearchBarProps) {
  const [internalValue, setInternalValue] = useState(initialValue);
  const currentValue = value !== undefined ? value : internalValue;

  const setInputValue = (next: string) => {
    if (value === undefined) {
      setInternalValue(next);
    }
    onValueChange?.(next);
  };

  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const normalizedForSuggestions = normalizeWhitespace(currentValue);
  const debouncedQuery = useDebouncedValue(normalizedForSuggestions, 250);
  const canQuerySuggestions = isOpen && debouncedQuery.length >= 2;

  const { data, isFetching } = useQuery({
    queryKey: [
      "card-suggestions",
      debouncedQuery,
      domain ?? "",
      game ?? "",
      category ?? "",
    ],
    queryFn: ({ signal }) =>
      fetchCardSuggestions(
        {
          q: debouncedQuery,
          domain,
          game,
          category,
          limit: 8,
        },
        signal,
      ),
    enabled: canQuerySuggestions,
    staleTime: 60_000,
    retry: false,
  });

  const suggestions: CardSearchSuggestionItem[] =
    normalizedForSuggestions.length >= 2 ? (data?.suggestions ?? []) : [];
  const didYouMean =
    normalizedForSuggestions.length >= 2 ? (data?.didYouMean ?? null) : null;

  useEffect(() => {
    setActiveIndex(-1);
  }, [debouncedQuery, suggestions.length]);

  useEffect(() => {
    function handleOutsidePointer(event: MouseEvent | TouchEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener("mousedown", handleOutsidePointer);
    document.addEventListener("touchstart", handleOutsidePointer);
    return () => {
      document.removeEventListener("mousedown", handleOutsidePointer);
      document.removeEventListener("touchstart", handleOutsidePointer);
    };
  }, []);

  const showDropdown =
    isOpen &&
    normalizedForSuggestions.length >= 2 &&
    (suggestions.length > 0 || Boolean(didYouMean));

  function selectSuggestion(text: string) {
    const normalized = normalizeWhitespace(text);
    setInputValue(normalized);
    setIsOpen(false);
    setActiveIndex(-1);
    onSubmitSearch(normalized);
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    if (showDropdown && activeIndex >= 0 && suggestions[activeIndex]) {
      selectSuggestion(suggestions[activeIndex]!.text);
      return;
    }
    setIsOpen(false);
    setActiveIndex(-1);
    onSubmitSearch(normalizeWhitespace(currentValue));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      if (isOpen) {
        event.preventDefault();
        setIsOpen(false);
        setActiveIndex(-1);
      }
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        if (suggestions.length > 0) {
          setActiveIndex(0);
        }
        return;
      }
      if (suggestions.length > 0) {
        setActiveIndex(prev => (prev + 1) % suggestions.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      if (suggestions.length === 0) return;
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(suggestions.length - 1);
        return;
      }
      setActiveIndex(prev =>
        prev <= 0 ? suggestions.length - 1 : prev - 1,
      );
      return;
    }

    if (event.key === "Enter" && showDropdown && activeIndex >= 0) {
      const selected = suggestions[activeIndex];
      if (selected) {
        event.preventDefault();
        selectSuggestion(selected.text);
      }
    }
  }

  const inputClassName =
    variant === "hero"
      ? "w-full rounded-xl border border-slate-300 bg-white py-3 pl-11 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
      : variant === "header"
        ? "w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
        : "w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none";

  const iconClassName =
    variant === "hero"
      ? "pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400"
      : variant === "header"
        ? "pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
        : "pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400";

  const formClassName =
    variant === "hero"
      ? "flex flex-col gap-3 sm:flex-row"
      : variant === "header"
        ? "flex w-full max-w-md items-center gap-2 sm:w-auto sm:flex-1"
        : "w-full";

  const buttonClassName =
    variant === "hero"
      ? "inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white hover:bg-indigo-700"
      : "rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700";

  return (
    <div ref={containerRef} className="relative w-full">
      <form onSubmit={handleFormSubmit} className={formClassName} role="search">
        <label htmlFor={inputId} className="sr-only">
          {ariaLabel}
        </label>
        <div className="relative flex-1">
          <Search className={iconClassName} aria-hidden="true" />
          <input
            id={inputId}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showDropdown}
            aria-controls={showDropdown ? listboxId : undefined}
            aria-activedescendant={
              showDropdown && activeIndex >= 0
                ? `${listboxId}-option-${activeIndex}`
                : undefined
            }
            autoComplete="off"
            value={currentValue}
            onFocus={() => {
              if (normalizeWhitespace(currentValue).length >= 2) {
                setIsOpen(true);
              }
            }}
            onChange={e => {
              const next = e.target.value;
              setInputValue(next);
              setIsOpen(normalizeWhitespace(next).length >= 2);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={inputClassName}
          />
        </div>
        {showSubmitButton && (
          <button type="submit" className={buttonClassName}>
            <span>{submitButtonLabel}</span>
            {variant === "hero" && (
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        )}
      </form>

      {showDropdown && (
        <div className="absolute left-0 right-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white text-left shadow-lg">
          {didYouMean && (
            <div className="flex items-center justify-between border-b border-slate-100 bg-indigo-50/70 px-3.5 py-2 text-xs">
              <span className="flex items-center gap-1.5 text-slate-700">
                <Sparkles className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
                <span>Did you mean</span>
                <button
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => selectSuggestion(didYouMean)}
                  className="font-semibold text-indigo-700 underline hover:text-indigo-900"
                >
                  {didYouMean}
                </button>
                <span>?</span>
              </span>
              {isFetching && (
                <span className="text-[11px] text-slate-400">Updating…</span>
              )}
            </div>
          )}

          <ul
            id={listboxId}
            role="listbox"
            aria-label="Search suggestions"
            className="max-h-72 divide-y divide-slate-100 overflow-y-auto py-1"
          >
            {suggestions.map((item, index) => {
              const isSelected = index === activeIndex;
              return (
                <li
                  key={item.normalizedText}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  aria-selected={isSelected}
                >
                  <button
                    type="button"
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => selectSuggestion(item.text)}
                    className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-sm transition-colors ${
                      isSelected
                        ? "bg-indigo-50 text-indigo-950"
                        : "text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Search
                        className="h-3.5 w-3.5 shrink-0 text-slate-400"
                        aria-hidden="true"
                      />
                      <span className="truncate font-medium">{item.text}</span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {item.itemCount > 1 && (
                        <span className="text-[11px] tabular-nums text-slate-400">
                          {item.itemCount} prints
                        </span>
                      )}
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                        {formatGameLabel(item.game)}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
