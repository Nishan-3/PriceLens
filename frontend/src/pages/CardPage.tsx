import { useEffect, useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useItem, useSummary } from "../api/queries";
import type { CatalogItem, OfferGroup } from "../api/types";
import { ErrorState, PageLoading } from "../components/States";
import { conditionKeyLabel, groupStores, pickDefaultGroup, summarizeGroup, variantOptions } from "../lib/comparison";
import { formatRecorded, gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { searchHref } from "../lib/searchState";
import { cleanSetName, displayTitle } from "../lib/title";
import { GroupPicker } from "./card/GroupPicker";
import { ImageViewer } from "./card/ImageViewer";
import { OfferTable } from "./card/Offers";
import { Shelf } from "./HomePage";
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
        <span className={styles.priceNote}>
          {groupStores(group) > 1 && { IN: "Lowest in-stock price. ", OUT: "Sold out at every store. ", UNKNOWN: "Lowest price seen. " }[s.stock]}
          {s.stock === "OUT" ? "Sold out" : s.stock === "IN" ? "Was in stock" : "Seen"} {formatRecorded(s.observedAt)}
        </span>
      )}
    </p>
  );
}

/** What stores have asked for exactly this printing and condition, the difference, and the dates, so old prices never pass for current ones. */
function RecordedRange({ group }: { group: OfferGroup }) {
  const r = group.recorded;
  if (!r || r.spreadCents === 0) return null;
  const { currency } = group.compatibility;
  const [from, to] = [formatRecorded(r.oldestAt), formatRecorded(r.newestAt)];
  return (
    <p className={styles.range}>
      Recorded at {plural(r.stores, "store")} from <span className="num">{formatCents(r.lowestCents, currency)}</span> to <span className="num">{formatCents(r.highestCents, currency)}</span>, a difference of <strong className="num">{formatCents(r.spreadCents, currency)}</strong>.
      Seen {from === to ? from : `${from} to ${to}`}; {r.currentStores === 0 ? "none" : r.currentStores} in stock in the last 24 hours.
    </p>
  );
}

function CardView({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const detail = useItem(id);
  const summaryQuery = useSummary();
  const groups = useMemo(() => detail.data?.groups ?? [], [detail.data]);
  const variants = useMemo(() => variantOptions(groups), [groups]);
  const requested = params.get("group");
  const selected: OfferGroup | null = groups.find(g => g.groupKey === requested) ?? pickDefaultGroup(groups);
  const item = detail.data?.item;

  useEffect(() => {
    if (item) document.title = `${displayTitle(item).name} · PriceLens`;
  }, [item]);

  if (detail.isPending) return <PageLoading label="Loading card" />;
  if (!item) {
    return (
      <div className={`page ${styles.page}`}>
        <h1 className="visually-hidden">Product</h1>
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
  const title = displayTitle(item);
  const line = item.kind === "CARD" ? facts(item) : title.line;
  const summary = summaryQuery.data;
  const related = summary?.shop
    ? [...summary.shop.singles, ...summary.shop.sealed, ...summary.shop.budget, ...summary.valuable].filter((i, at, all) => i.id !== item.id && i.game === item.game && all.findIndex(x => x.id === i.id) === at)
    : [];

  return (
    <div className={styles.page}>
      <div className="page">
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
          <li aria-current="page">{title.name}</li>
        </ol>
      </nav>

      <div className={styles.layout}>
        {/* The selected printing's own artwork first, then the catalog image. */}
        <ImageViewer
          key={variant}
          item={item}
          src={(variants.length > 1 ? offerImage : null) ?? item.imageUrl ?? offerImage}
          alt={[item.name, cleanSetName(item), item.number].filter(Boolean).join(", ")}
        />

        <div className={styles.main}>
          <h1 className={styles.name}>{title.name}</h1>
          {line && <p className={styles.facts}>{line}</p>}
          {title.tags.length > 0 && (
            <ul role="list" className={styles.tags}>
              {title.tags.map(t => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
          {selected ? (
            <>
              <Headline group={selected} />
              <RecordedRange group={selected} />
              <GroupPicker variants={variants} selected={selected} onSelect={selectGroup} />
              <OfferTable group={selected} label={conditionKeyLabel(selected.compatibility)} />
              {title.name !== item.name && (
                <p className={styles.original}>
                  Listed by the store as “{item.name}”
                </p>
              )}
            </>
          ) : (
            <div className={styles.none}>
              <h2>No store price yet</h2>
              <p>
                {item.price
                  ? `Last seen for ${formatCents(item.price.cents, item.price.currency)} on ${formatRecorded(item.price.observedAt)}. PriceLens has no store listing for it now.`
                  : "PriceLens has not found it at the stores it covers so far."}
              </p>
              <div className={styles.noneLinks}>
                <Link to={searchHref({ q: title.name, game: item.game })}>Other versions of {title.name}</Link>
                <Link to={searchHref({ game: item.game, view: "priced" })}>{gameLabel(item.game)} with prices</Link>
              </div>
            </div>
          )}
        </div>
      </div>
      </div>
      <div className={styles.related}>
        <Shelf id="related-title" title={`More ${gameLabel(item.game)} with prices`} href={searchHref({ game: item.game, view: "priced" })} items={related.length >= 3 ? related : []} />
      </div>
    </div>
  );
}
