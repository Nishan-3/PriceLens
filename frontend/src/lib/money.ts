import type { Cents } from "../api/types";

const formatters = new Map<string, Intl.NumberFormat>();

function formatterFor(currency: string): Intl.NumberFormat {
  let f = formatters.get(currency);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2 });
    formatters.set(currency, f);
  }
  return f;
}

/** True only for a safe, non-negative integer number of cents. */
export function isValidCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Formats integer cents in the given currency. Returns null for null/invalid input or a
 * missing currency so callers must render an explicit "unavailable" state, never "$0.00".
 */
export function formatCents(cents: Cents | undefined, currency: string | null | undefined): string | null {
  if (!isValidCents(cents) || !currency || !/^[A-Z]{3}$/.test(currency)) return null;
  const whole = Math.trunc(cents / 100);
  const fraction = cents % 100;
  // Format from the decimal string to avoid floating-point surprises on large values.
  return formatterFor(currency).format(Number(`${whole}.${String(fraction).padStart(2, "0")}`));
}

/**
 * Parses a user-entered dollar amount ("12", "12.5", "12.50", "$1,234.56") into integer cents
 * without floating-point arithmetic. Returns null for empty or invalid input.
 */
export function dollarsInputToCents(input: string): number | null {
  const cleaned = input.trim().replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const m = /^(\d{1,9})(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = Number((m[2] ?? "").padEnd(2, "0"));
  return whole * 100 + frac;
}

/** Inverse of dollarsInputToCents for pre-filling inputs ("1250" → "12.50"). */
export function centsToDollarsInput(cents: number | null): string {
  if (!isValidCents(cents)) return "";
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}
