import { useEffect, useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useCard, useOffers } from "../api/queries";
import type { CardDetail, OfferGroup } from "../api/types";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import {
  conditionKeyLabel,
  currentOffers,
  lowestRecommendation,
  partitionExcluded,
  pickDefaultGroup,
  variantKeyOf,
  variantOptions,
} from "../lib/comparison";
import { gameLabel } from "../lib/format";
import { searchHref } from "../lib/searchState";
import { GroupPicker } from "./card/GroupPicker";
import { ImageViewer } from "./card/ImageViewer";
import { NotCompared, OfferList } from "./card/Offers";
import { PriceHistoryChart } from "./card/PriceHistoryChart";
import NotFoundPage from "./NotFoundPage";
import styles from "./card/CardPage.module.css";

const ID_PATTERN = /^[1-9]\d{0,18}$/;

/** Printing facts in one line of values ("Holo Rare · Holofoil · English · Unlimited"). */
function printingFacts(card: CardDetail, group: OfferGroup | null): string {
  const c = group?.compatibility;
  const values = [
    c?.rarity ?? card.rarity,
    c?.finish,
    c?.language,
    c?.edition ?? card.edition,
    card.artworkVariant,
    card.parallelName,
    card.isPromo ? "Promo" : null,
    card.playerName,
    card.team,
    card.releaseYear ? String(card.releaseYear) : null,
    card.serialNumbered,
    card.packCount ? `${card.packCount} packs${card.cardsPerPack ? ` × ${card.cardsPerPack} cards` : ""}` : null,
  ];
  const skip = new Set(["none", "unspecified", "unknown", "n/a"]);
  return values
    .filter((v): v is string => Boolean(v) && !skip.has(String(v).trim().toLowerCase()))
    .filter((v, i, all) => all.indexOf(v) === i)
    .join(" · ");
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
  const set = c.setName ?? c.setCode;
  const facts = printingFacts(c, selected);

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

      <div className={styles.layout}>
        <ImageViewer src={c.imageUrl ?? variantImage} alt={[c.name, set, c.collectorNumber].filter(Boolean).join(", ")} />

        <div className={styles.main}>
          <p className={styles.context}>
            {[gameLabel(c.game), set, c.collectorNumber ? `No. ${c.collectorNumber}` : null, c.category === "SEALED" ? "Sealed" : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <h1 className={styles.name}>{c.name}</h1>
          {facts && <p className={styles.facts}>{facts}</p>}

          {offers.isPending && <PageLoading label="Loading offers" />}
          {offers.isError && <ErrorState error={offers.error} onRetry={() => void offers.refetch()} compact />}
          {offers.data && !selected && (
            <EmptyState title="No store offers yet">
              <p>No store listing has been matched to this card yet.</p>
            </EmptyState>
          )}
          {selected && (
            <>
              <GroupPicker variants={variants} selected={selected} onSelect={selectGroup} />
              <OfferList
                group={selected}
                offers={current}
                rec={recommendation}
                label={cond}
                otherHasStock={groups.some(g => g.groupKey !== selected.groupKey && lowestRecommendation(g) !== null)}
              />
              <NotCompared offers={[...excluded.stale, ...excluded.other]} />
              <PriceHistoryChart key={variantKeyOf(selected.compatibility) + selected.groupKey} cardId={id} compatibility={selected.compatibility} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
