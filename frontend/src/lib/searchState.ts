import { isBeta, type QueryParams } from "../api/client";

/**
 * URL ⇄ search-state mapping. Keys are exactly the catalog API's parameter names, so the URL is
 * shareable and the API never receives unknown keys (which it rejects with 400). Invalid values in
 * a hand-edited URL are dropped.
 */

export const DOMAINS = ["TCG", "SPORTS", "NON_SPORTS"] as const;
export const CATEGORIES = ["SINGLE", "SEALED"] as const;
export const CONDITIONS = ["NM", "LP", "MP", "HP", "DMG", "UNKNOWN"] as const;
export const GRADERS = ["PSA", "BGS", "CGC", "SGC"] as const;
/** How a copy was printed; names used by the API. */
export const PRINTINGS = ["FOIL", "BORDERLESS", "EXTENDED", "SHOWCASE", "FULL_ART", "SERIALIZED", "PROMO"] as const;
/** Two ways to browse the hosted catalog, where most cards have no store price yet. */
export const VIEWS = ["priced", "all"] as const;
export const SORTS = ["relevance", "popular", "price_asc", "price_desc", "name_asc"] as const;

export type Printing = (typeof PRINTINGS)[number];
export type View = (typeof VIEWS)[number];
export type Sort = (typeof SORTS)[number];
export type ConditionFilter = (typeof CONDITIONS)[number] | (typeof GRADERS)[number];

export const SORT_LABELS: Record<Sort, string> = {
  relevance: "Best match",
  popular: "Most stores",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
  name_asc: "Name: A to Z",
};

export interface SearchState {
  q?: string;
  domain?: (typeof DOMAINS)[number];
  game?: string;
  category?: (typeof CATEGORIES)[number];
  set?: string;
  /** A raw condition, or a grading company for graded copies. */
  condition?: ConditionFilter;
  printing?: Printing;
  /** Left out when it is the default for the page. */
  view?: View;
  /** 2 = only cards listed by two or more stores. */
  minStores?: number;
  /** Only cards with an in-stock offer checked in the last 24 hours. */
  inStock?: true;
  minPriceCents?: number;
  maxPriceCents?: number;
  sort?: Sort;
  page?: number;
}

export const PAGE_SIZE = 24;
const MAX_PAGE = 1_000_000;

/** Browsing starts with what can be bought. A search looks everywhere, with priced products ranked first. */
export function defaultView(s: SearchState): View {
  return isBeta() && !s.q ? "priced" : "all";
}

export function viewOf(s: SearchState): View {
  return s.view ?? defaultView(s);
}

function oneOf<T extends string>(values: readonly T[], raw: string | null): T | undefined {
  return raw !== null && (values as readonly string[]).includes(raw) ? (raw as T) : undefined;
}

function text(raw: string | null, max = 200): string | undefined {
  const v = raw?.trim();
  return v ? v.slice(0, max) : undefined;
}

function int(raw: string | null, min: number, max: number): number | undefined {
  if (raw === null || !/^\d{1,12}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= min && n <= max ? n : undefined;
}

export function parseSearchParams(sp: URLSearchParams): SearchState {
  const s: SearchState = {};
  const assign = <K extends keyof SearchState>(k: K, v: SearchState[K] | undefined) => {
    if (v !== undefined) s[k] = v;
  };
  assign("q", text(sp.get("q")));
  assign("domain", oneOf(DOMAINS, sp.get("domain")));
  const game = sp.get("game");
  if (game && /^[A-Z0-9_]{2,40}$/.test(game)) s.game = game;
  assign("category", oneOf(CATEGORIES, sp.get("category")));
  assign("set", text(sp.get("set")));
  assign("condition", oneOf<ConditionFilter>([...CONDITIONS, ...GRADERS], sp.get("condition")));
  assign("printing", oneOf(PRINTINGS, sp.get("printing")));
  const view = oneOf(VIEWS, sp.get("view"));
  if (view && view !== defaultView(s)) s.view = view;
  assign("minStores", int(sp.get("minStores"), 2, 1000));
  if (sp.get("inStock") === "true") s.inStock = true;
  assign("minPriceCents", int(sp.get("minPriceCents"), 0, Number.MAX_SAFE_INTEGER));
  assign("maxPriceCents", int(sp.get("maxPriceCents"), 0, Number.MAX_SAFE_INTEGER));
  const sort = oneOf(SORTS, sp.get("sort"));
  // `relevance` is only meaningful with a query.
  if (sort && !(sort === "relevance" && !s.q)) s.sort = sort;
  assign("page", int(sp.get("page"), 2, MAX_PAGE));
  if (s.minPriceCents !== undefined && s.maxPriceCents !== undefined && s.minPriceCents > s.maxPriceCents) delete s.maxPriceCents;
  return s;
}

const ORDER: (keyof SearchState)[] = [
  "q", "domain", "game", "category", "set", "condition", "printing", "minStores", "inStock", "minPriceCents", "maxPriceCents", "sort", "view", "page",
];

/** Canonical, stable URL query string for a state (used for links and history). */
export function toSearchParams(s: SearchState): URLSearchParams {
  const sp = new URLSearchParams();
  for (const key of ORDER) {
    const v = s[key];
    if (v === undefined || v === "" || (key === "page" && v === 1)) continue;
    sp.set(key, String(v));
  }
  return sp;
}

export function searchHref(s: SearchState): string {
  const qs = toSearchParams(s).toString();
  return qs ? `/search?${qs}` : "/search";
}

/** Parameters sent to GET /api/catalog/search. */
export function toApiParams(s: SearchState, limit: number = PAGE_SIZE): QueryParams {
  const { view, ...filters } = s;
  return { ...filters, ...((view ?? defaultView(s)) === "priced" && !s.minStores && { minStores: 1 }), page: s.page ?? 1, limit };
}

/** Changing any filter resets pagination; changing only `page` keeps the rest. */
export function withChange(s: SearchState, patch: Partial<SearchState>): SearchState {
  const next: SearchState = { ...s, ...patch };
  for (const k of Object.keys(patch) as (keyof SearchState)[]) {
    if (patch[k] === undefined) delete next[k];
  }
  if (!("page" in patch)) delete next.page;
  if (next.view === defaultView(next)) delete next.view;
  if (next.sort === "relevance" && !next.q) delete next.sort;
  return next;
}

/** The order the API uses when none is chosen. Without any multi-store card, the most valuable products lead. */
export function effectiveSort(s: SearchState, multiStore = true): Sort {
  return s.sort ?? (s.q ? "relevance" : multiStore ? "popular" : "price_desc");
}

export type NavKey = "SINGLE" | "SEALED" | "SPORTS" | "ALL";

/** Active top-level entries. Sports and Sealed are independent, so sealed sports products mark both. */
export function activeNav(s: SearchState): NavKey[] {
  const keys: NavKey[] = [];
  if (s.domain === "SPORTS") keys.push("SPORTS");
  if (s.category) keys.push(s.category);
  if (!keys.length && s.view === "all" && !s.q) keys.push("ALL");
  return keys;
}
