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
  variantKeyOf,
  variantLabel,
  variantOptions,
} from "../lib/comparison";
import { DOMAIN_LABELS, gameLabel, plural } from "../lib/format";
import { searchHref } from "../lib/searchState";
import { GroupPicker } from "./card/GroupPicker";
import { LowestPricePanel } from "./card/LowestPricePanel";
import { OffersTable } from "./card/OffersTable";
import { PriceHistoryChart } from "./card/PriceHistoryChart";
import NotFoundPage from "./NotFoundPage";
import styles from "./card/CardPage.module.css";

const ID_PATTERN = /^[1-9]\d{0,18}$/;

function IdentityList({ card }: { card: CardDetail }) {
  const rows: [string, string | null][] = [
    ["Set", card.setName ? (card.setCode ? `${card.setName} (${card.setCode})` : card.setName) : card.setCode],
    ["Number", card.collectorNumber ? `#${card.collectorNumber}` : null],
    ["Rarity", card.rarity],
    ["Edition", card.edition],
    ["Printing", [card.artworkVariant, card.parallelName, card.isPromo ? "Promo" : null].filter(Boolean).join(" · ") || null],
    ["Player", card.playerName],
    ["Team", card.team],
    ["Year", card.releaseYear ? String(card.releaseYear) : null],
    ["Serial", card.serialNumbered],
    ["Contents", card.packCount ? `${card.packCount} packs${card.cardsPerPack ? ` × ${card.cardsPerPack} cards` : ""}` : null],
  ];
  return (
    <dl className={styles.identity}>
      {rows
        .filter((r): r is [string, string] => Boolean(r[1]))
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={k === "Number" ? "num" : undefined}>{v}</dd>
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
          <li aria-current="page">{c.name}</li>
        </ol>
      </nav>

      <div className={styles.top}>
        <div className={styles.media}>
          <CardImage src={c.imageUrl ?? variantImage} alt={c.name} size="detail" eager />
        </div>

        <div className={styles.summary}>
          <p className={styles.eyebrow}>
            {gameLabel(c.game)} · {c.category === "SEALED" ? "Sealed product" : "Single"}
          </p>
          <h1 className={styles.name}>{c.name}</h1>
          <IdentityList card={c} />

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
                Current offers
              </h2>
              <p className={styles.sectionSub}>
                {variantLabel(selected.compatibility)} · {conditionKeyLabel(selected.compatibility)} ·{" "}
                {plural(current.length, "offer")} checked in the last {offers.data?.freshnessPolicyHours ?? 24} h
                {selected.comparisonBasis === "ITEM" && " · sorted by item price"}
                {selected.comparisonBasis === "DELIVERED" && " · sorted by delivered price"}
              </p>
            </div>
            {current.length ? (
              <OffersTable
                offers={current}
                caption={`Current offers for ${c.name}, ${conditionKeyLabel(selected.compatibility)}`}
                lowestListingIds={lowestListingIds(selected, recommendation)}
              />
            ) : (
              <EmptyState title="No current offers for this printing and condition" />
            )}
            <p className={styles.note}>
              Shipping is shown only when PriceLens knows the retailer's policy; unknown shipping is never treated as
              free. Estimated amounts are labelled. The retailer's checkout determines the final amount.
            </p>
          </section>

          {(excluded.stale.length > 0 || excluded.other.length > 0) && (
            <section className={styles.section} aria-labelledby="excluded-title">
              <details className={styles.excluded}>
                <summary>
                  <h2 id="excluded-title" className={styles.h2Inline}>
                    Offers not compared ({excluded.stale.length + excluded.other.length})
                  </h2>
                  <span className={styles.sectionSub}>
                    Out of stock, unavailable, or not checked in the last 24 hours. Never shown as the lowest price.
                  </span>
                </summary>
                {excluded.stale.length > 0 && (
                  <div className={styles.excludedGroup}>
                    <h3 className={styles.h3}>Stale: not checked in the last 24 hours</h3>
                    <OffersTable offers={excluded.stale} caption="Stale offers" showReasons />
                  </div>
                )}
                {excluded.other.length > 0 && (
                  <div className={styles.excludedGroup}>
                    <h3 className={styles.h3}>Unavailable or not comparable</h3>
                    <OffersTable offers={excluded.other} caption="Excluded offers" showReasons />
                  </div>
                )}
              </details>
            </section>
          )}

          <div className={styles.section}>
            <PriceHistoryChart key={variantKeyOf(selected.compatibility) + selected.groupKey} cardId={id} compatibility={selected.compatibility} />
          </div>
        </>
      )}
    </div>
  );
}
