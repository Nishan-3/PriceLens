import { Link } from "react-router-dom";
import styles from "./Logo.module.css";

/** Two overlapping lenses: two stores, one comparison. The shared lens is filled. */
export function LensMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="11.5" cy="16" r="8.5" fill="none" stroke="#172033" strokeWidth="2.6" />
      <circle cx="20.5" cy="16" r="8.5" fill="none" stroke="#2457EB" strokeWidth="2.6" />
      <path d="M16 9.45 A8.5 8.5 0 0 1 16 22.55 A8.5 8.5 0 0 1 16 9.45 Z" fill="#2457EB" />
    </svg>
  );
}

export function Logo({ size = "md" }: { size?: "sm" | "md" }) {
  return (
    <Link to="/" className={`${styles.logo} ${size === "sm" ? styles.sm : ""}`}>
      <LensMark size={size === "sm" ? 26 : 28} />
      <span className={styles.wordmark} aria-hidden="true">
        price<span className={styles.lens}>lens</span>
      </span>
      <span className="visually-hidden">PriceLens home</span>
    </Link>
  );
}
