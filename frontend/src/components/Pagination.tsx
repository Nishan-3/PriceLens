import { Link } from "react-router-dom";
import { formatCount } from "../lib/format";
import styles from "./Pagination.module.css";

interface Props {
  page: number;
  totalPages: number;
  hrefFor: (page: number) => string;
  /** Called when a visitor points at, touches or focuses a page link. */
  onIntent?: (page: number) => void;
}

function pageWindow(page: number, total: number): (number | "gap")[] {
  const pages = new Set([1, total, page - 1, page, page + 1].filter(p => p >= 1 && p <= total));
  const sorted = [...pages].sort((a, b) => a - b);
  const out: (number | "gap")[] = [];
  let prev = 0;
  for (const p of sorted) {
    if (p - prev > 1) out.push("gap");
    out.push(p);
    prev = p;
  }
  return out;
}

export function Pagination({ page, totalPages, hrefFor, onIntent }: Props) {
  const intent = (p: number) => ({ onPointerEnter: () => onIntent?.(p), onFocus: () => onIntent?.(p) });
  if (totalPages <= 1) return null;
  const prev = page > 1 ? hrefFor(page - 1) : null;
  const next = page < totalPages ? hrefFor(page + 1) : null;
  return (
    <nav aria-label="Pagination" className={styles.nav}>
      {prev ? (
        <Link className={styles.step} to={prev} rel="prev" {...intent(page - 1)}>
          Previous
        </Link>
      ) : (
        <span className={styles.step} aria-disabled="true">
          Previous
        </span>
      )}
      <ul role="list" className={styles.pages}>
        {pageWindow(page, totalPages).map((p, i) =>
          p === "gap" ? (
            <li key={`gap-${i}`} className={styles.gap} aria-hidden="true">
              …
            </li>
          ) : (
            <li key={p}>
              <Link
                className={`num ${styles.page}`}
                to={hrefFor(p)}
                {...intent(p)}
                aria-current={p === page ? "page" : undefined}
                aria-label={`Page ${formatCount(p)}`}
              >
                {formatCount(p)}
              </Link>
            </li>
          ),
        )}
      </ul>
      {next ? (
        <Link className={styles.step} to={next} rel="next" {...intent(page + 1)}>
          Next
        </Link>
      ) : (
        <span className={styles.step} aria-disabled="true">
          Next
        </span>
      )}
    </nav>
  );
}
