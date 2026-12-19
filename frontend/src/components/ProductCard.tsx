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

export function printingLine(card: CardSummary): string {
  return [card.edition, card.artworkVariant, card.parallelName, card.rarity, card.isPromo ? "Promo" : null]
    .filter((p): p is string => Boolean(p))
    .join(" · ");
}

export function ProductCard({ card, eagerImage = false }: { card: CardSummary; eagerImage?: boolean }) {
  // lowestInStockPriceCents is the lowest fresh (≤24 h) in-stock ITEM price across all
  // variants and conditions, so it is labelled "from … any condition", never as NM.
  const price = formatCents(card.lowestInStockPriceCents, card.lowestInStockCurrency);
  const printing = printingLine(card);
  const identity = identityLine(card);

  return (
    <article className={styles.card}>
      <Link to={`/cards/${encodeURIComponent(card.id)}`} className={styles.link}>
        <CardImage src={card.imageUrl} alt={card.name} eager={eagerImage} />
        <div className={styles.body}>
          <p className={styles.game}>
            {gameLabel(card.game)}
            {card.category === "SEALED" && <span className={styles.tag}>Sealed</span>}
          </p>
          <h3 className={styles.name}>{card.name}</h3>
          {identity && <p className={styles.meta}>{identity}</p>}
          <p className={styles.meta}>
            {card.collectorNumber && <span className="num">#{card.collectorNumber}</span>}
            {card.collectorNumber && printing && " · "}
            {printing}
          </p>
        </div>
      </Link>
      <div className={styles.price}>
        {price ? (
          <>
            <p>
              <span className={styles.from}>From</span> <span className={`num ${styles.amount}`}>{price}</span>
            </p>
            <p className={styles.sub}>
              In stock at {plural(card.retailerCount, "retailer")} · item price, any condition
            </p>
          </>
        ) : (
          <p className={styles.sub}>No in-stock offer checked in the last 24 h</p>
        )}
      </div>
    </article>
  );
}
