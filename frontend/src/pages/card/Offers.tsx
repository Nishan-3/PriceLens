import { useId, useState } from "react";
import type { Offer, OfferGroup } from "../../api/types";
import { isRecommendable, isStale, lowestListingIds, reasonLabel, type Recommendation } from "../../lib/comparison";
import { formatAge, formatDateTime, hostOf, plural, safeHttpUrl } from "../../lib/format";
import { formatCents } from "../../lib/money";
import { describeShipping } from "../../lib/shipping";
import styles from "./Offers.module.css";

export function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className={styles.icon}>
      <circle cx="7" cy="7" r="6.2" fill="currentColor" />
      <path d="M4 7.2l2 2 4-4.2" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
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

export function BuyLink({ offer, primary = false, text = false }: { offer: Offer; primary?: boolean; text?: boolean }) {
  const url = safeHttpUrl(offer.productUrl);
  if (!url) return <span className={styles.muted}>Link unavailable</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={text ? styles.buyText : primary ? styles.buyPrimary : styles.buy}
      title={`Opens ${hostOf(url)} in a new tab`}
    >
      {text ? "View listing" : "Visit store"}
      <span className="visually-hidden">
        {" "}
        at {offer.retailer.name} (opens in a new tab)
      </span>
      {!text && <ExternalIcon />}
    </a>
  );
}

function Checked({ o }: { o: Offer }) {
  const age = formatAge(o.freshness.lastCheckedAt);
  if (!age) return <>never checked</>;
  return (
    <time dateTime={o.freshness.lastCheckedAt ?? undefined} title={formatDateTime(o.freshness.lastCheckedAt) ?? undefined}>
      checked {age}
    </time>
  );
}

/** Price the row is ranked and shown on: delivered only where the backend gives an exact total. */
function rowPrice(o: Offer, rec: Recommendation | null): { cents: number | null; delivered: boolean } {
  if (rec?.basis === "DELIVERED" && o.eligibility.eligibleForDeliveredComparison && o.shippingBasis === "EXACT" && o.deliveredPriceCents !== null) {
    return { cents: o.deliveredPriceCents, delivered: true };
  }
  return { cents: o.itemPriceCents, delivered: false };
}

/** Ranked order: offers comparable on the basis first (ascending), the rest after in backend order. */
export function rankOffers(offers: Offer[], rec: Recommendation | null | undefined): Offer[] {
  if (!rec) return offers;
  const key = (o: Offer) => {
    if (!isRecommendable(o)) return null;
    const p = rowPrice(o, rec);
    return rec.basis === "DELIVERED" && !p.delivered ? null : p.cents;
  };
  return offers
    .map((o, i) => ({ o, i, p: key(o) }))
    .sort((a, b) => (a.p === null ? 1 : 0) - (b.p === null ? 1 : 0) || (a.p ?? 0) - (b.p ?? 0) || a.i - b.i)
    .map(x => x.o);
}

interface Props {
  group: OfferGroup;
  offers: Offer[];
  rec: Recommendation | null;
  label: string;
  /** Another condition or printing of this card has a current offer. */
  otherHasStock?: boolean;
}

/**
 * Current offers for ONE comparison group as a ranked list. The first row carries the only filled
 * "Visit store" button. "Lowest price" appears only when two or more stores are really compared.
 */
export function OfferList({ group, offers, rec, label, otherHasStock = false }: Props) {
  const rows = rankOffers(offers, rec);
  const stores = new Set(offers.filter(isRecommendable).map(o => o.retailer.id)).size;
  const lowest = rec?.isCrossRetailer ? lowestListingIds(group, rec) : new Set<string>();
  const delivered = rec?.basis === "DELIVERED";
  // An old check says nothing about today's stock, so it is never reported as "out of stock".
  const unconfirmed = [...group.offers, ...group.excludedOffers].some(isStale);

  return (
    <section className={styles.offers} aria-labelledby="offers-title">
      <h2 id="offers-title" className={styles.title}>
        {stores ? `${plural(stores, "store")} in stock` : unconfirmed ? "No prices checked in the last 24 hours" : "No stores in stock"}
        <span className="visually-hidden"> · {label}</span>
      </h2>
      {rows.length === 0 ? (
        otherHasStock && <p className={styles.none}>Other conditions are in stock.</p>
      ) : (
        <ul role="list" className={styles.list} aria-label={`Store offers, ${label}`}>
          {rows.map((o, i) => {
            const p = rowPrice(o, rec);
            const isLowest = lowest.has(o.listingId);
            const gap = rec && rec.isCrossRetailer && !isLowest && p.cents !== null && (!delivered || p.delivered) ? p.cents - rec.priceCents : null;
            const ship = describeShipping(o);
            return (
              <li key={o.listingId} className={styles.row} data-lowest={isLowest || undefined}>
                <div className={styles.store}>
                  <span className={styles.storeName}>{o.retailer.name}</span>
                  <span className={styles.meta}>
                    {o.inStock === true ? (
                      <span className={styles.inStock}>
                        <CheckIcon />
                        In stock
                      </span>
                    ) : o.inStock === false ? (
                      <span>Out of stock</span>
                    ) : (
                      <span>Availability unknown</span>
                    )}
                    <span aria-hidden="true">·</span>
                    <span title={ship.detail}>{p.delivered ? `Item ${formatCents(o.itemPriceCents, o.currency)} ${ship.label.toLowerCase()}` : ship.label}</span>
                    <span aria-hidden="true">·</span>
                    <Checked o={o} />
                  </span>
                </div>
                <div className={styles.price}>
                  <span className={`num ${styles.amount}`}>{formatCents(p.cents, o.currency) ?? "No price"}</span>
                  <span className={isLowest ? styles.lowest : styles.priceNote}>
                    {isLowest
                      ? delivered
                        ? "Lowest delivered"
                        : "Lowest price"
                      : gap !== null && gap > 0
                        ? `+${formatCents(gap, o.currency)}`
                        : p.delivered
                          ? "Delivered"
                          : "Item price"}
                  </span>
                </div>
                <div className={styles.action}>
                  <BuyLink offer={o} primary={i === 0} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function whyNot(o: Offer): string {
  if (isStale(o)) return "Not checked in the last 24 hours";
  if (o.inStock === false) return "Out of stock";
  const reasons = o.eligibility.exclusionReasons.filter(r => r !== "UNKNOWN_SHIPPING").map(reasonLabel);
  return reasons.length ? reasons.join(", ") : "Not comparable";
}

/** Stale, out-of-stock or otherwise excluded offers: never ranked, collapsed, status in words. */
export function NotCompared({ offers }: { offers: Offer[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!offers.length) return null;
  return (
    <div className={styles.notCompared}>
      <button type="button" className={styles.ncToggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(v => !v)}>
        <span aria-hidden="true" className={styles.sign}>
          {open ? "−" : "+"}
        </span>
        {offers.every(isStale) ? plural(offers.length, "older price") : plural(offers.length, "unavailable offer")}
      </button>
      <ul role="list" id={id} className={styles.ncList} hidden={!open}>
        {offers.map(o => (
          <li key={o.listingId} className={styles.ncRow}>
            <span className={styles.ncStore}>{o.retailer.name}</span>
            <span className={`num ${styles.ncPrice}`}>{isStale(o) ? "No current price" : formatCents(o.itemPriceCents, o.currency) ?? "No price"}</span>
            <span className={styles.ncWhy}>
              {whyNot(o)} · <Checked o={o} />
            </span>
            <BuyLink offer={o} text />
          </li>
        ))}
      </ul>
    </div>
  );
}
