import { Link } from "react-router-dom";
import { isBeta } from "../api/client";
import type { CatalogItem } from "../api/types";
import { formatRecorded, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { CardImage } from "./CardImage";
import styles from "./ProductCard.module.css";

/** Set name without a trailing collector number some catalogs append ("SM9 - 14/181" → "SM9"). */
export function cleanSetName(item: CatalogItem): string | null {
  const set = item.setName ?? item.setCode;
  if (!set) return null;
  const num = item.number;
  if (num && set !== num && set.endsWith(num)) return set.slice(0, -num.length).replace(/[\s\-–·:#]+$/, "") || set;
  return set;
}

/** "Fossil · 10/62", plus what differs when another card shares both, for a catalog card; the store's name for an item only that store lists. */
export function setLine(item: CatalogItem): string {
  if (item.kind === "STORE_ITEM") return item.storeName ?? "";
  return [cleanSetName(item), item.number, item.note].filter(Boolean).join(" · ");
}

export function itemHref(item: CatalogItem): string {
  return `/cards/${encodeURIComponent(item.id)}`;
}

/** "In stock" only for a verified current price; anything older is dated, never presented as an offer. */
export function PriceStatus({ item }: { item: CatalogItem }) {
  if (!item.price) return null;
  return item.price.isCurrent ? (
    <span className={styles.inStock}>In stock</span>
  ) : (
    <span title="The lowest price last recorded for this card. It may have changed or sold.">Seen {formatRecorded(item.price.observedAt)}</span>
  );
}

/** Result tile: artwork, name, set, lowest recorded price and store count. The whole tile is one link. */
export function ProductCard({ item, eagerImage = false }: { item: CatalogItem; eagerImage?: boolean }) {
  const price = item.price && formatCents(item.price.cents, item.price.currency);
  // The hosted catalog publishes no store photos, so an empty picture frame would only waste space.
  const textOnly = isBeta() && !item.imageUrl;
  return (
    <article className={`${styles.card} ${textOnly ? styles.textOnly : ""}`}>
      <Link to={itemHref(item)} className={styles.link} title={item.name}>
        {!textOnly && <CardImage src={item.imageUrl} alt="" eager={eagerImage} className={styles.image} />}
        <span className={styles.body}>
          <h3 className={styles.name}>{item.name}</h3>
          <span className={styles.meta}>{setLine(item) || "\u00a0"}</span>
          {price ? (
            <>
              <span className={`num ${styles.amount}`}>{price}</span>
              <span className={styles.status}>
                <PriceStatus item={item} />
                <span aria-hidden="true">·</span>
                <span>{plural(item.storeCount, "store")}</span>
              </span>
            </>
          ) : (
            <span className={styles.status}>No longer listed</span>
          )}
        </span>
      </Link>
    </article>
  );
}
