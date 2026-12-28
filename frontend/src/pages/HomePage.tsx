import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useSummary } from "../api/queries";
import type { CatalogItem, CatalogSummary } from "../api/types";
import { CardImage } from "../components/CardImage";
import { ProductCard } from "../components/ProductCard";
import { SearchBox } from "../components/SearchBox";
import { ErrorState, Skeleton } from "../components/States";
import { formatCount, gameLabel } from "../lib/format";
import { searchHref } from "../lib/searchState";
import styles from "./HomePage.module.css";

const TILE_CARDS = 3;
const SHELF_SIZE = 6;
/** A small catalog lists every game; a large one leaves the tiny ones to the search filters. */
const SMALL_CATALOG = 10_000;

function Tile({ href, label, count, art }: { href: string; label: string; count: number; art: CatalogItem[] }) {
  return (
    <li>
      <Link to={href} className={styles.tile}>
        {art.length > 0 && (
          <span className={styles.tileArt} data-count={art.length}>
            {art.map(c => (
              <span key={c.id} className={styles.fanCard}>
                <CardImage src={c.imageUrl} alt="" size="thumb" />
              </span>
            ))}
          </span>
        )}
        <span className={styles.tileName}>{label}</span>
        <span className={`num ${styles.tileCount}`}>{formatCount(count)}</span>
      </Link>
    </li>
  );
}

function Games({ summary }: { summary: CatalogSummary }) {
  const count = (game: string) => summary.games.filter(g => g.game === game).reduce((n, g) => n + g.products, 0);
  const pictured = summary.shelves.filter(s => s.items.length > 0);
  // A catalog without photos still gets tiles for its largest games.
  const featured = pictured.length
    ? pictured
    : [...new Set(summary.games.map(g => g.game))].filter(g => g !== "UNKNOWN").sort((a, b) => count(b) - count(a)).slice(0, 6).map(game => ({ game, items: [] }));
  const shown = new Set(featured.map(s => s.game));
  // Cards without a price say nothing about how many games the stores really cover.
  const small = (summary.priced ?? summary.products) < SMALL_CATALOG;
  const more = summary.games.filter(g => !shown.has(g.game) && (small || (g.game !== "UNKNOWN" && g.products >= 100)));
  return (
    <>
      <ul role="list" className={styles.tiles}>
        {featured.map(s => (
          <Tile key={s.game} href={searchHref({ game: s.game })} label={gameLabel(s.game)} count={count(s.game)} art={s.items.slice(0, TILE_CARDS)} />
        ))}
      </ul>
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
    </>
  );
}

function Shelf({ id, title, href, items }: { id: string; title: string; href: string; items: CatalogItem[] }) {
  if (!items.length) return null;
  return (
    <section aria-labelledby={id} className={`page ${styles.section}`}>
      <div className={styles.sectionHead}>
        <h2 id={id} className="h2">
          {title}
        </h2>
        <Link to={href} className="link-more">
          See all<span className="visually-hidden"> {title.toLowerCase()}</span>
        </Link>
      </div>
      <ul role="list" className={styles.cards}>
        {items.map(c => (
          <li key={c.id}>
            <ProductCard item={c} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One card from each game in turn, skipping the ones already shown in the game tiles. */
export function widelyStocked(summary: CatalogSummary, size = 6): CatalogItem[] {
  const rows = summary.shelves.map(s => s.items.slice(TILE_CARDS));
  const out: CatalogItem[] = [];
  for (let i = 0; i < 6 && out.length < size; i++) for (const r of rows) if (r[i] && out.length < size) out.push(r[i]!);
  return out;
}

export default function HomePage() {
  const summary = useSummary();
  const s = summary.data;
  const compares = Boolean(s?.comparableCards);
  useEffect(() => {
    document.title = compares ? "PriceLens · Compare trading card prices across stores" : "PriceLens · Trading card prices";
  }, [compares]);
  const valuable = s?.valuable.slice(0, SHELF_SIZE) ?? [];
  const leading = new Set(valuable.map(i => i.id));

  return (
    <div className={styles.home}>
      <section className={`page ${styles.hero}`} aria-labelledby="hero-title">
        <h1 id="hero-title" className={styles.title}>
          Find your next card.
        </h1>
        <div className={styles.search}>
          <SearchBox size="hero" />
        </div>
        <p className={`num ${styles.counts}`} aria-live="polite">
          {s && s.priced !== undefined && s.priced < s.products ? (
            <>
              Look up <strong>{formatCount(s.products)}</strong> cards and sealed products. <strong>{formatCount(s.priced)}</strong> have prices, from{" "}
              <strong>{formatCount(s.stores)}</strong> stores.
            </>
          ) : s ? (
            <>
              <strong>{formatCount(s.products)}</strong> cards and sealed products from <strong>{formatCount(s.stores)}</strong> stores
            </>
          ) : (
            "\u00a0"
          )}
        </p>
      </section>

      <section aria-labelledby="games-title" className="page">
        <h2 id="games-title" className={`h2 ${styles.gamesTitle}`}>
          Browse by game
        </h2>
        {summary.isError ? (
          <ErrorState error={summary.error} onRetry={() => void summary.refetch()} compact />
        ) : s ? (
          <Games summary={s} />
        ) : (
          <ul role="list" className={styles.tiles}>
            {Array.from({ length: 6 }, (_, i) => (
              <li key={i}>
                <Skeleton className={styles.tileSkeleton} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {s && (
        <>
          <Shelf id="valuable-title" title="High-value picks" href={searchHref({ sort: "price_desc" })} items={valuable} />
          <Shelf id="widely-title" title="Widely stocked" href={searchHref({ minStores: 2 })} items={widelyStocked(s)} />
          <Shelf id="stock-title" title="In stock today" href={searchHref({ inStock: true })} items={s.inStock.filter(i => !leading.has(i.id)).slice(0, SHELF_SIZE)} />
        </>
      )}
    </div>
  );
}
