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
import { ExcludedOffers, OffersTable, StaleOffers } from "./card/OffersTable";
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

function GradingNote({ groups }: { groups: OfferGroup[] }) {
  const graded = groups.some(g => g.compatibility.isGraded);
  const raw = groups.some(g => !g.compatibility.isGraded);
  if (!groups.length) return null;
  return (
    <span className={styles.infoPill}>
      <strong>Grading:</strong>{" "}
      {graded && raw ? "raw and graded copies are compared separately" : graded ? "only graded copies are listed right now" : "only raw copies are listed right now"}
    </span>
  );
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

  const offerCount = current.filter(isRecommendable).length;
  const basisDelivered = selected?.comparisonBasis === "DELIVERED";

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
          <div className={styles.case}>
            <CardImage src={c.imageUrl ?? variantImage} alt={[c.name, c.setName, c.collectorNumber].filter(Boolean).join(", ")} size="detail" tone="clear" eager />
          </div>
          <figcaption className={styles.caption}>
            Catalog or retailer image. Each store's listing photo shows the exact copy for sale.
          </figcaption>
        </figure>

        <div className={styles.summary}>
          <div className={styles.titleBlock}>
            <p className={styles.eyebrow}>
              {gameLabel(c.game)}
              {(c.setName ?? c.setCode) && ` · ${c.setName ?? c.setCode}`}
              {c.setName && c.setCode && <span className="num"> ({c.setCode})</span>}
              {c.category === "SEALED" && " · Sealed product"}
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
              <p className={styles.infoRow}>
                <GradingNote groups={groups} />
                <span className={styles.infoPill}>
                  <strong>Printing:</strong> {plural(variants.length, "printing")} tracked
                  {variants.length === 1 && ` (${variants[0]!.label})`}
                </span>
              </p>
            </>
          )}
        </div>

        {selected && (
          <div className={styles.aside}>
            <LowestPricePanel group={selected} offerCount={offerCount} />
          </div>
        )}
      </div>

      {selected && (
        <>
          <section id="compare" className={styles.section} aria-labelledby="offers-title">
            <div className={styles.sectionHead}>
              <div>
                <h2 id="offers-title" className={styles.h2}>
                  {offerCount > 1 ? `Compare ${plural(offerCount, "offer")}` : "Offers"} · {cond}
                </h2>
                <p className={styles.sectionSub}>
                  {variantLabel(selected.compatibility)} · {plural(current.length, "offer")} checked in the last{" "}
                  {offers.data?.freshnessPolicyHours ?? 24} h. Same printing, same {selected.compatibility.isGraded ? "grade" : "condition"}; other
                  conditions and grades are never ranked against these.
                </p>
              </div>
              {selected.comparisonBasis !== "NONE" && (
                <p className={styles.basis}>
                  <span className="visually-hidden">Ranked by </span>
                  <span className={basisDelivered ? undefined : styles.basisOn}>Item price</span>
                  <span className={basisDelivered ? styles.basisOn : undefined} title={basisDelivered ? undefined : "Needs confirmed shipping from every store"}>
                    {basisDelivered ? "Delivered price" : "Delivered · not available"}
                  </span>
                </p>
              )}
            </div>
            {current.length ? (
              <OffersTable
                offers={current}
                caption={`Current offers for ${c.name}, ${cond}`}
                lowestListingIds={lowestListingIds(selected, recommendation)}
                lowestLabel={recommendation?.basis === "DELIVERED" ? "Lowest delivered price" : "Lowest item price"}
                rec={recommendation}
              />
            ) : (
              <EmptyState title="No current offers for this printing and condition" />
            )}
            {excluded.stale.length > 0 && <StaleOffers offers={excluded.stale} />}
            {excluded.other.length > 0 && <ExcludedOffers offers={excluded.other} />}
            <p className={styles.note}>
              Shipping is shown only when PriceLens knows the retailer's policy; unknown shipping is never treated as
              free. Estimated amounts are labelled. The retailer's checkout sets the final amount.
            </p>
            {elsewhere.length > 0 && (
              <div className={styles.elsewhere}>
                <p>Elsewhere for this printing:</p>
                <ul role="list">
                  {elsewhere.map(({ g, rec }) => (
                    <li key={g.groupKey}>
                      <button type="button" className={styles.elsewhereButton} onClick={() => selectGroup(g.groupKey)}>
                        {conditionKeyLabel(g.compatibility)} from <span className="num">{formatCents(rec!.priceCents, rec!.currency)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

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
