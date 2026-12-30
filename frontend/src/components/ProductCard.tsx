import { Link } from "react-router-dom";
import type { CatalogItem } from "../api/types";
import { formatRecorded, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { displayTitle } from "../lib/title";
import { CardImage } from "./CardImage";
import styles from "./ProductCard.module.css";

export function itemHref(item: CatalogItem): string {
  return `/cards/${encodeURIComponent(item.id)}`;
}

/** "In stock" only for a verified current price; anything older is dated and in the past tense, never presented as an offer. */
export function PriceStatus({ item }: { item: CatalogItem }) {
  if (!item.price) return null;
  return item.price.isCurrent ? (
    <span className={styles.inStock}>In stock</span>
  ) : (
    <span title="The lowest price on record for this product. It may have changed or sold since.">
      {item.price.stock === "OUT" ? <span className={styles.soldOut}>Sold out</span> : item.price.stock === "IN" ? "Was in stock" : "Seen"} {formatRecorded(item.price.observedAt)}
    </span>
  );
}

/** One product: picture, name, set, lowest recorded price and who has it. The whole tile is one link. */
export function ProductCard({ item, eagerImage = false }: { item: CatalogItem; eagerImage?: boolean }) {
  const price = item.price && formatCents(item.price.cents, item.price.currency);
  const title = displayTitle(item);
  const store = item.storeCount === 1 && item.storeName ? item.storeName : plural(item.storeCount, "store");
  return (
    <article className={styles.card}>
      <Link to={itemHref(item)} className={styles.link} title={item.name}>
        <CardImage item={item} eager={eagerImage} />
        <span className={styles.body}>
          <h3 className={styles.name}>{title.name}</h3>
          <span className={styles.meta}>{title.line || "\u00a0"}</span>
          {title.tags.length > 0 && <span className={styles.meta}>{title.tags.join(" · ")}</span>}
          {price ? (
            <>
              <span className={`num ${styles.amount}`} data-past={!item.price!.isCurrent || undefined} data-soldout={item.price!.stock === "OUT" || undefined}>{price}</span>
              <span className={styles.status}>
                <PriceStatus item={item} /> <span aria-hidden="true">·</span> <span>{store}</span>
              </span>
            </>
          ) : (
            <span className={`${styles.status} ${styles.none}`}>No price yet</span>
          )}
        </span>
      </Link>
    </article>
  );
}
