import { useState, type CSSProperties } from "react";
import type { CatalogItem } from "../api/types";
import { pictureOf } from "../lib/image";
import { ProductArt, gameColor } from "./ProductArt";
import styles from "./CardImage.module.css";

const WIDTHS = { thumb: 160, tile: 520 } as const;
/** Width on screen, so the browser fetches no more than it needs. A tile's picture is about half as wide as the tile. */
const SIZES = { thumb: "48px", tile: "(max-width: 760px) 31vw, 146px" } as const;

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
  const picture = pictureOf(item, WIDTHS[size]);
  const url = picture?.src;
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className={`${styles.frame} ${styles[size]}`} data-sealed={item.category === "SEALED" || undefined} style={{ "--game": gameColor(item.game) } as CSSProperties}>
      {!picture || failed === url ? (
        <span className={styles.art}>
          <ProductArt item={item} />
        </span>
      ) : (
        <img className={styles.img} data-whole={picture.credit !== undefined || undefined} src={url} srcSet={picture.srcSet} sizes={picture.srcSet && SIZES[size]} width={picture.width} height={picture.height} alt="" loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(picture.src)} />
      )}
    </span>
  );
}
