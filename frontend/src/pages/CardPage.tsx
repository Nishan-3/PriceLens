import { useEffect, useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { isBeta } from "../api/client";
import { useItem } from "../api/queries";
import type { CatalogItem, OfferGroup } from "../api/types";
import { cleanSetName } from "../components/ProductCard";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import { conditionKeyLabel, pickDefaultGroup, summarizeGroup, variantOptions } from "../lib/comparison";
import { formatRecorded, gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { searchHref } from "../lib/searchState";
import { GroupPicker } from "./card/GroupPicker";
import { ImageViewer } from "./card/ImageViewer";
import { OfferTable } from "./card/Offers";
import NotFoundPage from "./NotFoundPage";
import styles from "./card/CardPage.module.css";

const ID_PATTERN = /^s?[1-9]\d{0,17}$/;
const NOT_A_VALUE = new Set(["none", "unspecified", "unknown", "n/a"]);

function facts(item: CatalogItem): string {
  return [cleanSetName(item), item.number ? `No. ${item.number}` : null, item.rarity, item.artwork, item.category === "SEALED" ? "Sealed" : null, item.isPromo ? "Promo" : null]
    .filter((v, i, all): v is string => Boolean(v) && !NOT_A_VALUE.has(v!.toLowerCase()) && all.indexOf(v) === i)
    .join(" · ");
}

export default function CardPage() {
  const { id = "" } = useParams();
  if (!ID_PATTERN.test(id)) return <NotFoundPage />;
  return <CardView key={id} id={id} />;
}

/** Headline price of ONE printing and condition: a current offer, or a clearly dated record. */
function Headline({ group }: { group: OfferGroup }) {
  const s = summarizeGroup(group);
  if (!s) return null;
  return (
    <p className={styles.headline}>
      <span className={`num ${styles.price}`}>{formatCents(s.cents, s.currency)}</span>
      {s.isCurrent ? (
        <span className={styles.priceNote}>
          <span className={styles.inStock}>In stock</span> at {plural(s.inStockStores, "store")}
        </span>
      ) : (
        <span className={styles.priceNote}>Lowest recorded price, {formatRecorded(s.observedAt)}</span>
      )}
    </p>
  );
}

/** What stores have asked for exactly this printing and condition, with the dates, so old prices never pass for current ones. */
function RecordedRange({ group }: { group: OfferGroup }) {
  const r = group.recorded;
  if (!r || r.spreadCents === 0) return null;
  const [from, to] = [formatRecorded(r.oldestAt), formatRecorded(r.newestAt)];
  const { currency } = group.compatibility;
  return (
    <p className={styles.range}>
      Recorded at {plural(r.stores, "store")} from <span className="num">{formatCents(r.lowestCents, currency)}</span> to <span className="num">{formatCents(r.highestCents, currency)}</span>
      {from === to ? `, ${from}` : `, ${from} to ${to}`}. {r.currentStores === 0 ? "None" : r.currentStores} in stock in the last 24 hours.
    </p>
  );
}

function CardView({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const detail = useItem(id);
  const groups = useMemo(() => detail.data?.groups ?? [], [detail.data]);
  const variants = useMemo(() => variantOptions(groups), [groups]);
  const requested = params.get("group");
  const selected: OfferGroup | null = groups.find(g => g.groupKey === requested) ?? pickDefaultGroup(groups);
  const item = detail.data?.item;

  useEffect(() => {
    if (item) document.title = `${item.name} · PriceLens`;
  }, [item]);

  if (detail.isPending) return <PageLoading label="Loading card" />;
  if (!item) {
    return (
      <div className={`page ${styles.page}`}>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </div>
    );
  }
  const selectGroup = (groupKey: string) => {
    const next = new URLSearchParams(params);
    next.set("group", groupKey);
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const variant = selected?.compatibility.variantId;
  const offerImage = [...(selected?.offers ?? []), ...(selected?.excludedOffers ?? [])].find(o => o.imageUrl)?.imageUrl;
  const line = facts(item);

  return (
    <div className={`page ${styles.page}`}>
      <nav aria-label="Breadcrumb" className={styles.crumbs}>
        <ol role="list">
          <li>
            <Link to={searchHref({ domain: item.domain, game: item.game })}>{gameLabel(item.game)}</Link>
          </li>
          {item.setName && (
            <li>
              <Link to={searchHref({ game: item.game, set: cleanSetName(item) ?? item.setName })}>{cleanSetName(item)}</Link>
            </li>
          )}
          <li aria-current="page">{item.name}</li>
        </ol>
      </nav>

      <div className={styles.layout}>
        {/* The selected printing's own artwork first, then the catalog image. */}
        <ImageViewer
          key={variant}
          src={(variants.length > 1 ? offerImage : null) ?? item.imageUrl ?? offerImage}
          alt={[item.name, cleanSetName(item), item.number].filter(Boolean).join(", ")}
        />

        <div className={styles.main}>
          <h1 className={styles.name}>{item.name}</h1>
          {line && <p className={styles.facts}>{line}</p>}
          {selected ? (
            <>
              <Headline group={selected} />
              <RecordedRange group={selected} />
              <GroupPicker variants={variants} selected={selected} onSelect={selectGroup} />
              <OfferTable group={selected} label={conditionKeyLabel(selected.compatibility)} />
            </>
          ) : (
            <EmptyState title="No store lists this card right now">
              {!item.price && isBeta() && <p>PriceLens covers only a few stores so far, so this card has no price yet.</p>}
              {item.price && (
                <p>
                  Last recorded price: {formatCents(item.price.cents, item.price.currency)} on {formatRecorded(item.price.observedAt)}.
                </p>
              )}
            </EmptyState>
          )}
        </div>
      </div>
    </div>
  );
}
