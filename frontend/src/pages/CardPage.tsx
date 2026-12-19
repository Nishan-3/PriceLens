import { useEffect, useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useCard, useOffers } from "../api/queries";
import type { CardDetail, OfferGroup } from "../api/types";
import { CardImage } from "../components/CardImage";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import {
  conditionKeyLabel,
  currentOffers,
  isRecommendable,
  lowestListingIds,
  lowestRecommendation,
  partitionExcluded,
  pickDefaultGroup,
  variantKeyOf,
  variantOptions,
} from "../lib/comparison";
import { gameLabel, plural } from "../lib/format";
import { searchHref } from "../lib/searchState";
import { GroupPicker } from "./card/GroupPicker";
import { LowestPrice } from "./card/LowestPrice";
import { InfoIcon, NotCompared, OffersTable } from "./card/OffersTable";
import { PriceHistoryChart } from "./card/PriceHistoryChart";
import NotFoundPage from "./NotFoundPage";
import styles from "./card/CardPage.module.css";

const ID_PATTERN = /^[1-9]\d{0,18}$/;

/** Identity facts shown once, next to the title. Values come from the selected group when it has them. */
function specs(card: CardDetail, group: OfferGroup | null): [string, string][] {
  const c = group?.compatibility;
  const rows: [string, string | null | undefined][] = [
    ["No.", card.collectorNumber],
    ["Rarity", c?.rarity ?? card.rarity],
    ["Edition", c?.edition ?? card.edition],
    ["Finish", c?.finish],
    ["Language", c?.language],
    ["Printing", [card.artworkVariant, card.parallelName, card.isPromo ? "Promo" : null].filter(Boolean).join(" · ") || null],
    ["Player", card.playerName],
    ["Team", card.team],
    ["Year", card.releaseYear ? String(card.releaseYear) : null],
    ["Serial", card.serialNumbered],
    ["Contents", card.packCount ? `${card.packCount} packs${card.cardsPerPack ? ` × ${card.cardsPerPack} cards` : ""}` : null],
  ];
  const skip = new Set(["none", "unspecified", "unknown", "n/a"]);
  return rows.filter((r): r is [string, string] => Boolean(r[1]) && !skip.has(String(r[1]).trim().toLowerCase()));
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

  const variantImage = selected && c.variants.find(v => v.variantId === selected.compatibility.variantId)?.imageUrl;
  const recommendation = selected ? lowestRecommendation(selected) : null;
  const current = selected ? currentOffers(selected) : [];
  const excluded = selected ? partitionExcluded(selected) : { stale: [], other: [] };
  const cond = selected ? conditionKeyLabel(selected.compatibility) : "";
  const storeCount = new Set(current.filter(isRecommendable).map(o => o.retailer.id)).size;
  const delivered = recommendation?.basis === "DELIVERED";
  const set = c.setName ?? c.setCode;

  return (
    <div className={`page ${styles.page}`}>
      <nav aria-label="Breadcrumb" className={styles.crumbs}>
        <ol role="list">
          <li>
            <Link to="/">Home</Link>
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

      <section className={styles.top} aria-labelledby="card-title">
        <figure className={styles.media}>
          <CardImage src={c.imageUrl ?? variantImage} alt={[c.name, set, c.collectorNumber].filter(Boolean).join(", ")} size="detail" eager />
          <figcaption className={styles.caption}>Image from a store listing</figcaption>
        </figure>

        <div className={styles.summary}>
          <div>
            <p className={styles.context}>
              {gameLabel(c.game)}
              {set && ` · ${set}`}
              {c.category === "SEALED" && " · Sealed product"}
            </p>
            <h1 id="card-title" className={styles.name}>
              {c.name}
            </h1>
            <dl className={styles.specs}>
              {specs(c, selected).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd className={k === "No." ? "num" : undefined}>{v}</dd>
                </div>
              ))}
            </dl>
          </div>

          {offers.isPending && <PageLoading label="Loading offers" />}
          {offers.isError && <ErrorState error={offers.error} onRetry={() => void offers.refetch()} compact />}
          {offers.data && !selected && (
            <EmptyState title="No store offers yet">
              <p>PriceLens hasn't matched any store listing to this card.</p>
            </EmptyState>
          )}
          {selected && (
            <>
              <GroupPicker variants={variants} selected={selected} onSelect={selectGroup} />
              <p className={styles.pickNote}>
                {variants.length === 1 ? `One printing listed: ${variants[0]!.label}. ` : ""}
                Prices below compare this {selected.compatibility.isGraded ? "grade" : "condition"} only.
              </p>
              <LowestPrice group={selected} />
            </>
          )}
        </div>
      </section>

      {selected && (
        <>
          <section id="compare" className={styles.compare} aria-labelledby="offers-title">
            <div className={styles.compareHead}>
              <h2 id="offers-title" className={styles.h2}>
                {storeCount > 1 ? `Compare ${plural(storeCount, "store")}` : "Store offers"} · {cond}
              </h2>
              <p className={styles.compareSub}>
                {delivered ? "Lowest delivered price first." : "Lowest item price first."} Same card, printing and{" "}
                {selected.compatibility.isGraded ? "grade" : "condition"} in every row.
              </p>
            </div>
            {current.length ? (
              <OffersTable
                offers={current}
                caption={`Store offers for ${c.name}, ${cond}`}
                lowestListingIds={lowestListingIds(selected, recommendation)}
                rec={recommendation}
              />
            ) : (
              <p className={styles.noCurrent}>No store has a current offer for this printing and condition.</p>
            )}
            <div className={styles.compareNote}>
              <InfoIcon />
              <p>
                {delivered
                  ? "Delivered prices use each store's published US shipping policy and exclude tax. "
                  : current.length
                    ? "Not every store here publishes shipping for this card, so stores are compared by item price and there's no delivered-price column. "
                    : ""}
                Unknown shipping is never shown as free, and estimated shipping is labelled. The store's checkout sets the final amount.
              </p>
            </div>
            <NotCompared offers={[...excluded.stale, ...excluded.other]} />
          </section>

          <PriceHistoryChart key={variantKeyOf(selected.compatibility) + selected.groupKey} cardId={id} compatibility={selected.compatibility} />
        </>
      )}
    </div>
  );
}
