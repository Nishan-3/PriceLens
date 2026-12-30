import { useState } from "react";
import type { CatalogItem } from "../api/types";
import { sizedImageUrl } from "../lib/image";
import { ProductArt } from "./ProductArt";
import styles from "./CardImage.module.css";

const WIDTHS = { thumb: 160, tile: 520 } as const;

interface Props {
  item: CatalogItem;
  size?: keyof typeof WIDTHS;
  eager?: boolean;
}

/**
 * Picture of a product on a quiet ground, always the same shape so nothing moves while it loads. Decorative: the name is
 * next to it. A product without a permitted photo gets a PriceLens illustration.
 */
export function CardImage({ item, size = "tile", eager = false }: Props) {
  const url = sizedImageUrl(item.imageUrl, WIDTHS[size]);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className={`${styles.frame} ${styles[size]}`} data-sealed={item.category === "SEALED" || undefined}>
      {!url || failed === url ? (
        <span className={styles.art}>
          <ProductArt item={item} />
        </span>
      ) : (
        <img className={styles.img} src={url} alt="" loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(url)} />
      )}
    </span>
  );
}
