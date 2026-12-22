import type { ReactNode } from "react";
import { ApiError } from "../api/client";
import styles from "./States.module.css";

export function PageLoading({ label = "Loading" }: { label?: string }) {
  return (
    <div className={`page ${styles.pageLoading}`} role="status" aria-live="polite">
      <span className={styles.spinner} aria-hidden="true" />
      <span>{label}…</span>
    </div>
  );
}

export function Skeleton({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <span className={`${styles.skeleton} ${className}`} style={style} aria-hidden="true" />;
}

export function describeError(error: unknown): { title: string; detail: string; retryable: boolean } {
  if (error instanceof ApiError) {
    if (error.status === 429) {
      const wait = error.retryAfterSeconds;
      return {
        title: "Too many requests",
        detail: wait ? `PriceLens is rate limited. Try again in ${wait} seconds.` : "PriceLens is rate limited. Try again shortly.",
        retryable: true,
      };
    }
    if (error.status === 404) return { title: "Not found", detail: "This card isn't in the US catalog.", retryable: false };
    if (error.status === 400) return { title: "Invalid request", detail: error.message, retryable: false };
    if (error.status === 503) return { title: "Temporarily unavailable", detail: "The price database is unavailable. Try again in a moment.", retryable: true };
    if (error.kind === "network") return { title: "Can't reach PriceLens", detail: "Check your connection and try again.", retryable: true };
    if (error.kind === "timeout") return { title: "Request timed out", detail: "The server took too long to respond.", retryable: true };
    return { title: "Something went wrong", detail: "The server returned an error. Try again.", retryable: true };
  }
  return { title: "Something went wrong", detail: "An unexpected error occurred.", retryable: true };
}

export function ErrorState({ error, onRetry, compact = false }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const { title, detail, retryable } = describeError(error);
  return (
    <div className={compact ? styles.boxCompact : styles.box} role="alert">
      <p className={styles.title}>{title}</p>
      <p className={styles.detail}>{detail}</p>
      {retryable && onRetry && (
        <button type="button" className={styles.button} onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function EmptyState({ title, children, asPageHeading = false }: { title: string; children?: ReactNode; asPageHeading?: boolean }) {
  const Title = asPageHeading ? "h1" : "p";
  return (
    <div className={styles.box}>
      <Title className={styles.title}>{title}</Title>
      {children && <div className={styles.detail}>{children}</div>}
    </div>
  );
}
