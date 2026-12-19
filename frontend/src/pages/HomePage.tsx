import { useEffect } from "react";
import { Link } from "react-router-dom";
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
const UNDER_MAX_CENTS = 2999;
const UNDER: SearchState = { domain: "TCG", game: "POKEMON", category: "SINGLE", maxPriceCents: UNDER_MAX_CENTS, sort: "offers_desc" };

function GameTile({ game }: { game: string }) {
  const shelf = useSearch(tileState(game), { limit: 4, keepPrevious: false });
  const shown = shelf.data?.cards.find(c => c.imageUrl);
  return (
    <li>
      <Link to={searchHref({ domain: "TCG", game })} className={styles.tile}>
        <span className={styles.tileArt}>
          {shown ? (
            <CardImage src={shown.imageUrl} alt="" size="thumb" tone="clear" className={styles.tileImg} />
          ) : shelf.isPending ? (
            <Skeleton className={styles.tileSkeleton} />
          ) : null}
        </span>
        <span className={styles.tileText}>
          <span className={styles.tileName}>{gameLabel(game)}</span>
          {shown && (
            <span className={styles.tileShown}>
              Shown: {shown.name}
              {shown.setName ? ` · ${shown.setName}` : ""}
            </span>
          )}
        </span>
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
        <div>
          <h2 id="under-title" className="h2">
            Pokémon singles under $30
          </h2>
          <p className={styles.sectionSub}>Stocked at the most stores first. Starting prices; condition varies by store.</p>
        </div>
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

export default function HomePage() {
  useEffect(() => {
    document.title = "PriceLens · Compare trading card prices across independent stores";
  }, []);

  return (
    <div className={styles.home}>
      <section className={`page ${styles.hero}`} aria-labelledby="hero-title">
        <h1 id="hero-title" className={styles.title}>
          Find your next card.
        </h1>
        <p className={styles.lead}>Compare prices across independent card stores.</p>
        <div className={styles.search}>
          <SearchBox size="hero" />
        </div>
        <p className={styles.try}>
          <span>Try</span>
          {TRY.map(t => (
            <Link key={t} to={searchHref({ q: t })} className={styles.tryLink}>
              {t}
            </Link>
          ))}
        </p>
      </section>

      <section aria-labelledby="games-title" className="page">
        <div className={styles.sectionHead}>
          <h2 id="games-title" className="h2">
            Browse by game
          </h2>
          <Link to={searchHref({ domain: "TCG" })} className="link-more">
            All TCG cards
          </Link>
        </div>
        <ul role="list" className={styles.tiles}>
          {FEATURED.map(g => (
            <GameTile key={g} game={g} />
          ))}
        </ul>
        <MoreGames />
      </section>

      <div className="page">
        <UnderThirty />
      </div>
    </div>
  );
}
