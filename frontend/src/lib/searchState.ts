import type { QueryParams } from "../api/client";

/**
 * URL ⇄ search-state mapping. Keys are exactly the backend's documented `/api/cards`
 * parameter names, so the URL is shareable and the API never receives unknown keys
 * (which it rejects with 400). Invalid values in a hand-edited URL are dropped.
 */

export const DOMAINS = ["TCG", "SPORTS", "NON_SPORTS"] as const;
export const CATEGORIES = ["SINGLE", "SEALED"] as const;
export const CONDITIONS = ["NM", "LP", "MP", "HP", "DMG", "SEALED", "UNKNOWN"] as const;
export const GRADING_COMPANIES = ["PSA", "BGS", "CGC", "SGC", "TAG", "ACE", "OTHER"] as const;
export const SORTS = [
  "relevance",
  "available_first",
  "price_asc",
  "price_desc",
  "name_asc",
  "name_desc",
  "offers_desc",
  "newest",
] as const;

export type Sort = (typeof SORTS)[number];

export const SORT_LABELS: Record<Sort, string> = {
  relevance: "Best match",
  available_first: "In stock first",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
  name_asc: "Name: A to Z",
  name_desc: "Name: Z to A",
  offers_desc: "Most offers",
  newest: "Newest",
};

export interface SearchState {
  q?: string;
  domain?: (typeof DOMAINS)[number];
  game?: string;
  category?: (typeof CATEGORIES)[number];
  set?: string;
  rarity?: string;
  condition?: (typeof CONDITIONS)[number];
  edition?: string;
  language?: string;
  finish?: string;
  isGraded?: boolean;
  gradingCompany?: (typeof GRADING_COMPANIES)[number];
  grade?: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  /** Defaults to true (fresh, purchasable offers first); only `false` is written to the URL. */
  inStockOnly?: boolean;
  sort?: Sort;
  page?: number;
}

export const PAGE_SIZE = 24;
const MAX_PAGE = 10_000;

function oneOf<T extends string>(values: readonly T[], raw: string | null): T | undefined {
  return raw !== null && (values as readonly string[]).includes(raw) ? (raw as T) : undefined;
}

function text(raw: string | null, max = 200): string | undefined {
  const v = raw?.trim();
  return v ? v.slice(0, max) : undefined;
}

function bool(raw: string | null): boolean | undefined {
  return raw === "true" ? true : raw === "false" ? false : undefined;
}

function cents(raw: string | null): number | undefined {
  if (raw === null || !/^\d{1,12}$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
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
  assign("rarity", text(sp.get("rarity")));
  assign("condition", oneOf(CONDITIONS, sp.get("condition")));
  assign("edition", text(sp.get("edition")));
  assign("language", text(sp.get("language")));
  assign("finish", text(sp.get("finish")));
  assign("isGraded", bool(sp.get("isGraded")));
  assign("gradingCompany", oneOf(GRADING_COMPANIES, sp.get("gradingCompany")));
  assign("grade", text(sp.get("grade"), 10));
  assign("minPriceCents", cents(sp.get("minPriceCents")));
  assign("maxPriceCents", cents(sp.get("maxPriceCents")));
  if (sp.get("inStockOnly") === "false") s.inStockOnly = false;
  const sort = oneOf(SORTS, sp.get("sort"));
  // `relevance` is only meaningful with a query.
  if (sort && !(sort === "relevance" && !s.q)) s.sort = sort;
  const page = Number(sp.get("page"));
  if (Number.isInteger(page) && page > 1 && page <= MAX_PAGE) s.page = page;

  // Constraints the API enforces: grading company requires isGraded !== false, min <= max.
  if (s.isGraded === false) {
    delete s.gradingCompany;
    delete s.grade;
  }
  if (s.minPriceCents !== undefined && s.maxPriceCents !== undefined && s.minPriceCents > s.maxPriceCents) {
    delete s.maxPriceCents;
  }
  return s;
}

const ORDER: (keyof SearchState)[] = [
  "q",
  "domain",
  "game",
  "category",
  "set",
  "rarity",
  "condition",
  "edition",
  "language",
  "finish",
  "isGraded",
  "gradingCompany",
  "grade",
  "minPriceCents",
  "maxPriceCents",
  "inStockOnly",
  "sort",
  "page",
];

/** Canonical, stable URL query string for a state (used for links and history). */
export function toSearchParams(s: SearchState): URLSearchParams {
  const sp = new URLSearchParams();
  for (const key of ORDER) {
    const v = s[key];
    if (v === undefined || v === "" || (key === "page" && v === 1) || (key === "inStockOnly" && v !== false)) continue;
    sp.set(key, String(v));
  }
  return sp;
}

export function searchHref(s: SearchState): string {
  const qs = toSearchParams(s).toString();
  return qs ? `/search?${qs}` : "/search";
}

/** Parameters sent to GET /api/cards. */
export function toApiParams(s: SearchState, limit: number = PAGE_SIZE): QueryParams {
  return {
    q: s.q,
    domain: s.domain,
    game: s.game,
    category: s.category,
    set: s.set,
    rarity: s.rarity,
    condition: s.condition,
    edition: s.edition,
    language: s.language,
    finish: s.finish,
    isGraded: s.isGraded,
    gradingCompany: s.gradingCompany,
    grade: s.grade,
    minPriceCents: s.minPriceCents,
    maxPriceCents: s.maxPriceCents,
    inStockOnly: isInStockOnly(s) ? true : undefined,
    sort: s.sort,
    page: s.page ?? 1,
    limit,
  };
}

/** Changing any filter resets pagination; changing only `page` keeps the rest. */
export function withChange(s: SearchState, patch: Partial<SearchState>): SearchState {
  const next: SearchState = { ...s, ...patch };
  for (const k of Object.keys(patch) as (keyof SearchState)[]) {
    if (patch[k] === undefined) delete next[k];
  }
  if (!("page" in patch)) delete next.page;
  if (next.isGraded === false) {
    delete next.gradingCompany;
    delete next.grade;
  }
  if (next.sort === "relevance" && !next.q) delete next.sort;
  return next;
}

/** In-stock-only is the default; users opt in to unavailable cards with `inStockOnly=false`. */
export function isInStockOnly(s: SearchState): boolean {
  return s.inStockOnly !== false;
}

export function effectiveSort(s: SearchState): Sort {
  return s.sort ?? (s.q ? "relevance" : "available_first");
}

export type NavKey = "TCG" | "SPORTS" | "NON_SPORTS" | "SEALED";

/**
 * Active top-level nav entries. Domains and Sealed are independent dimensions, so
 * `domain=TCG&category=SEALED` marks both TCG and Sealed as active.
 */
export function activeNav(s: SearchState): NavKey[] {
  const keys: NavKey[] = [];
  if (s.domain) keys.push(s.domain);
  if (s.category === "SEALED") keys.push("SEALED");
  return keys;
}
