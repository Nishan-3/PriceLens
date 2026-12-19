import { Link } from "react-router-dom";
import type { CardSummary } from "../api/types";
import { gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { CardImage } from "./CardImage";
import styles from "./ProductCard.module.css";

export function identityLine(card: CardSummary): string {
  const parts: string[] = [];
  if (card.setName) parts.push(card.setName);
  else if (card.setCode) parts.push(card.setCode);
  if (card.collectibleDomain === "SPORTS" && card.releaseYear) parts.push(String(card.releaseYear));
  return parts.join(" · ");
}

export function printingTags(card: CardSummary): string[] {
  return [card.edition, card.artworkVariant, card.parallelName, card.rarity, card.isPromo ? "Promo" : null].filter(
    (p): p is string => Boolean(p),
  );
}

export function printingLine(card: CardSummary): string {
  return printingTags(card).join(" · ");
}

export function ProductCard({ card, eagerImage = false }: { card: CardSummary; eagerImage?: boolean }) {
  // lowestInStockPriceCents is the lowest fresh (≤24 h) in-stock ITEM price across all
  // variants and conditions, so it is labelled "any condition", never as NM.
  const price = formatCents(card.lowestInStockPriceCents, card.lowestInStockCurrency);
  const tags = printingTags(card);
  const identity = [gameLabel(card.game), identityLine(card)].filter(Boolean).join(" · ");
  const sealed = card.category === "SEALED";

  return (
    <article className={styles.card}>
      <Link to={`/cards/${encodeURIComponent(card.id)}`} className={styles.link}>
        <CardImage src={card.imageUrl} alt={card.name} eager={eagerImage} />
        <div className={styles.body}>
          <h3 className={styles.name}>{card.name}</h3>
          <p className={styles.meta}>{identity}</p>
          {(card.collectorNumber || sealed || tags.length > 0) && (
            <p className={styles.tags}>
              {card.collectorNumber && <span className={`num ${styles.number}`}>{card.collectorNumber}</span>}
              {sealed && <span className={`mono ${styles.number}`}>SEALED</span>}
              {tags.map(t => (
                <span key={t} className={styles.tag}>
                  {t}
                </span>
              ))}
            </p>
          )}
        </div>
      </Link>
      <div className={styles.price}>
        {price ? (
          <>
            <p>
              <span className={styles.from}>From</span> <span className={`num ${styles.amount}`}>{price}</span>
            </p>
            <p className={styles.sub}>Item price · any condition</p>
            <p className={styles.stock}>In stock at {plural(card.retailerCount, "store")}</p>
          </>
        ) : (
          <>
            <p className={styles.sub}>Not in stock at tracked stores</p>
            <p className={styles.sub}>No offer checked in the last 24 h</p>
          </>
        )}
      </div>
    </article>
  );
}
