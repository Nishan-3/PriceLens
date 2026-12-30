import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useSummary } from "../api/queries";
import type { CatalogItem, CatalogSummary } from "../api/types";
import { CardImage } from "../components/CardImage";
import { ProductArt } from "../components/ProductArt";
import { ProductCard } from "../components/ProductCard";
import { SearchBox } from "../components/SearchBox";
import { ErrorState, Skeleton } from "../components/States";
import { formatCount, gameLabel, plural } from "../lib/format";
import { searchHref } from "../lib/searchState";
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

/** A product to picture each game with: a real one from the rows, so the tile shows what is inside. */
function pictureFor(s: CatalogSummary, game: string): CatalogItem | undefined {
  const rows = [...s.shelves.flatMap(x => x.items), ...(s.shop ? [...s.shop.singles, ...s.shop.budget, ...s.shop.sealed] : []), ...s.valuable, ...s.inStock];
  return rows.find(i => i.game === game && i.category === "SINGLE") ?? rows.find(i => i.game === game);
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
          const item = pictureFor(summary, g.game);
          return (
            <li key={`${g.domain}-${g.game}`}>
              <Link to={searchHref({ game: g.game })} className={styles.tile}>
                <span className={styles.tileText}>
                  <span className={styles.tileName}>{gameLabel(g.game)}</span>{" "}
                  <span className={`num ${styles.tileCount}`}>{formatCount(g.count)}{summary.shop && " with prices"}</span>
                </span>
                {item && (
                  <span className={styles.tileArt} data-sealed={item.category === "SEALED" || undefined}>
                    {item.imageUrl ? <CardImage item={item} size="thumb" /> : <ProductArt item={item} />}
                  </span>
                )}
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

export function Shelf({ id, title, href, items, children }: { id: string; title: string; href?: string; items: CatalogItem[]; children?: ReactNode }) {
  if (!items.length) return null;
  return (
    <section aria-labelledby={id} className={`page ${styles.section}`}>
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

/** Three real products from different games beside the search. */
function heroItems(s: CatalogSummary): CatalogItem[] {
  const pool = [...(s.shop?.singles ?? []), ...s.shelves.map(x => x.items[0]), ...s.valuable].filter((i): i is CatalogItem => i?.category === "SINGLE");
  return pool.filter((i, at) => pool.findIndex(x => x.game === i.game) === at).slice(0, 3);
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
              {s ? `${formatCount(s.priced ?? s.products)} products with prices from ${plural(s.stores, "store")}` : "\u00a0"}
            </p>
          </div>
          <div className={styles.heroArt} aria-hidden="true">
            {s && heroItems(s).map(i => <span key={i.id}>{i.imageUrl ? <CardImage item={i} size="thumb" /> : <ProductArt item={i} />}</span>)}
          </div>
        </div>
      </section>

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
          <Shelf id="widely-title" title="Widely stocked" href={searchHref({ minStores: 2 })} items={widelyStocked(s)} />
          <Shelf id="sealed-title" title="Sealed products" href={searchHref({ category: "SEALED" })} items={s.shop?.sealed ?? []} />
          <Shelf id="premium-title" title="Premium collectibles" href={searchHref({ sort: "price_desc" })} items={premium} />
          <Shelf id="budget-title" title="$5 and under" href={searchHref({ category: "SINGLE", maxPriceCents: 500 })} items={s.shop?.budget ?? []} />
          {!s.shop && <Shelf id="stock-title" title="In stock today" href={searchHref({ inStock: true })} items={s.inStock.filter(i => !leading.has(i.id))} />}
        </>
      )}
    </div>
  );
}
