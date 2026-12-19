import type { OfferGroup } from "../../api/types";
import { conditionKeyLabel, lowestRecommendation } from "../../lib/comparison";
import { formatAge, plural } from "../../lib/format";
import { formatCents } from "../../lib/money";
import { describeShipping } from "../../lib/shipping";
import { BuyLink } from "./OffersTable";
import styles from "./CardPage.module.css";

/**
 * Price summary for ONE comparison group. Wording is deliberately factual: it names the basis
 * (item vs delivered), never claims "cheapest", "best deal" or guaranteed savings.
 */
export function LowestPricePanel({ group }: { group: OfferGroup }) {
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
  const checked = formatAge(rec.offer.freshness.lastCheckedAt);

  return (
    <section className={styles.panel} aria-labelledby="lowest-title">
      <h2 id="lowest-title" className={styles.panelLabel}>
        {label} · {cond}
      </h2>
      <p className={styles.panelPrice}>
        <span className="num">{price}</span>
        <span className={styles.panelAt}>at {rec.offer.retailer.name}</span>
      </p>
      <p className={styles.panelMeta}>
        {rec.basis === "DELIVERED" ? (
          <>Includes {ship.label.toLowerCase()} from the retailer's published policy.</>
        ) : (
          <>
            {ship.kind === "estimate" && ship.totalLabel ? `${ship.totalLabel} (estimate). ` : ""}
            Not every offer here has a known shipping cost, so offers are compared by item price. Shipping is added at
            checkout.
          </>
        )}
      </p>
      <p className={styles.panelMeta}>
        {rec.isCrossRetailer
          ? `Compared across ${plural(rec.retailerCount, "retailer")} with in-stock offers checked in the last 24 hours.`
          : "Only one retailer has a current offer for this printing and condition, so there is nothing to compare it with."}
        {checked && ` Price checked ${checked}.`}
      </p>
      <div className={styles.panelActions}>
        <BuyLink offer={rec.offer} variant="primary" />
      </div>
      <p className={styles.panelFoot}>The retailer's checkout determines the final amount.</p>
    </section>
  );
}
