import type { Offer } from "../../api/types";
import { reasonLabel } from "../../lib/comparison";
import { formatAge, formatDateTime, hostOf, safeHttpUrl } from "../../lib/format";
import { formatCents } from "../../lib/money";
import { deliveredCell, describeShipping, shippingNote } from "../../lib/shipping";
import styles from "./OffersTable.module.css";

function availability(o: Offer): string {
  if (o.inStock === true) {
    return o.availableQuantity !== null && o.availableQuantity > 0 ? `In stock · ${o.availableQuantity}` : "In stock";
  }
  if (o.inStock === false) return "Out of stock";
  return "Unknown";
}

export function BuyLink({ offer, variant = "table" }: { offer: Offer; variant?: "table" | "primary" | "text" }) {
  const url = safeHttpUrl(offer.productUrl);
  if (!url) return <span className={styles.noLink}>Link unavailable</span>;
  const cls = variant === "primary" ? styles.buyPrimary : variant === "text" ? styles.buyText : styles.buy;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className={cls} title={`Opens ${hostOf(url)} in a new tab`}>
      {variant === "primary" ? `Visit ${offer.retailer.name}` : "Visit store"}
      {variant !== "primary" && <span className="visually-hidden"> {offer.retailer.name}</span>}
      <span className="visually-hidden"> (opens in a new tab)</span>
      <span aria-hidden="true"> ↗</span>
    </a>
  );
}

function LastChecked({ o, prefix = "" }: { o: Offer; prefix?: string }) {
  const age = formatAge(o.freshness.lastCheckedAt);
  if (!age) return <span className={styles.muted}>Never checked</span>;
  return (
    <time dateTime={o.freshness.lastCheckedAt ?? undefined} title={formatDateTime(o.freshness.lastCheckedAt) ?? undefined}>
      {prefix}
      {age}
    </time>
  );
}

interface Props {
  offers: Offer[];
  caption: string;
  /** Listing IDs at the lowest current price (ties included); only fresh, eligible offers. */
  lowestListingIds?: ReadonlySet<string>;
  lowestLabel?: string;
  showReasons?: boolean;
}

export function OffersTable({ offers, caption, lowestListingIds, lowestLabel = "Lowest", showReasons = false }: Props) {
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
              Delivered
            </th>
            <th scope="col">Stock</th>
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
            const delivered = deliveredCell(o);
            const item = formatCents(o.itemPriceCents, o.currency);
            const isRec = lowestListingIds?.has(o.listingId) ?? false;
            return (
              <tr key={o.listingId} className={isRec ? styles.recommended : undefined}>
                <th scope="row" data-label="Retailer" className={styles.retailer}>
                  <span>{o.retailer.name}</span>
                  {isRec && <span className={styles.badge}>{lowestLabel}</span>}
                  <span className={styles.title} title={o.title}>
                    {o.title}
                  </span>
                </th>
                <td data-label="Item price" className={`num ${styles.right} ${styles.price}`}>
                  {item ?? <span className={styles.muted}>No price</span>}
                </td>
                <td data-label="Shipping">
                  <span className={styles.stack}>
                    <span className={styles[`ship_${ship.kind}`]} title={ship.detail}>
                      {ship.label}
                    </span>
                    <span className={ship.kind === "exact" ? styles.note : styles.noteWarn}>{shippingNote(ship.kind)}</span>
                  </span>
                </td>
                <td data-label="Delivered" className={styles.right}>
                  <span className={styles.stack}>
                    {delivered.value ? <span className="num">{delivered.value}</span> : <span aria-hidden="true">—</span>}
                    <span className={styles.note}>{delivered.note}</span>
                  </span>
                </td>
                <td data-label="Stock">{availability(o)}</td>
                <td data-label="Last checked">
                  <LastChecked o={o} />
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

/** Offers not checked in the last 24 hours: listed for reference, never ranked. */
export function StaleOffers({ offers }: { offers: Offer[] }) {
  return (
    <section className={styles.staleBox} aria-labelledby="stale-title">
      <h3 id="stale-title" className={styles.staleTitle}>
        Not ranked · not checked in the last 24 hours
      </h3>
      <p className={styles.staleSub}>These prices may have changed. We show them for reference but never call them lowest.</p>
      <table className={styles.staleTable}>
        <caption className="visually-hidden">Stale offers</caption>
        <thead className="visually-hidden">
          <tr>
            <th scope="col">Retailer</th>
            <th scope="col">Item price</th>
            <th scope="col">Last checked</th>
            <th scope="col">Link</th>
          </tr>
        </thead>
        <tbody>
          {offers.map(o => (
            <tr key={o.listingId}>
              <th scope="row">{o.retailer.name}</th>
              <td className={`num ${styles.right}`}>{formatCents(o.itemPriceCents, o.currency) ?? "No price"}</td>
              <td className={styles.staleAge}>
                <LastChecked o={o} prefix="Checked " />
              </td>
              <td className={styles.right}>
                <BuyLink offer={o} variant="text" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
