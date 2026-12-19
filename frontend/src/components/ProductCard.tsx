import { Link } from "react-router-dom";
import type { CardSummary } from "../api/types";
import { gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { CardImage } from "./CardImage";
import styles from "./ProductCard.module.css";

/** Set name without a trailing collector number some catalogs append ("SM9 - 14/181" → "SM9"). */
export function cleanSetName(card: CardSummary): string | null {
  const set = card.setName ?? card.setCode;
  if (!set) return null;
  const num = card.collectorNumber;
  if (num && set !== num && set.endsWith(num)) return set.slice(0, -num.length).replace(/[\s\-–·:#]+$/, "") || set;
  return set;
}

const NOT_A_VALUE = new Set(["none", "unspecified", "unknown", "n/a"]);

export function identityLine(card: CardSummary): string {
  const parts: string[] = [];
  const set = cleanSetName(card);
  if (set) parts.push(set);
  if (card.collectibleDomain === "SPORTS" && card.releaseYear) parts.push(String(card.releaseYear));
  return parts.join(" · ");
}

export function printingTags(card: CardSummary): string[] {
  const set = (card.setName ?? "").toLowerCase();
  return [card.edition, card.artworkVariant, card.parallelName, card.rarity, card.isPromo ? "Promo" : null].filter(
    (p, i, all): p is string =>
      Boolean(p) &&
      !NOT_A_VALUE.has(p!.trim().toLowerCase()) &&
      // "Base Set Unlimited" already says "Unlimited".
      !set.includes(p!.trim().toLowerCase()) &&
      all.indexOf(p) === i,
  );
}

export function printingLine(card: CardSummary): string {
  return printingTags(card).join(" · ");
}

/** Exact printing in one line: set, then edition/variant/rarity. */
export function exactPrinting(card: CardSummary, withGame = false): string {
  return [withGame ? gameLabel(card.game) : null, identityLine(card), printingLine(card)].filter(Boolean).join(" · ");
}

export function compareLabel(card: CardSummary): string {
  if (card.lowestInStockPriceCents === null) return "View card";
  return card.retailerCount > 1 ? `Compare ${card.retailerCount} offers` : "View offer";
}

export function cardHref(card: CardSummary): string {
  return `/cards/${encodeURIComponent(card.id)}`;
}

/** In-stock store count with the freshness dot. */
export function StoreCount({ count, className = "" }: { count: number; className?: string }) {
  return (
    <span className={`${styles.stores} ${className}`}>
      <span className="live-dot" aria-hidden="true" />
      {plural(count, "store")}
    </span>
  );
}

/**
 * Result card: image → name → exact printing → number → starting price → availability → action.
 * lowestInStockPriceCents is the lowest fresh (≤24 h) in-stock ITEM price across all variants and
 * conditions, so the page states "any condition" once and the card never calls it Near Mint.
 */
export function ProductCard({ card, eagerImage = false, showGame = false }: { card: CardSummary; eagerImage?: boolean; showGame?: boolean }) {
  const price = formatCents(card.lowestInStockPriceCents, card.lowestInStockCurrency);
  const sealed = card.category === "SEALED";
  const printing = exactPrinting(card, showGame);

  return (
    <article className={styles.card}>
      <Link to={cardHref(card)} className={styles.link}>
        <span className={styles.media}>
          <CardImage src={card.imageUrl} alt={printing ? `${card.name}, ${printing}` : card.name} eager={eagerImage} tone="clear" className={styles.image} />
        </span>
        <span className={styles.body}>
          <h3 className={styles.name}>{card.name}</h3>
          {printing && <span className={styles.printing}>{printing}</span>}
          {(card.collectorNumber || sealed) && (
            <span className={`num ${styles.number}`}>{sealed ? "Sealed product" : card.collectorNumber}</span>
          )}
          <span className={styles.priceRow}>
            {price ? (
              <>
                <span className={`num ${styles.amount}`}>
                  <span className="visually-hidden">From </span>
                  {price}
                  <span className="visually-hidden"> lowest in-stock item price, any condition,</span>
                </span>
                <StoreCount count={card.retailerCount} />
              </>
            ) : (
              <span className={styles.unavailable}>Not in stock at tracked stores</span>
            )}
          </span>
        </span>
        <span className={styles.cta} aria-hidden="true">
          {compareLabel(card)}
        </span>
      </Link>
    </article>
  );
}
