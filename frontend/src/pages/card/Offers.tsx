import type { Offer, OfferGroup } from "../../api/types";
import { currentOffers, isRecommendable, lowestListingIds, lowestRecommendation, recordedOffers, type Recommendation } from "../../lib/comparison";
import { formatAge, formatDateTime, hostOf, plural, safeHttpUrl } from "../../lib/format";
import { formatCents } from "../../lib/money";
import { describeShipping } from "../../lib/shipping";
import styles from "./Offers.module.css";

function StoreLink({ offer, primary }: { offer: Offer; primary: boolean }) {
  const url = safeHttpUrl(offer.productUrl);
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={primary ? styles.buyPrimary : styles.buy}
      title={`Opens ${hostOf(url)} in a new tab`}
    >
      Visit store
      <span className="visually-hidden"> {offer.retailer.name} (opens in a new tab)</span>
    </a>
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

/** Stock is stated in the present tense only for a check from the last 24 hours. */
function availability(o: Offer, current: boolean): string {
  if (current) return "In stock";
  const out = o.inStock === false || o.availableQuantity === 0;
  if (o.freshness.isFresh) return out ? "Sold out" : "Not confirmed";
  return out ? "Was sold out" : o.inStock ? "Was in stock" : "Not confirmed";
}

/** One row per store: its first (cheapest) listing, and how many more it has in the same printing and condition. */
export function byStore(offers: Offer[]): { offer: Offer; more: number }[] {
  const rows = new Map<string, { offer: Offer; more: number }>();
  for (const offer of offers) {
    const row = rows.get(offer.retailer.id);
    if (row) row.more++;
    else rows.set(offer.retailer.id, { offer, more: 0 });
  }
  return [...rows.values()];
}

function Row({ o, more, current, rec, lowest, language, shipping, only }: { shipping: boolean; only: boolean; o: Offer; more: number; current: boolean; rec: Recommendation | null; lowest: boolean; language: string | null }) {
  const p = current ? rowPrice(o, rec) : { cents: o.itemPriceCents, delivered: false };
  const ship = describeShipping(o);
  const checked = o.freshness.lastCheckedAt ?? o.freshness.observedAt;
  return (
    <tr data-lowest={lowest || undefined} data-recorded={!current || undefined}>
      <th scope="row" className={styles.store}>
        {o.retailer.name}
        {more > 0 && <span className={styles.more}>{plural(more, "more listing")} from this price</span>}
        {language && !o.language && <span className={styles.more}>Language not stated</span>}
      </th>
      <td className={styles.price}>
        <span className="num">{formatCents(p.cents, o.currency) ?? "No price"}</span>
        {lowest && <span className={styles.lowest}>{p.delivered ? "Lowest delivered" : current ? "Lowest price" : "Lowest recorded"}</span>}
      </td>
      {shipping && (
        <td className={styles.shipping} title={ship.detail}>
          {p.delivered ? `Included (${ship.label.toLowerCase()})` : ship.kind === "unknown" ? "At checkout" : ship.label}
        </td>
      )}
      <td className={styles.stock}>
        <span className={current ? styles.inStock : undefined}>{availability(o, current)}</span>
      </td>
      <td className={styles.checked}>
        <time dateTime={checked} title={formatDateTime(checked) ?? undefined}>
          {formatAge(checked)}
        </time>
      </td>
      <td className={styles.action}>
        <StoreLink offer={o} primary={current || (only && o.inStock !== false && o.availableQuantity !== 0)} />
      </td>
    </tr>
  );
}

/**
 * Retailer comparison for ONE printing and condition. Offers verified in the last 24 hours come first
 * and are the only ones ranked or marked lowest; older records follow under their own heading.
 */
export function OfferTable({ group, label }: { group: OfferGroup; label: string }) {
  const rec = lowestRecommendation(group);
  const current = rankOffers(currentOffers(group), rec);
  // By price, so the table reads as a comparison; each row still says whether that store had it.
  const recorded = recordedOffers(group).sort((a, b) => a.itemPriceCents! - b.itemPriceCents!);
  const past = byStore(recorded);
  const low = !current.length && past.length > 1 && past[0]!.offer.itemPriceCents! < past.at(-1)!.offer.itemPriceCents! ? past[0]!.offer.itemPriceCents : null;
  const lowest = rec?.isCrossRetailer ? lowestListingIds(group, rec) : new Set<string>();
  const stores = new Set([...current, ...recorded].map(o => o.retailer.id)).size;
  if (!stores) return null;
  // A column that would say "at checkout" on every row says it once below instead.
  const shipping = [...current, ...recorded].some(o => describeShipping(o).kind !== "unknown");
  const row = { shipping, only: stores === 1 };

  return (
    <section className={styles.offers} aria-labelledby="offers-title">
      <h2 id="offers-title" className={styles.title}>
        {plural(stores, "store")}
        <span className="visually-hidden"> · {label}</span>
      </h2>
      <table className={styles.table} aria-label={`Store prices, ${label}`}>
        <thead>
          <tr>
            <th scope="col">Store</th>
            <th scope="col">Price</th>
            {shipping && <th scope="col">Shipping</th>}
            <th scope="col">Availability</th>
            <th scope="col">Last seen</th>
            <th scope="col">
              <span className="visually-hidden">Link</span>
            </th>
          </tr>
        </thead>
        {current.length > 0 && (
          <tbody aria-label="Current offers">
            {byStore(current).map(({ offer: o, more }) => (
              <Row key={o.listingId} {...row} o={o} more={more} current language={group.compatibility.language} rec={rec} lowest={lowest.has(o.listingId)} />
            ))}
          </tbody>
        )}
        {recorded.length > 0 && (
          <tbody aria-label="Past prices">
            <tr className={styles.divider}>
              <th scope="rowgroup" colSpan={shipping ? 6 : 5}>
                Past prices <span>may have changed or sold</span>
              </th>
            </tr>
            {past.map(({ offer: o, more }) => (
              <Row key={o.listingId} {...row} o={o} more={more} current={false} language={group.compatibility.language} rec={null} lowest={low !== null && o.itemPriceCents === low} />
            ))}
          </tbody>
        )}
      </table>
      {!shipping && <p className={styles.note}>Shipping is added at the store's checkout.</p>}
    </section>
  );
}
