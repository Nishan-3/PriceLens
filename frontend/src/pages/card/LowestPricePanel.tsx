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
      <div className={styles.panelMain}>
        <div className={styles.panelFigures}>
          <h2 id="lowest-title" className={styles.panelLabel}>
            {label} · {cond}
          </h2>
          <p className={`num ${styles.panelPrice}`}>{price}</p>
          <p className={styles.panelAt}>
            at <strong>{rec.offer.retailer.name}</strong> · {ship.label}
            {checked && ` · checked ${checked}`}
          </p>
        </div>
        <BuyLink offer={rec.offer} variant="primary" />
      </div>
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
