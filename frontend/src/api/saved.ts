/**
 * The free API host sleeps when idle and needs about a minute to start. Until it answers, pages use the copy of the
 * catalog published with the website, then switch to the live answer.
 */
import { useSyncExternalStore } from "react";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { SavedCatalog, SavedCards, SavedPrices } from "../lib/savedCatalog";
import { API_BASE_URL, ApiError, isBeta } from "./client";
import type { CatalogSummary } from "./types";

/** A warm API answers in about 0.1 to 0.3 seconds; after this it is probably asleep. */
export const PATIENCE_MS = 900;
/** Once one request is late, the next ones do not each wait that long again. */
const PATIENCE_ASLEEP_MS = 100;
const GIVE_UP_MS = 180_000;

let waiting = 0;
let savedAt: string | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(f => f());
const state = () => (waiting > 0 && savedAt ? savedAt : null);

/** The time of the saved copy while it stands in for the API, otherwise null. */
export const useSavedCopy = (): string | null => useSyncExternalStore(f => (listeners.add(f), () => void listeners.delete(f)), state);

async function file<T>(name: string): Promise<T> {
  const res = await fetch(`/saved/${name}.json`);
  if (!res.ok || !res.headers.get("content-type")?.includes("json")) throw new Error(`No saved ${name}`);
  return (await res.json()) as T;
}
const once = <T>(load: () => Promise<T>) => {
  let value: Promise<T> | null = null;
  return () => {
    value ??= load();
    value.catch(() => { value = null; });
    return value;
  };
};
export const savedSummary = once(() => file<CatalogSummary>("home"));
export const savedCatalog = once(async (): Promise<SavedCatalog> => {
  const [{ SavedCatalog }, cards, prices, summary] = await Promise.all([import("../lib/savedCatalog"), file<SavedCards>("cards"), file<SavedPrices>("prices"), savedSummary()]);
  return new SavedCatalog(cards, prices, summary);
});

const asleep = (e: unknown) => e instanceof ApiError && (e.kind === "network" || e.kind === "timeout" || e.status === 502 || e.status === 503 || e.status === 504) && e.retryAfterSeconds === null;

/** Resolves when the API answers its health check. One loop serves every waiting request. */
let waking: Promise<void> | null = null;
function awake(): Promise<void> {
  waking ??= (async () => {
    const end = Date.now() + GIVE_UP_MS;
    for (;;) {
      try {
        if ((await fetch(`${API_BASE_URL}/health`, { signal: AbortSignal.timeout(75_000) })).ok) return;
      } catch { /* still starting */ }
      if (Date.now() > end) throw new ApiError("network", 0, "Could not reach the PriceLens API.");
      await new Promise(done => setTimeout(done, 3_000));
    }
  })().finally(() => { waking = null; });
  return waking;
}

/**
 * The live answer, or the saved one when the live one is late. A late live answer replaces the saved one on screen.
 * `saved` returns null when the saved copy cannot answer; then the page keeps waiting.
 */
export async function liveOrSaved<T>(client: QueryClient, key: QueryKey, live: () => Promise<T>, saved: () => Promise<T | null>, signal?: AbortSignal): Promise<T> {
  if (!isBeta()) return live();
  const answer = live().catch(async error => {
    if (signal?.aborted || !asleep(error)) throw error;
    await awake();
    return live();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(done => { timer = setTimeout(() => done("late"), waiting > 0 ? PATIENCE_ASLEEP_MS : PATIENCE_MS); });
  const first = await Promise.race([answer.then(value => ({ value })), late]).finally(() => clearTimeout(timer));
  if (first !== "late") return first.value;

  waiting++;
  const done = () => { waiting--; notify(); };
  answer.then(done, done);
  // Whatever page this is, a search is the likely next step.
  void savedCatalog().catch(() => undefined);
  const copy = Promise.all([saved(), savedSummary()]).then(([value, summary]) => {
    if (value !== null) { savedAt = summary.builtAt; notify(); }
    return value;
  }, () => null);
  const next = await Promise.race([answer.then(value => ({ value, isLive: true })), copy.then(value => (value === null ? answer.then(v => ({ value: v, isLive: true })) : { value, isLive: false }))]);
  if (!next.isLive) answer.then(value => { if (!signal?.aborted) client.setQueryData(key, value); }, () => undefined);
  return next.value;
}
