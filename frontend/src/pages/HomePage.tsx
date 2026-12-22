import { useEffect } from "react";
import { Link } from "react-router-dom";
import { isBeta } from "../api/client";
import { useSearch, useStats } from "../api/queries";
import { CardImage } from "../components/CardImage";
import { ProductCard } from "../components/ProductCard";
import { SearchBox } from "../components/SearchBox";
import { ErrorState, Skeleton } from "../components/States";
import { gameLabel } from "../lib/format";
import { searchHref, type SearchState } from "../lib/searchState";
import styles from "./HomePage.module.css";

/** Games with an image tile. Each tile is its own query, so one slow game never blocks the others. */
const FEATURED = ["POKEMON", "MTG", "YUGIOH", "ONE_PIECE", "LORCANA"] as const;
/** Shown as links when catalog stats are unavailable. */
const FALLBACK_MORE = ["FLESH_AND_BLOOD", "STAR_WARS_UNLIMITED", "DRAGON_BALL_SUPER", "WEISS_SCHWARZ", "DIGIMON"];
const TRY = ["Charizard", "Lapras", "Luffy"];

// All discovery queries use the search default: in stock, checked in the last 24 hours.
const tileState = (game: string): SearchState => ({ domain: "TCG", game, category: "SINGLE", sort: "offers_desc" });
/** The beta catalog is small and mostly sealed: no category filter, and only games it really has. */
const BETA_SHELF: SearchState = { domain: "TCG", sort: "price_asc" };
const BETA_TRY = ["Booster Box", "Elite Trainer Box", "Union Arena"];
const UNDER_MAX_CENTS = 2999;
const UNDER: SearchState = { domain: "TCG", game: "POKEMON", category: "SINGLE", maxPriceCents: UNDER_MAX_CENTS, sort: "offers_desc" };

function GameTile({ game }: { game: string }) {
  const shelf = useSearch(isBeta() ? { domain: "TCG", game, sort: "offers_desc" } : tileState(game), { limit: 6, keepPrevious: false });
  // Up to three real card images from this game, fanned like a hand of cards.
  const shown = (shelf.data?.cards ?? []).filter(c => c.imageUrl).slice(0, 3);
  const order = shown.length === 3 ? [shown[1]!, shown[0]!, shown[2]!] : shown;
  return (
    <li>
      <Link
        to={searchHref({ domain: "TCG", game })}
        className={styles.tile}
        title={shown.length ? `Shown: ${shown.map(c => c.name).join(", ")}` : undefined}
      >
        <span className={styles.tileArt} data-count={order.length}>
          {order.length ? (
            order.map(c => (
              <span key={c.id} className={styles.fanCard}>
                <CardImage src={c.imageUrl} alt="" size="thumb" />
              </span>
            ))
          ) : shelf.isPending ? (
            <Skeleton className={styles.tileSkeleton} />
          ) : null}
        </span>
        <span className={styles.tileName}>{gameLabel(game)}</span>
      </Link>
    </li>
  );
}

function MoreGames() {
  const stats = useStats();
  const more = stats.data
    ? stats.data.games
        .filter(g => g.domain === "TCG" && g.itemCount > 0 && !(FEATURED as readonly string[]).includes(g.game))
        .sort((a, b) => b.itemCount - a.itemCount)
        .slice(0, 7)
        .map(g => g.game)
    : FALLBACK_MORE;
  return (
    <nav aria-label="More games" className={styles.more}>
      <span className={styles.moreLabel}>More games</span>
      <ul role="list" className={styles.moreList}>
        {more.map(game => (
          <li key={game}>
            <Link to={searchHref({ domain: "TCG", game })} className={styles.moreLink}>
              {gameLabel(game)}
            </Link>
          </li>
        ))}
        <li>
          <Link to={searchHref({ domain: "TCG" })} className={styles.allGames}>
            All games
          </Link>
        </li>
      </ul>
    </nav>
  );
}

function UnderThirty() {
  const result = useSearch(UNDER, { limit: 6, keepPrevious: false });
  // Defensive: list only USD starting prices genuinely under $30.
  const cards = (result.data?.cards ?? []).filter(
    c => c.lowestInStockCurrency === "USD" && c.lowestInStockPriceCents !== null && c.lowestInStockPriceCents <= UNDER_MAX_CENTS,
  );
  return (
    <section aria-labelledby="under-title" className={styles.section}>
      <div className={styles.sectionHead}>
        <h2 id="under-title" className="h2">
          Pokémon singles under $30
        </h2>
        <Link to={searchHref(UNDER)} className="link-more">
          See all
        </Link>
      </div>
      {result.isError ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} compact />
      ) : result.data && cards.length === 0 ? (
        <p className={styles.sectionSub}>No Pokémon singles under $30 are in stock right now.</p>
      ) : (
        <ul role="list" className={styles.cards}>
          {result.data
            ? cards.map(c => (
                <li key={c.id}>
                  <ProductCard card={c} />
                </li>
              ))
            : Array.from({ length: 6 }, (_, i) => (
                <li key={i}>
                  <Skeleton className={styles.cardSkeleton} />
                </li>
              ))}
        </ul>
      )}
    </section>
  );
}

function InStockNow() {
  const result = useSearch(BETA_SHELF, { limit: 12, keepPrevious: false });
  return (
    <section aria-labelledby="stock-title" className={styles.section}>
      <div className={styles.sectionHead}>
        <h2 id="stock-title" className="h2">
          In stock now
        </h2>
        <Link to={searchHref(BETA_SHELF)} className="link-more">
          See all
        </Link>
      </div>
      {result.isError ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} compact />
      ) : result.data?.cards.length === 0 ? (
        <p className={styles.sectionSub}>
          No price has been checked in the last 24 hours.{" "}
          <Link to={searchHref({ domain: "TCG", inStockOnly: false })}>Browse all cards</Link>
        </p>
      ) : (
        <ul role="list" className={styles.cards}>
          {result.data
            ? result.data.cards.map(c => (
                <li key={c.id}>
                  <ProductCard card={c} showGame />
                </li>
              ))
            : Array.from({ length: 6 }, (_, i) => (
                <li key={i}>
                  <Skeleton className={styles.cardSkeleton} />
                </li>
              ))}
        </ul>
      )}
    </section>
  );
}

function BetaTiles() {
  const stats = useStats();
  if (stats.isError) return <ErrorState error={stats.error} onRetry={() => void stats.refetch()} compact />;
  const games = (stats.data?.games ?? []).filter(g => g.domain === "TCG" && g.itemCount > 0).slice(0, 5);
  return (
    <ul role="list" className={styles.previewGames}>
      {games.map(g => (
        <li key={g.game}>
          <Link to={searchHref({domain:"TCG", game:g.game})}>
            <span>{gameLabel(g.game)}</span>
            <span>{g.itemCount} {g.itemCount === 1 ? "product" : "products"} →</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function HomePage() {
  useEffect(() => {
    document.title = "PriceLens · Trading card catalog preview";
  }, []);

  return (
    <div className={styles.home}>
      <section className={`page ${styles.hero}`} aria-labelledby="hero-title">
        <h1 id="hero-title" className={styles.title}>
          Find your next card.
        </h1>
        <p className={styles.lead}>Browse recently checked prices from independent US card stores.</p>
        <div className={styles.search}>
          <SearchBox size="hero" />
        </div>
        <p className={styles.try}>
          <span>Try</span>
          {(isBeta() ? BETA_TRY : TRY).map(t => (
            <Link key={t} to={searchHref({ q: t })} className={styles.tryLink}>
              {t}
            </Link>
          ))}
        </p>
      </section>

      <section aria-labelledby="games-title" className="page">
        <h2 id="games-title" className={`h2 ${styles.gamesTitle}`}>
          Browse by game
        </h2>
        {isBeta() ? (
          <BetaTiles />
        ) : (
          <>
            <ul role="list" className={styles.tiles}>
              {FEATURED.map(g => (
                <GameTile key={g} game={g} />
              ))}
            </ul>
            <MoreGames />
          </>
        )}
      </section>

      <div className="page">
        {isBeta() ? <InStockNow /> : <UnderThirty />}
      </div>
    </div>
  );
}
