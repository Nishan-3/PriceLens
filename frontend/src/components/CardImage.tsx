import { useState } from "react";
import { sizedImageUrl } from "../lib/image";
import styles from "./CardImage.module.css";

const WIDTHS = { thumb: 160, tile: 520, detail: 1000 } as const;

interface Props {
  src: string | null | undefined;
  alt: string;
  /** "card" = 63:88 trading card ratio; fixed box prevents layout shift. */
  size?: "tile" | "detail" | "thumb";
  eager?: boolean;
  className?: string;
}

/** Real retailer/catalog image with a neutral branded fallback; never invents artwork. */
export function CardImage({ src, alt, size = "tile", eager = false, className = "" }: Props) {
  const url = sizedImageUrl(src, WIDTHS[size]);
  const [failed, setFailed] = useState<string | null>(null);
  const broken = !url || failed === url;

  return (
    <div className={`${styles.frame} ${styles[size]} ${className}`}>
      {broken ? (
        <div
          className={styles.fallback}
          {...(alt ? { role: "img", "aria-label": `${alt} (no image available)` } : { "aria-hidden": true })}
        >
          <span className={styles.fallbackMark} aria-hidden="true">
            PL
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
