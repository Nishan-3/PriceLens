import type { Offer, OfferGroup } from "../../api/types";
import { conditionKeyLabel, isRecommendable, lowestListingIds, lowestRecommendation, type Recommendation } from "../../lib/comparison";
import { formatAge, formatDateTime, plural } from "../../lib/format";
import { formatCents } from "../../lib/money";
import { describeShipping } from "../../lib/shipping";
import { BuyLink } from "./OffersTable";
import styles from "./CardPage.module.css";

/** Price on the recommendation's own basis (item, or exact delivered). */
export function basisPrice(o: Offer, rec: Recommendation): number | null {
  if (rec.basis === "DELIVERED") {
    return o.eligibility.eligibleForDeliveredComparison && o.shippingBasis === "EXACT" ? o.deliveredPriceCents : null;
  }
  return o.itemPriceCents;
}

function names(list: string[]): string {
  if (list.length <= 2) return list.join(" and ");
  return `${list.length} other stores`;
}

/**
 * Price summary for ONE comparison group. Wording is deliberately factual: it names the basis
 * (item vs delivered), never claims "cheapest", "best deal" or guaranteed savings.
 */
export function LowestPricePanel({ group, offerCount }: { group: OfferGroup; offerCount: number }) {
  const rec = lowestRecommendation(group);
  const cond = conditionKeyLabel(group.compatibility);

  if (!rec) {
    return (
      <section className={styles.panel} aria-labelledby="lowest-title">
        <h2 id="lowest-title" className={styles.panelLabel}>
          No current offer · {cond}
        </h2>
        <p className={styles.panelNote}>
          No retailer has an in-stock offer for this printing and condition that was checked in the last 24 hours.
          Older or unavailable listings are shown below for reference.
        </p>
      </section>
    );
  }

  const price = formatCents(rec.priceCents, rec.currency);
  const ship = describeShipping(rec.offer);
  const label = rec.basis === "DELIVERED" ? "Lowest delivered price" : "Lowest item price";
  const checkedAt = rec.offer.freshness.lastCheckedAt;
  const checked = formatAge(checkedAt);
  const tiedIds = lowestListingIds(group, rec);
  const tied = [
    ...new Set(
      group.offers.filter(o => tiedIds.has(o.listingId) && o.retailer.id !== rec.offer.retailer.id).map(o => o.retailer.name),
    ),
  ];
  const ranked = group.offers.filter(isRecommendable).map(o => basisPrice(o, rec)).filter((v): v is number => v !== null);
  const low = Math.min(...ranked);
  const high = Math.max(...ranked);

  return (
    <section className={styles.panel} aria-labelledby="lowest-title">
      <h2 id="lowest-title" className={styles.panelLabel}>
        {label} · {cond}
      </h2>
      <p className={`num ${styles.panelPrice}`}>{price}</p>
      <p className={styles.panelAt}>
        at <strong>{rec.offer.retailer.name}</strong>
        {tied.length > 0 && <span className={styles.panelTie}> · tied with {names(tied)}</span>}
      </p>
      <dl className={styles.facts}>
        <div>
          <dt>Stores compared</dt>
          <dd>{rec.isCrossRetailer ? `${plural(rec.retailerCount, "store")} in stock` : "1 store in stock"}</dd>
        </div>
        {ranked.length > 1 && high > low && (
          <div>
            <dt>Price range</dt>
            <dd className="num">
              {formatCents(low, rec.currency)}–{formatCents(high, rec.currency)}
            </dd>
          </div>
        )}
        {checked && (
          <div>
            <dt>Last checked</dt>
            <dd>
              <span className="live-dot" aria-hidden="true" />
              <time dateTime={checkedAt ?? undefined} title={formatDateTime(checkedAt) ?? undefined}>
                {checked}
              </time>
            </dd>
          </div>
        )}
        <div>
          <dt>Shipping</dt>
          <dd className={ship.kind === "exact" ? undefined : styles.warnText} title={ship.detail}>
            {ship.label}
            {ship.kind !== "exact" && ship.kind !== "estimate" && " · set at checkout"}
          </dd>
        </div>
      </dl>
      <BuyLink offer={rec.offer} variant="primary" />
      {offerCount > 1 && (
        <a href="#compare" className={styles.panelSecondary}>
          Compare {plural(offerCount, "offer")} <span aria-hidden="true">↓</span>
        </a>
      )}
      <p className={styles.panelNote}>
        {rec.isCrossRetailer
          ? `Compared across ${plural(rec.retailerCount, "retailer")} with in-stock offers checked in the last 24 hours, all for this exact printing and condition.`
          : "Only one retailer has a current offer for this printing and condition, so there is nothing to compare it with."}{" "}
        {rec.basis === "DELIVERED"
          ? "Delivered prices use each retailer's published US shipping policy and exclude tax."
          : "Not every offer here has a known shipping cost, so offers are compared by item price. Shipping and tax are added at checkout."}{" "}
        The retailer's checkout sets the final amount.
      </p>
    </section>
  );
}
