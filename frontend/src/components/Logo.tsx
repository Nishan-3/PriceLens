import { Link } from "react-router-dom";
import styles from "./Logo.module.css";

/** Lens mark: a ring framing a tilted card, with a single amber glint. */
export function LensMark({ size = 30, tone = "dark" }: { size?: number; tone?: "dark" | "light" }) {
  const ring = tone === "dark" ? "#FFFFFF" : "#101418";
  const card = tone === "dark" ? "#3CC8B0" : "#0B7A6A";
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="14" cy="14" r="10.5" fill="none" stroke={ring} strokeWidth="2.4" />
      <rect x="10" y="8.5" width="8" height="11" rx="1.6" fill={card} transform="rotate(-12 14 14)" />
      <path d="M21.6 21.6 L28.4 28.4" stroke={ring} strokeWidth="3.2" strokeLinecap="round" />
      <circle cx="18.6" cy="9.4" r="1.7" fill="#F0B04A" />
    </svg>
  );
}

export function Logo() {
  return (
    <Link to="/" className={styles.logo}>
      <LensMark />
      <span className={styles.wordmark} aria-hidden="true">
        Price<span className={styles.lens}>Lens</span>
      </span>
      <span className="visually-hidden">PriceLens home</span>
    </Link>
  );
}
