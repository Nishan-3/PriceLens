import { useEffect, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useSummary } from "../api/queries";
import type { CatalogItem, CatalogSummary, Comparison } from "../api/types";
import { CardImage } from "../components/CardImage";
import { GamePattern, ProductArt, gameColor } from "../components/ProductArt";
import { ProductCard, itemHref } from "../components/ProductCard";
import { SearchBox } from "../components/SearchBox";
import { ErrorState, Skeleton } from "../components/States";
import { CONDITION_LABELS, formatCount, formatRecorded, gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { searchHref } from "../lib/searchState";
import { displayTitle } from "../lib/title";
import styles from "./HomePage.module.css";

const TILES = 6;
const ROW = 5;

interface GameEntry {
  domain: CatalogItem["domain"];
  game: string;
  count: number;
}

/** Games to browse, largest first. In the hosted catalog the count is what can be bought, not every card ever printed. */
export function browsableGames(s: CatalogSummary): GameEntry[] {
  const priced = s.shop && new Map(s.shop.games.map(g => [`${g.domain} ${g.game}`, g.priced]));
  return s.games
    .map(g => ({ domain: g.domain, game: g.game, products: g.products, count: priced ? (priced.get(`${g.domain} ${g.game}`) ?? 0) : g.products }))
    .filter(g => g.count > 0)
    .sort((a, b) => b.products - a.products);
}

function Games({ summary }: { summary: CatalogSummary }) {
  const games = browsableGames(summary);
  const known = games.filter(g => g.game !== "UNKNOWN");
  const tiles = known.slice(0, TILES);
  const more = [...known.slice(TILES), ...games.filter(g => g.game === "UNKNOWN")];
  return (
    <>
      <ul role="list" className={styles.tiles}>
        {tiles.map(g => {
          return (
            <li key={`${g.domain}-${g.game}`}>
              <Link to={searchHref({ game: g.game })} className={styles.tile} style={{ "--game": gameColor(g.game) } as CSSProperties}>
                <span className={styles.tileText}>
                  <span className={styles.tileName}>{gameLabel(g.game)}</span>{" "}
                  <span className={`num ${styles.tileCount}`}>{formatCount(g.count)}{summary.shop && " with prices"}</span>
                </span>
                <span className={styles.tileArt}>
                  <GamePattern game={g.game} />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {more.length > 0 && (
        <nav aria-label="More games and sports" className={styles.more}>
          <ul role="list" className={styles.moreList}>
            {more.map(g => (
              <li key={`${g.domain}-${g.game}`}>
                <Link to={searchHref({ domain: g.domain, game: g.game })} className={styles.moreLink}>
                  {gameLabel(g.game)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </>
  );
}

export function Shelf({ id, title, href, items, children, tone }: { id: string; tone?: "tint" | "ink"; title: string; href?: string; items: CatalogItem[]; children?: ReactNode }) {
  if (!items.length) return null;
  return (
    <section aria-labelledby={id} className={tone ? styles.band : `page ${styles.section}`} data-tone={tone}>
     <div className={tone && "page"}>
      <div className={styles.sectionHead}>
        <h2 id={id} className="h2">
          {title}
        </h2>
        {href && (
          <Link to={href} className="link-more">
            See all<span className="visually-hidden"> {title.toLowerCase()}</span>
          </Link>
        )}
      </div>
      {children}
      <ul role="list" className={styles.cards}>
        {items.slice(0, ROW).map(c => (
          <li key={c.id}>
            <ProductCard item={c} />
          </li>
        ))}
      </ul>
     </div>
    </section>
  );
}

/** One card from each game in turn. */
export function widelyStocked(summary: CatalogSummary, size = ROW): CatalogItem[] {
  const rows = summary.shelves.map(s => s.items);
  const out: CatalogItem[] = [];
  for (let i = 0; i < 6 && out.length < size; i++) for (const r of rows) if (r[i] && out.length < size) out.push(r[i]!);
  return out;
}

/**
 * Where each store's price lies on a line that starts at the lowest price and ends at twice that, or at the highest price
 * if that is more. So a small gap looks small. Prices spread by ratio, so one dear store does not push the rest together.
 */
export function pricePositions(prices: number[]): number[] {
  const low = Math.min(...prices);
  const span = Math.log(Math.max(2, Math.max(...prices) / low));
  return prices.map(p => (Math.log(p / low) / span) * 100);
}

/** Present tense only for a price confirmed in the last 24 hours; older ones carry their date. */
const seenAt = (observedAt: string, store: string) => (Date.now() - Date.parse(observedAt) < 86_400_000 ? `In stock at ${store}` : `${store}, ${formatRecorded(observedAt)}`);

/** One line per product and one dot per store: the comparison itself, not another row of tiles. */
function Compare({ rows, id, title, lead, gap }: { rows: Comparison[]; id: string; title: string; lead: string; gap?: boolean }) {
  if (!rows.length) return null;
  const usd = (cents: number) => formatCents(cents, "USD");
  return (
    <section aria-labelledby={id} className={`page ${styles.section}`}>
      <div className={styles.sectionHead}>
        <h2 id={id} className="h2">
          {title}
        </h2>
        {!gap && (
          <Link to={searchHref({ minStores: 2 })} className="link-more">
            See all<span className="visually-hidden"> compared products</span>
          </Link>
        )}
      </div>
      <p className={styles.lead}>{lead}</p>
      <ul role="list" className={styles.compare}>
        {rows.map(({ item, condition, prices, cheapestStore, observedAt }) => {
          const label = displayTitle(item);
          return (
            <li key={item.id}>
              <Link to={itemHref(item)} className={styles.compareRow}>
                <span className={styles.compareArt}>
                  <CardImage item={item} size="thumb" />
                </span>
                <span className={styles.compareName}>
                  <strong>{label.name}</strong>
                  <span>{[gameLabel(item.game), item.category === "SEALED" ? null : label.line, condition && (CONDITION_LABELS[condition] ?? condition)].filter(Boolean).join(" · ")}</span>
                </span>
                <span className={styles.spread}>
                  <span className={styles.line} aria-hidden="true">
                    {pricePositions(prices).map((at, i) => (
                      <i key={i} style={{ left: `${at}%` }} data-low={i === 0 || undefined} />
                    ))}
                  </span>
                  <span className={`num ${styles.ends}`}>
                    {plural(prices.length, "store")}, {usd(prices[0]!)} to {usd(prices.at(-1)!)}{gap && <strong>, {usd(prices.at(-1)! - prices[0]!)} apart</strong>}
                  </span>
                </span>
                <span className={styles.best}>
                  <strong className="num">{usd(prices[0]!)}</strong>
                  <span>{seenAt(observedAt, cheapestStore)}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Up to five real products from different games beside the search. */
function heroItems(s: CatalogSummary): CatalogItem[] {
  const pool = [...(s.shop?.singles ?? []), ...s.shelves.map(x => x.items[0]), ...s.valuable].filter((i): i is CatalogItem => i?.category === "SINGLE");
  return pool.filter((i, at) => pool.findIndex(x => x.game === i.game) === at).slice(0, 5);
}

export default function HomePage() {
  const summary = useSummary();
  const s = summary.data;
  const compares = Boolean(s?.comparableCards);
  useEffect(() => {
    document.title = compares ? "PriceLens · Compare trading card prices across stores" : "PriceLens · Trading card prices";
  }, [compares]);
  const premium = (s?.shop?.premium ?? s?.valuable ?? []).slice(0, ROW);
  const leading = new Set(premium.map(i => i.id));

  return (
    <div>
      <section className={styles.hero} aria-labelledby="hero-title">
        <div className={`page ${styles.heroInner}`}>
          <div className={styles.heroText}>
            <h1 id="hero-title" className={styles.title}>
              Find your next card.
            </h1>
            <div className={styles.search}>
              <SearchBox size="hero" />
            </div>
            <p className={`num ${styles.counts}`} aria-live="polite">
              {s ? `${formatCount(s.priced ?? s.products)} products with prices from ${plural(s.stores, "store")}${s.stockedAtTwo && s.stockedAtTwo >= 100 ? `, ${formatCount(s.stockedAtTwo)} in stock at two or more` : ""}` : "\u00a0"}
            </p>
          </div>
          <div className={styles.heroArt} aria-hidden="true">
            {s && heroItems(s).map(i => <span key={i.id}>{i.imageUrl ? <CardImage item={i} size="thumb" /> : <ProductArt item={i} />}</span>)}
          </div>
        </div>
      </section>

      {s && compares && (
        <>
          <Compare id="compare-title" title="Compare prices" lead="Same product, same condition. Each dot is one store that had it in stock when last seen." rows={s.compare ?? []} />
          <Compare id="gaps-title" title="Biggest price gaps" lead="Same product, same condition, three or more stores." rows={s.spreads ?? []} gap />
        </>
      )}

      <section aria-labelledby="games-title" className={`page ${styles.section}`}>
        <div className={styles.sectionHead}>
          <h2 id="games-title" className="h2">
            Shop by game
          </h2>
        </div>
        {summary.isError ? (
          <ErrorState error={summary.error} onRetry={() => void summary.refetch()} compact />
        ) : s ? (
          <Games summary={s} />
        ) : (
          <ul role="list" className={styles.tiles}>
            {Array.from({ length: TILES }, (_, i) => (
              <li key={i}>
                <Skeleton className={styles.tileSkeleton} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {s && (
        <>
          <Shelf id="singles-title" title="Singles" href={searchHref({ category: "SINGLE" })} items={s.shop?.singles ?? []} />
          <Shelf id="widely-title" title="Widely stocked" href={searchHref({ minStores: 2 })} items={s.compare?.length ? [] : widelyStocked(s)} />
          <Shelf id="sealed-title" tone="tint" title="Sealed products" href={searchHref({ category: "SEALED" })} items={s.shop?.sealed ?? []} />
          <Shelf id="premium-title" tone="ink" title="Premium collectibles" href={searchHref({ sort: "price_desc" })} items={premium} />
          <Shelf id="budget-title" title="$5 and under" href={searchHref({ category: "SINGLE", maxPriceCents: 500 })} items={s.shop?.budget ?? []} />
          {!s.shop && <Shelf id="stock-title" title="In stock today" href={searchHref({ inStock: true })} items={s.inStock.filter(i => !leading.has(i.id))} />}
        </>
      )}
    </div>
  );
}
