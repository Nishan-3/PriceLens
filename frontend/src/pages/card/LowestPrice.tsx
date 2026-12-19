import type { OfferGroup } from "../../api/types";
import { conditionKeyLabel, lowestListingIds, lowestRecommendation } from "../../lib/comparison";
import { formatAge, formatDateTime } from "../../lib/format";
import { formatCents } from "../../lib/money";
import { describeShipping } from "../../lib/shipping";
import { BuyLink } from "./OffersTable";
import styles from "./CardPage.module.css";

function names(list: string[]): string {
  if (list.length <= 2) return list.join(" and ");
  return `${list.length} other stores`;
}

/**
 * Lowest eligible price for ONE comparison group, inline beside the selectors. Wording names the
 * basis (item or delivered) and never claims savings or "best deal".
 */
export function LowestPrice({ group }: { group: OfferGroup }) {
  const rec = lowestRecommendation(group);
  const cond = conditionKeyLabel(group.compatibility);

  if (!rec) {
    return (
      <section className={styles.lowest} aria-labelledby="lowest-title">
        <div>
          <h2 id="lowest-title" className={styles.lowestLabel}>
            No current offer · {cond}
          </h2>
          <p className={styles.lowestNote}>
            No store has an in-stock offer for this printing and condition that was checked in the last 24 hours. Older or
            unavailable listings are listed under “Not compared”.
          </p>
        </div>
      </section>
    );
  }

  const ship = describeShipping(rec.offer);
  const checkedAt = rec.offer.freshness.lastCheckedAt;
  const checked = formatAge(checkedAt);
  const tiedIds = lowestListingIds(group, rec);
  const tied = [...new Set(group.offers.filter(o => tiedIds.has(o.listingId) && o.retailer.id !== rec.offer.retailer.id).map(o => o.retailer.name))];

  return (
    <section className={styles.lowest} aria-labelledby="lowest-title">
      <div>
        <h2 id="lowest-title" className={styles.lowestLabel}>
          {rec.basis === "DELIVERED" ? "Lowest delivered price" : "Lowest item price"} · {cond}
        </h2>
        <p className={`num ${styles.lowestPrice}`}>{formatCents(rec.priceCents, rec.currency)}</p>
      </div>
      <div className={styles.lowestAt}>
        <p>
          at <strong>{rec.offer.retailer.name}</strong>
          {tied.length > 0 && <> and {names(tied)}</>}
        </p>
        <p className={styles.lowestNote}>
          {rec.basis === "DELIVERED" ? "Includes shipping, before tax" : ship.kind === "estimate" ? `${ship.label}` : ship.kind === "exact" ? ship.label : "Shipping not listed"}
          {checked && (
            <>
              {" · checked "}
              <time dateTime={checkedAt ?? undefined} title={formatDateTime(checkedAt) ?? undefined}>
                {checked}
              </time>
            </>
          )}
          {!rec.isCrossRetailer && " · only one store has a current offer"}
        </p>
      </div>
      <div className={styles.lowestCta}>
        <BuyLink offer={rec.offer} variant="primary" />
      </div>
    </section>
  );
}
