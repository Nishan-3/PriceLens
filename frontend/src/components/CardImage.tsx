import { useState } from "react";
import { safeHttpUrl } from "../lib/format";
import styles from "./CardImage.module.css";

interface Props {
  src: string | null | undefined;
  alt: string;
  /** "card" = 63:88 trading card ratio; fixed box prevents layout shift. */
  size?: "tile" | "detail" | "thumb";
  eager?: boolean;
}

/** Real retailer/catalog image with a neutral branded fallback; never invents artwork. */
export function CardImage({ src, alt, size = "tile", eager = false }: Props) {
  const url = safeHttpUrl(src);
  const [failed, setFailed] = useState<string | null>(null);
  const broken = !url || failed === url;

  return (
    <div className={`${styles.frame} ${styles[size]}`}>
      {broken ? (
        <div className={styles.fallback} role="img" aria-label={`${alt} (no image available)`}>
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
