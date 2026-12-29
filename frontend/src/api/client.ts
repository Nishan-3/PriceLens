import type { Pagination } from "./types";

export type ApiErrorKind = "http" | "network" | "timeout" | "parse";

export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  /** Seconds from a 429 Retry-After header, when present. */
  readonly retryAfterSeconds: number | null;

  constructor(kind: ApiErrorKind, status: number, message: string, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  /** Transient failures worth a bounded retry. 4xx other than 429 are not. */
  get isTransient(): boolean {
    return this.kind === "network" || this.kind === "timeout" || this.status === 429 || this.status >= 500;
  }
}

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue>;

export interface ApiResult<T> {
  data: T;
  /** Search only: the spelling these results are for, when what was typed matched nothing. */
  corrected?: string;
  pagination?: Pagination;
}

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
export const MOCK_MODE = import.meta.env.VITE_USE_MOCKS === "true";
const TIMEOUT_MS = Number(import.meta.env.VITE_API_TIMEOUT_MS) || 15_000;
/** Read at call time so tests can switch it; the build inlines the value. */
export const isBeta = (): boolean => import.meta.env.VITE_BETA === "true";

export function buildQuery(params: QueryParams = {}): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    qs.set(key, String(value));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

export function parseRetryAfter(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(header);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

type Transport = (path: string, params: QueryParams, signal?: AbortSignal) => Promise<ApiResult<unknown>>;
let mockTransport: Transport | null = null;

/** Registered only when VITE_USE_MOCKS=true (see main.tsx) or by tests. */
export function setMockTransport(transport: Transport | null): void {
  mockTransport = transport;
}

export async function apiGet<T>(path: string, params: QueryParams = {}, signal?: AbortSignal): Promise<ApiResult<T>> {
  if (mockTransport) return (await mockTransport(path, params, signal)) as ApiResult<T>;

  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}${buildQuery(params)}`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    if (signal?.aborted) throw error; // superseded request: let the caller ignore it
    if (timedOut) throw new ApiError("timeout", 0, "The request timed out.");
    throw new ApiError("network", 0, "Could not reach the PriceLens API.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }

  type Envelope = { success?: boolean; data?: T; pagination?: Pagination; corrected?: string | null; message?: string };
  let body: Envelope | null = null;
  try {
    body = (await res.json()) as Envelope;
  } catch {
    body = null;
  }

  if (!res.ok || !body || body.success !== true) {
    const retryAfter = res.status === 429 ? parseRetryAfter(res.headers.get("Retry-After")) : null;
    if (!body && res.ok) throw new ApiError("parse", res.status, "The API returned an unreadable response.");
    throw new ApiError("http", res.status, body?.message ?? `Request failed (HTTP ${res.status}).`, retryAfter);
  }
  return { data: body.data as T, ...(body.pagination && { pagination: body.pagination }), ...(body.corrected && { corrected: body.corrected }) };
}
