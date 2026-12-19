import { useId, useState } from "react";
import type { Offer } from "../../api/types";
import { isRecommendable, isStale, reasonLabel, type Recommendation } from "../../lib/comparison";
import { formatAge, formatDateTime, hostOf, plural, safeHttpUrl } from "../../lib/format";
import { formatCents } from "../../lib/money";
import { deliveredCell, describeShipping } from "../../lib/shipping";
import styles from "./OffersTable.module.css";

export function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className={styles.icon}>
      <circle cx="7" cy="7" r="6.2" fill="currentColor" />
      <path d="M4 7.2l2 2 4-4.2" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function OutIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className={styles.icon}>
      <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M3.2 10.8l7.6-7.6" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className={styles.icon}>
      <circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7 4v3.2l2 1.3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function InfoIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" className={styles.icon}>
      <circle cx="8" cy="8" r="6.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 7.2v4M8 4.8v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function ExternalIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true" className={styles.icon}>
      <path d="M5.5 2.5H2.5v9h9V8.5M8 2.5h3.5V6M11.5 2.5L6.5 7.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Availability({ o }: { o: Offer }) {
  if (o.inStock === true) {
    return (
      <span className={styles.inStock}>
        <CheckIcon />
        In stock{o.availableQuantity !== null && o.availableQuantity > 0 ? ` · ${o.availableQuantity}` : ""}
      </span>
    );
  }
  if (o.inStock === false) {
    return (
      <span className={styles.status}>
        <OutIcon />
        Out of stock
      </span>
    );
  }
  return <span className={styles.muted}>Availability unknown</span>;
}

export function BuyLink({ offer, variant = "table" }: { offer: Offer; variant?: "table" | "primary" | "text" }) {
  const url = safeHttpUrl(offer.productUrl);
  if (!url) return <span className={styles.muted}>Link unavailable</span>;
  const cls = variant === "primary" ? styles.buyPrimary : variant === "text" ? styles.buyText : styles.buy;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className={cls} title={`Opens ${hostOf(url)} in a new tab`}>
      {variant === "primary" ? `Visit ${offer.retailer.name}` : variant === "text" ? "View listing" : "Visit store"}
      {variant !== "primary" && <span className="visually-hidden"> at {offer.retailer.name}</span>}
      <span className="visually-hidden"> (opens in a new tab)</span>
      {variant !== "text" && <ExternalIcon />}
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

function rankPrice(o: Offer, rec: Recommendation): number | null {
  if (!isRecommendable(o)) return null;
  if (rec.basis === "DELIVERED") {
    return o.eligibility.eligibleForDeliveredComparison && o.shippingBasis === "EXACT" ? o.deliveredPriceCents : null;
  }
  return o.itemPriceCents;
}

/** Ranked order: offers comparable on the basis first (ascending), the rest after in backend order. */
export function rankOffers(offers: Offer[], rec: Recommendation | null | undefined): Offer[] {
  if (!rec) return offers;
  return offers
    .map((o, i) => ({ o, i, p: rankPrice(o, rec) }))
    .sort((a, b) => (a.p === null ? 1 : 0) - (b.p === null ? 1 : 0) || (a.p ?? 0) - (b.p ?? 0) || a.i - b.i)
    .map(x => x.o);
}

interface Props {
  offers: Offer[];
  caption: string;
  /** Listing IDs at the lowest current price (ties included); only fresh, eligible offers. */
  lowestListingIds?: ReadonlySet<string>;
  /** Rows are ranked on the recommendation's basis and show the gap to the lowest. */
  rec?: Recommendation | null;
}

/**
 * Current offers for ONE comparison group. The delivered column appears only when the group is
 * compared on a delivered basis; otherwise a note explains why there is none.
 */
export function OffersTable({ offers, caption, lowestListingIds, rec }: Props) {
  const rows = rankOffers(offers, rec);
  const delivered = rec?.basis === "DELIVERED";
  return (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Store</th>
            <th scope="col">Item price</th>
            <th scope="col">Shipping</th>
            {delivered && <th scope="col">Delivered price</th>}
            <th scope="col">Availability</th>
            <th scope="col">Last checked</th>
            <th scope="col">
              <span className="visually-hidden">Store link</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(o => {
            const ship = describeShipping(o);
            const del = deliveredCell(o);
            const item = formatCents(o.itemPriceCents, o.currency);
            const isLowest = lowestListingIds?.has(o.listingId) ?? false;
            const p = rec ? rankPrice(o, rec) : null;
            const gap = rec && p !== null ? p - rec.priceCents : null;
            return (
              <tr key={o.listingId} className={isLowest ? styles.lowestRow : undefined}>
                <th scope="row" className={styles.store}>
                  <span className={styles.storeName}>{o.retailer.name}</span>
                  <span className={styles.listing} title={o.title}>
                    {o.title}
                  </span>
                </th>
                <td data-label="Item price" className={styles.priceCell}>
                  <span className={`num ${styles.price}`}>{item ?? "No price"}</span>
                  {isLowest ? (
                    <span className={styles.lowest}>{delivered ? "Lowest delivered" : "Lowest"}</span>
                  ) : gap !== null && gap > 0 && !delivered ? (
                    <span className={`num ${styles.gap}`}>+{formatCents(gap, o.currency)}</span>
                  ) : null}
                </td>
                <td data-label="Shipping" className={styles.ship} title={ship.detail}>
                  {ship.kind === "exact" ? (
                    ship.label
                  ) : ship.kind === "estimate" ? (
                    <>
                      {ship.label.replace(/^Est\. /, "")} <span className={styles.estimated}>· estimated</span>
                    </>
                  ) : (
                    <span className={styles.muted}>
                      <InfoIcon />
                      {ship.label}
                    </span>
                  )}
                </td>
                {delivered && (
                  <td data-label="Delivered price">
                    {del.value ? <span className="num">{del.value}</span> : <span className={styles.muted}>Not available</span>}
                  </td>
                )}
                <td data-label="Availability">
                  <Availability o={o} />
                </td>
                <td data-label="Last checked" className={styles.checked}>
                  <LastChecked o={o} />
                </td>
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

function whyNot(o: Offer): { label: string; kind: "stale" | "out" | "other" } {
  if (isStale(o)) return { label: "Not checked in the last 24 hours", kind: "stale" };
  if (o.inStock === false) return { label: "Out of stock", kind: "out" };
  const reasons = o.eligibility.exclusionReasons.filter(r => r !== "UNKNOWN_SHIPPING").map(reasonLabel);
  return { label: reasons.length ? reasons.join(", ") : "Not comparable", kind: "other" };
}

/**
 * Offers that are never ranked: stale, out of stock or otherwise not comparable. Collapsed by
 * default; each row states its status in words.
 */
export function NotCompared({ offers }: { offers: Offer[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!offers.length) return null;
  const kinds = new Set(offers.map(o => whyNot(o).kind));
  const summary = [kinds.has("out") && "out of stock", kinds.has("stale") && "not checked recently", kinds.has("other") && "not comparable"]
    .filter(Boolean)
    .join(", ");
  return (
    <div className={styles.notCompared}>
      <button type="button" className={styles.ncToggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)}>
        <span aria-hidden="true" className={styles.sign}>
          {open ? "−" : "+"}
        </span>
        Not compared ({offers.length})<span className={styles.ncSummary}>{summary.charAt(0).toUpperCase() + summary.slice(1)}</span>
      </button>
      <ul role="list" id={id} className={styles.ncList} hidden={!open}>
        {offers.map(o => {
          const why = whyNot(o);
          return (
            <li key={o.listingId} className={styles.ncRow}>
              <span className={styles.ncStore}>{o.retailer.name}</span>
              <span className={`num ${styles.ncPrice}`}>{formatCents(o.itemPriceCents, o.currency) ?? "No price"}</span>
              <span className={styles.ncWhy}>
                {why.kind === "stale" ? <ClockIcon /> : <OutIcon />}
                {why.label}
              </span>
              <span className={styles.muted}>
                <LastChecked o={o} prefix="Checked " />
              </span>
              <span className={styles.ncLink}>
                <BuyLink offer={o} variant="text" />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function storesInStock(offers: Offer[]): string {
  return plural(new Set(offers.filter(isRecommendable).map(o => o.retailer.id)).size, "store");
}
