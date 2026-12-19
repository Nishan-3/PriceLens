import { useEffect, useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useCard, useOffers } from "../api/queries";
import type { CardDetail, OfferGroup } from "../api/types";
import { CardImage } from "../components/CardImage";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import {
  conditionKeyLabel,
  currentOffers,
  lowestListingIds,
  lowestRecommendation,
  partitionExcluded,
  pickDefaultGroup,
  sortGroupsForPicker,
  variantKeyOf,
  variantLabel,
  variantOptions,
} from "../lib/comparison";
import { DOMAIN_LABELS, gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { searchHref } from "../lib/searchState";
import { GroupPicker } from "./card/GroupPicker";
import { LowestPricePanel } from "./card/LowestPricePanel";
import { OffersTable, StaleOffers } from "./card/OffersTable";
import { PriceHistoryChart } from "./card/PriceHistoryChart";
import NotFoundPage from "./NotFoundPage";
import styles from "./card/CardPage.module.css";

const ID_PATTERN = /^[1-9]\d{0,18}$/;

function trackedListings(groups: OfferGroup[]): string | null {
  const listings = new Set<string>();
  const retailers = new Set<string>();
  for (const g of groups) {
    for (const o of [...g.offers, ...g.excludedOffers]) {
      listings.add(o.listingId);
      retailers.add(o.retailer.id);
    }
  }
  if (!listings.size) return null;
  return `${plural(listings.size, "listing")} at ${plural(retailers.size, "store")}, all conditions`;
}

function CardDetails({ card, groups }: { card: CardDetail; groups: OfferGroup[] }) {
  const rows: [string, string | null][] = [
    ["Game", gameLabel(card.game)],
    ["Set", card.setName ? (card.setCode ? `${card.setName} (${card.setCode})` : card.setName) : card.setCode],
    ["Collector number", card.collectorNumber],
    ["Rarity", card.rarity],
    ["Edition", card.edition],
    ["Printing", [card.artworkVariant, card.parallelName, card.isPromo ? "Promo" : null].filter(Boolean).join(" · ") || null],
    ["Player", card.playerName],
    ["Team", card.team],
    ["Year", card.releaseYear ? String(card.releaseYear) : null],
    ["Serial", card.serialNumbered],
    ["Contents", card.packCount ? `${card.packCount} packs${card.cardsPerPack ? ` × ${card.cardsPerPack} cards` : ""}` : null],
    ["Tracked listings", trackedListings(groups)],
  ];
  return (
    <dl className={styles.details}>
      {rows
        .filter((r): r is [string, string] => Boolean(r[1]))
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={k === "Collector number" ? "num" : undefined}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

export default function CardPage() {
  const { id = "" } = useParams();
  if (!ID_PATTERN.test(id)) return <NotFoundPage />;
  return <CardView id={id} />;
}

function CardView({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const card = useCard(id);
  const offers = useOffers(id);

  const groups = useMemo(() => offers.data?.groups ?? [], [offers.data]);
  const variants = useMemo(() => variantOptions(groups), [groups]);
  const requested = params.get("group");
  const selected: OfferGroup | null = groups.find(g => g.groupKey === requested) ?? pickDefaultGroup(groups);

  useEffect(() => {
    if (card.data) document.title = `${card.data.name} · PriceLens`;
  }, [card.data]);

  if (card.isPending) return <PageLoading label="Loading card" />;
  if (card.isError) {
    return (
      <div className={`page ${styles.page}`}>
        <ErrorState error={card.error} onRetry={() => void card.refetch()} />
      </div>
    );
  }
  const c = card.data;
  const selectGroup = (groupKey: string) => {
    const next = new URLSearchParams(params);
    next.set("group", groupKey);
    setParams(next, { replace: true, preventScrollReset: true });
  };

  const variantImage =
    selected && c.variants.find(v => v.variantId === selected.compatibility.variantId)?.imageUrl;
  const recommendation = selected ? lowestRecommendation(selected) : null;
  const current = selected ? currentOffers(selected) : [];
  const excluded = selected ? partitionExcluded(selected) : { stale: [], other: [] };

  const cond = selected ? conditionKeyLabel(selected.compatibility) : "";
  const tags = [
    selected?.compatibility.rarity ?? c.rarity,
    selected?.compatibility.edition ?? c.edition,
    selected?.compatibility.language,
    selected?.compatibility.finish,
    c.isPromo ? "Promo" : null,
  ].filter((t, i, all): t is string => Boolean(t) && all.indexOf(t) === i);
  // Other conditions/grades of the SAME printing, each with its own group's lowest offer.
  const elsewhere = selected
    ? sortGroupsForPicker(variants.find(v => v.key === variantKeyOf(selected.compatibility))?.groups ?? [])
        .filter(g => g.groupKey !== selected.groupKey)
        .map(g => ({ g, rec: lowestRecommendation(g) }))
        .filter(x => x.rec !== null)
    : [];

  return (
    <div className={`page ${styles.page}`}>
      <nav aria-label="Breadcrumb" className={styles.crumbs}>
        <ol role="list">
          <li>
            <Link to="/">Home</Link>
          </li>
          <li>
            <Link to={searchHref({ domain: c.collectibleDomain })}>{DOMAIN_LABELS[c.collectibleDomain] ?? c.collectibleDomain}</Link>
          </li>
          <li>
            <Link to={searchHref({ domain: c.collectibleDomain, game: c.game })}>{gameLabel(c.game)}</Link>
          </li>
          {c.setName && (
            <li>
              <Link to={searchHref({ domain: c.collectibleDomain, game: c.game, set: c.setName })}>{c.setName}</Link>
            </li>
          )}
          <li aria-current="page">{c.name}</li>
        </ol>
      </nav>

      <div className={styles.top}>
        <figure className={styles.media}>
          <CardImage src={c.imageUrl ?? variantImage} alt={c.name} size="detail" eager />
          <figcaption className={styles.caption}>
            Image from the catalog or a retailer listing. Check the listing photo for the exact copy.
          </figcaption>
        </figure>

        <div className={styles.summary}>
          <div className={styles.titleBlock}>
            <p className={styles.eyebrow}>
              {[gameLabel(c.game), c.setName ?? c.setCode, c.category === "SEALED" ? "Sealed product" : null]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <h1 className={styles.name}>{c.name}</h1>
            {(c.collectorNumber || tags.length > 0) && (
              <p className={styles.tags}>
                {c.collectorNumber && <span className={`num ${styles.number}`}>{c.collectorNumber}</span>}
                {tags.map(t => (
                  <span key={t} className={styles.tag}>
                    {t}
                  </span>
                ))}
              </p>
            )}
          </div>

          {offers.isPending && <PageLoading label="Loading offers" />}
          {offers.isError && <ErrorState error={offers.error} onRetry={() => void offers.refetch()} compact />}
          {offers.data && !selected && (
            <EmptyState title="No retailer offers yet">
              <p>PriceLens hasn't matched any active retailer listing to this card.</p>
            </EmptyState>
          )}
          {selected && (
            <>
              <GroupPicker variants={variants} selected={selected} onSelect={selectGroup} />
              <LowestPricePanel group={selected} />
            </>
          )}
        </div>
      </div>

      {selected && (
        <>
          <section className={styles.section} aria-labelledby="offers-title">
            <div className={styles.sectionHead}>
              <h2 id="offers-title" className={styles.h2}>
                Offers · {cond}
              </h2>
              <p className={styles.sectionSub}>
                {variantLabel(selected.compatibility)} · {plural(current.length, "offer")} checked in the last{" "}
                {offers.data?.freshnessPolicyHours ?? 24} h
                {selected.comparisonBasis === "ITEM" && ", ranked by item price"}
                {selected.comparisonBasis === "DELIVERED" && ", ranked by delivered price"}. Other conditions and grades
                are listed separately and never ranked against these.
              </p>
            </div>
            {current.length ? (
              <OffersTable
                offers={current}
                caption={`Current offers for ${c.name}, ${cond}`}
                lowestListingIds={lowestListingIds(selected, recommendation)}
                lowestLabel={recommendation?.basis === "DELIVERED" ? "Lowest delivered price" : "Lowest item price"}
              />
            ) : (
              <EmptyState title="No current offers for this printing and condition" />
            )}
            {excluded.stale.length > 0 && <StaleOffers offers={excluded.stale} />}
            <p className={styles.note}>
              Shipping is shown only when PriceLens knows the retailer's policy; unknown shipping is never treated as
              free. Estimated amounts are labelled. The retailer's checkout sets the final amount.
            </p>
            {elsewhere.length > 0 && (
              <p className={styles.elsewhere}>
                Elsewhere for this printing:{" "}
                {elsewhere.map(({ g, rec }, i) => (
                  <span key={g.groupKey}>
                    {i > 0 && " · "}
                    <a
                      href={`?group=${encodeURIComponent(g.groupKey)}`}
                      onClick={e => {
                        e.preventDefault();
                        selectGroup(g.groupKey);
                      }}
                    >
                      {conditionKeyLabel(g.compatibility)} from{" "}
                      <span className="num">{formatCents(rec!.priceCents, rec!.currency)}</span>
                    </a>
                  </span>
                ))}
              </p>
            )}
          </section>

          {excluded.other.length > 0 && (
            <section className={styles.section} aria-labelledby="excluded-title">
              <details className={styles.excluded}>
                <summary>
                  <h2 id="excluded-title" className={styles.h2Inline}>
                    Unavailable offers ({excluded.other.length})
                  </h2>
                  <span className={styles.sectionSub}>
                    Out of stock or not comparable. Listed for reference, never shown as the lowest price.
                  </span>
                </summary>
                <div className={styles.excludedGroup}>
                  <OffersTable offers={excluded.other} caption="Excluded offers" showReasons />
                </div>
              </details>
            </section>
          )}

          <div className={styles.section}>
            <PriceHistoryChart key={variantKeyOf(selected.compatibility) + selected.groupKey} cardId={id} compatibility={selected.compatibility} />
          </div>
        </>
      )}

      <section className={styles.section} aria-labelledby="details-title">
        <h2 id="details-title" className={styles.h2}>
          Card details
        </h2>
        <CardDetails card={c} groups={groups} />
      </section>
    </div>
  );
}
