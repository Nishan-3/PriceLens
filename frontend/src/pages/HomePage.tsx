import { useEffect } from "react";
import { Link } from "react-router-dom";
import { isBeta } from "../api/client";
import { useSearch, useStats } from "../api/queries";
import { CardImage } from "../components/CardImage";
import { ProductCard } from "../components/ProductCard";
import { SearchBox } from "../components/SearchBox";
import { ErrorState, Skeleton } from "../components/States";
import type { CardSummary } from "../api/types";
import { gameLabel, plural } from "../lib/format";
import { searchHref, type SearchState } from "../lib/searchState";
import styles from "./HomePage.module.css";

/** Games with an image tile. Each tile is its own query, so one slow game never blocks the others. */
const FEATURED = ["POKEMON", "MTG", "YUGIOH", "ONE_PIECE", "LORCANA"] as const;
/** Shown as links when catalog stats are unavailable. */
const FALLBACK_MORE = ["FLESH_AND_BLOOD", "STAR_WARS_UNLIMITED", "DRAGON_BALL_SUPER", "WEISS_SCHWARZ", "DIGIMON"];
const TRY = ["Charizard", "Lapras", "Luffy"];

// All discovery queries use the search default: in stock, checked in the last 24 hours.
const tileState = (game: string): SearchState => ({ domain: "TCG", game, category: "SINGLE", sort: "offers_desc" });
/** The beta catalog is small and curated: no category filter, and only games it really has. */
const PREMIUM: SearchState = { sort: "price_desc" };
const MOST_OFFERS: SearchState = { sort: "offers_desc" };
const BETA_TRY = ["Booster Box", "Elite Trainer Box", "Union Arena"];
const UNDER_MAX_CENTS = 2999;
const UNDER: SearchState = { domain: "TCG", game: "POKEMON", category: "SINGLE", maxPriceCents: UNDER_MAX_CENTS, sort: "offers_desc" };

function GameTile({ game }: { game: string }) {
  const shelf = useSearch(tileState(game), { limit: 6, keepPrevious: false });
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

function Shelf({ id, title, state, cards }: { id: string; title: string; state: SearchState; cards: CardSummary[] | undefined }) {
  return (
    <section aria-labelledby={id} className={styles.section}>
      <div className={styles.sectionHead}>
        <h2 id={id} className="h2">
          {title}
        </h2>
        <Link to={searchHref(state)} className="link-more">
          See all
        </Link>
      </div>
      <ul role="list" className={styles.cards}>
        {cards
          ? cards.map(c => (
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
    </section>
  );
}

/** Appears only when two or more stores have the same product in stock. */
function CompareStores() {
  const result = useSearch(MOST_OFFERS, { limit: 12, keepPrevious: false });
  const cards = (result.data?.cards ?? []).filter(c => c.retailerCount > 1).slice(0, 6);
  return cards.length ? <Shelf id="compare-title" title="Compare stores" state={MOST_OFFERS} cards={cards} /> : null;
}

/** The dearest products in stock. The heading makes no rarity claim: that needs catalog metadata. */
function PremiumPicks() {
  const result = useSearch(PREMIUM, { limit: 12, keepPrevious: false });
  if (result.isError) return <ErrorState error={result.error} onRetry={() => void result.refetch()} compact />;
  if (result.data?.cards.length === 0) {
    return (
      <p className={styles.sectionSub}>
        No price has been recorded in the last 24 hours. <Link to={searchHref({ inStockOnly: false })}>Browse the whole catalog</Link>
      </p>
    );
  }
  return <Shelf id="premium-title" title="Premium picks" state={PREMIUM} cards={result.data?.cards} />;
}

function BetaTiles() {
  const stats = useStats();
  if (stats.isError) return <ErrorState error={stats.error} onRetry={() => void stats.refetch()} compact />;
  return (
    <>
      <ul role="list" className={styles.gameList}>
        {(stats.data?.games ?? []).map(g => (
          <li key={`${g.domain}-${g.game}`}>
            <Link to={searchHref({ domain: g.domain as SearchState["domain"], game: g.game })} className={styles.gameLink}>
              <span className={styles.gameName}>{gameLabel(g.game)}</span> <span className={styles.gameCount}>{plural(g.itemCount, "product")}</span>
            </Link>
          </li>
        ))}
      </ul>
      {stats.data && (
        <p className={styles.counts}>
          {[plural(stats.data.totalItems, "product"), plural(stats.data.activeListings, "offer"), plural(stats.data.stockedRetailers, "store")].join(" · ")}
        </p>
      )}
    </>
  );
}

export default function HomePage() {
  useEffect(() => {
    document.title = isBeta()
      ? "PriceLens · Premium trading cards and sealed products"
      : "PriceLens · Compare trading card prices across independent stores";
  }, []);

  return (
    <div className={styles.home}>
      <section className={`page ${styles.hero}`} aria-labelledby="hero-title">
        <h1 id="hero-title" className={styles.title}>
          Find your next card.
        </h1>
        <p className={styles.lead}>
          {isBeta() ? "Premium cards and sealed products from independent US stores." : "Compare prices across independent card stores."}
        </p>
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
        {isBeta() ? (
          <>
            <CompareStores />
            <PremiumPicks />
          </>
        ) : (
          <UnderThirty />
        )}
      </div>
    </div>
  );
}
