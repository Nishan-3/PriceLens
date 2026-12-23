import { useState } from "react";
import { safeHttpUrl } from "../lib/format";
import styles from "./CardImage.module.css";

interface Props {
  src: string | null | undefined;
  alt: string;
  /** "card" = 63:88 trading card ratio; fixed box prevents layout shift. */
  size?: "tile" | "detail" | "thumb";
  eager?: boolean;
  /** "clear" drops the frame background, e.g. on the dark display case. */
  tone?: "frame" | "clear";
  className?: string;
  /** Shown in place of a missing image, e.g. the game. */
  fallbackLabel?: string;
}

/** Real retailer/catalog image with a neutral branded fallback; never invents artwork. */
export function CardImage({ src, alt, size = "tile", eager = false, tone = "frame", className = "", fallbackLabel }: Props) {
  const url = safeHttpUrl(src);
  const [failed, setFailed] = useState<string | null>(null);
  const broken = !url || failed === url;

  return (
    <div className={`${styles.frame} ${styles[size]} ${tone === "clear" ? styles.clear : ""} ${className}`}>
      {broken ? (
        <div
          className={styles.fallback}
          {...(alt ? { role: "img", "aria-label": `${alt} (no image available)` } : { "aria-hidden": true })}
        >
          <span className={fallbackLabel ? styles.fallbackLabel : styles.fallbackMark} aria-hidden="true">
            {fallbackLabel ?? "PL"}
          </span>
          <span className={styles.fallbackText} aria-hidden="true">
            No image
          </span>
        </div>
      ) : (
        <img
          className={styles.img}
          src={url}
          alt={alt}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(url)}
        />
      )}
    </div>
  );
}
