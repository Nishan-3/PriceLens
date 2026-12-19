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

/** Store count beside a starting price. */
export function StoreCount({ count, className = "" }: { count: number; className?: string }) {
  return <span className={`${styles.stores} ${className}`}>{plural(count, "store")}</span>;
}

/** Set and collector number on one line ("Fossil Unlimited · 10/62"). */
export function setLine(card: CardSummary): string {
  return [identityLine(card), card.collectorNumber].filter(Boolean).join(" · ");
}

/**
 * Result card: image, name, set and number, exact printing, starting price and store count.
 * The whole card is one link. lowestInStockPriceCents is the lowest fresh (≤24 h) in-stock ITEM
 * price across all variants and conditions, so it is labelled "from" and never called Near Mint.
 */
export function ProductCard({ card, eagerImage = false, showGame = false }: { card: CardSummary; eagerImage?: boolean; showGame?: boolean }) {
  const price = formatCents(card.lowestInStockPriceCents, card.lowestInStockCurrency);
  const sealed = card.category === "SEALED";
  const where = setLine(card);
  const printing = [showGame ? gameLabel(card.game) : null, sealed ? "Sealed product" : null, printingLine(card)].filter(Boolean).join(" · ");

  return (
    <article className={styles.card}>
      <Link to={cardHref(card)} className={styles.link}>
        <span className={styles.media}>
          <CardImage
            src={card.imageUrl}
            alt=""
            eager={eagerImage}
            tone="clear"
            className={styles.image}
          />
        </span>
        <div className={styles.body}>
          <h3 className={styles.name}>{card.name}</h3>
          {where && <span className={styles.meta}>{where}</span>}
          {printing && <span className={styles.meta}>{printing}</span>}
        </div>
        <span className={styles.priceRow}>
          {price ? (
            <>
              <span className={`num ${styles.amount}`}>
                <span className={styles.from}>from </span>
                {price}
                <span className="visually-hidden"> lowest in-stock item price, any condition,</span>
              </span>
              <StoreCount count={card.retailerCount} />
            </>
          ) : (
            <span className={styles.unavailable}>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M3.2 10.8l7.6-7.6" stroke="currentColor" strokeWidth="1.6" />
              </svg>
              Out of stock everywhere
            </span>
          )}
        </span>
      </Link>
    </article>
  );
}
