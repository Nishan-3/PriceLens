import type { Offer } from "../../api/types";
import { reasonLabel } from "../../lib/comparison";
import { formatAge, formatDateTime, hostOf, safeHttpUrl } from "../../lib/format";
import { formatCents } from "../../lib/money";
import { describeShipping } from "../../lib/shipping";
import styles from "./OffersTable.module.css";

function availability(o: Offer): string {
  if (o.inStock === true) {
    return o.availableQuantity !== null && o.availableQuantity > 0 ? `In stock (${o.availableQuantity})` : "In stock";
  }
  if (o.inStock === false) return "Out of stock";
  return "Availability unknown";
}

export function BuyLink({ offer, variant = "table" }: { offer: Offer; variant?: "table" | "primary" }) {
  const url = safeHttpUrl(offer.productUrl);
  if (!url) return <span className={styles.noLink}>Link unavailable</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={variant === "primary" ? styles.buyPrimary : styles.buy}
      title={`Opens ${hostOf(url)} in a new tab`}
    >
      {variant === "primary" ? `View at ${offer.retailer.name}` : "View"}
      {variant === "table" && <span className="visually-hidden"> offer at {offer.retailer.name}</span>}
      <span className="visually-hidden"> (opens in a new tab)</span>
      <span aria-hidden="true"> ↗</span>
    </a>
  );
}

interface Props {
  offers: Offer[];
  caption: string;
  /** Listing IDs at the lowest current price (ties included); only fresh, eligible offers. */
  lowestListingIds?: ReadonlySet<string>;
  showReasons?: boolean;
}

export function OffersTable({ offers, caption, lowestListingIds, showReasons = false }: Props) {
  return (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Retailer</th>
            <th scope="col" className={styles.right}>
              Item price
            </th>
            <th scope="col">Shipping</th>
            <th scope="col" className={styles.right}>
              Total
            </th>
            <th scope="col">Availability</th>
            <th scope="col">Last checked</th>
            {showReasons && <th scope="col">Why not compared</th>}
            <th scope="col">
              <span className="visually-hidden">Link</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {offers.map(o => {
            const ship = describeShipping(o);
            const item = formatCents(o.itemPriceCents, o.currency);
            const isRec = lowestListingIds?.has(o.listingId) ?? false;
            const age = formatAge(o.freshness.lastCheckedAt);
            return (
              <tr key={o.listingId} className={isRec ? styles.recommended : undefined}>
                <th scope="row" data-label="Retailer" className={styles.retailer}>
                  <span>{o.retailer.name}</span>
                  {isRec && <span className={styles.badge}>Lowest</span>}
                  <span className={styles.title} title={o.title}>
                    {o.title}
                  </span>
                </th>
                <td data-label="Item price" className={`num ${styles.right} ${styles.price}`}>
                  {item ?? <span className={styles.muted}>No price</span>}
                </td>
                <td data-label="Shipping">
                  <span className={styles[`ship_${ship.kind}`]} title={ship.detail}>
                    {ship.label}
                  </span>
                </td>
                <td data-label="Total" className={`num ${styles.right}`}>
                  {ship.totalLabel ?? <span className={styles.muted}>Item + shipping at checkout</span>}
                </td>
                <td data-label="Availability">{availability(o)}</td>
                <td data-label="Last checked">
                  {age ? (
                    <time dateTime={o.freshness.lastCheckedAt ?? undefined} title={formatDateTime(o.freshness.lastCheckedAt) ?? undefined}>
                      {age}
                    </time>
                  ) : (
                    <span className={styles.muted}>Never checked</span>
                  )}
                  {!o.freshness.isFresh && <span className={styles.staleTag}>Stale</span>}
                </td>
                {showReasons && (
                  <td data-label="Why not compared">
                    {o.eligibility.exclusionReasons
                      .filter(r => r !== "UNKNOWN_SHIPPING")
                      .map(reasonLabel)
                      .join(", ") || "—"}
                  </td>
                )}
                <td className={styles.linkCell}>
                  <BuyLink offer={o} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
