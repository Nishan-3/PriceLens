import { Link } from "react-router-dom";
import { useSearch, useStats } from "../api/queries";
import { ProductCard } from "../components/ProductCard";
import { SearchBox } from "../components/SearchBox";
import { ErrorState, Skeleton } from "../components/States";
import { formatCount, gameLabel } from "../lib/format";
import { searchHref } from "../lib/searchState";
import styles from "./HomePage.module.css";

const EXAMPLES: { label: string; q: string }[] = [
  { label: "Charizard", q: "Charizard" },
  { label: "Black Lotus", q: "Black Lotus" },
  { label: "Blue-Eyes White Dragon", q: "Blue-Eyes White Dragon" },
  { label: "Elsa", q: "Elsa" },
];

// Used only if catalog stats fail to load; no counts are shown in that case.
const FALLBACK_GAMES = ["POKEMON", "MTG", "YUGIOH", "LORCANA", "ONE_PIECE", "FLESH_AND_BLOOD", "STAR_WARS_UNLIMITED", "DRAGON_BALL_SUPER"];

const WIDELY_STOCKED = { inStockOnly: true, sort: "offers_desc" } as const;

export default function HomePage() {
  const stats = useStats();
  const stocked = useSearch(WIDELY_STOCKED, { limit: 8 });

  const games = stats.data
    ? stats.data.games
        .filter(g => g.domain === "TCG" && g.itemCount > 0)
        .sort((a, b) => b.itemCount - a.itemCount)
        .slice(0, 8)
    : null;

  return (
    <div className={styles.home}>
      <section className={`page ${styles.hero}`} aria-labelledby="home-title">
        <h1 id="home-title" className={styles.title}>
          Compare trading card prices across independent retailers
        </h1>
        <p className={styles.lede}>
          Find a card, see every matching offer for the same printing and condition, and check when each price was last
          verified.
        </p>
        <div className={styles.search}>
          <SearchBox variant="hero" />
        </div>
        <p className={styles.examples}>
          <span className={styles.examplesLabel}>Try</span>
          {EXAMPLES.map(e => (
            <Link key={e.q} to={searchHref({ q: e.q })} className={styles.example}>
              {e.label}
            </Link>
          ))}
        </p>
      </section>

      <section className="page" aria-labelledby="games-title">
        <div className={styles.sectionHead}>
          <h2 id="games-title" className={styles.h2}>
            Shop by game
          </h2>
          <Link to={searchHref({ domain: "TCG" })} className={styles.more}>
            All TCG cards →
          </Link>
        </div>
        <ul role="list" className={styles.games}>
          {stats.isPending &&
            Array.from({ length: 8 }, (_, i) => (
              <li key={i}>
                <Skeleton className={styles.gameSkeleton} />
              </li>
            ))}
          {games &&
            games.map(g => (
              <li key={g.game}>
                <Link to={searchHref({ domain: "TCG", game: g.game })} className={styles.game}>
                  <span className={styles.gameName}>{gameLabel(g.game)}</span>
                  <span className={styles.gameCount}>
                    <span className="num">{formatCount(g.itemCount)}</span> catalog items
                  </span>
                </Link>
              </li>
            ))}
          {stats.isError &&
            FALLBACK_GAMES.map(code => (
              <li key={code}>
                <Link to={searchHref({ domain: "TCG", game: code })} className={styles.game}>
                  <span className={styles.gameName}>{gameLabel(code)}</span>
                </Link>
              </li>
            ))}
        </ul>
      </section>

      <section className="page" aria-labelledby="stocked-title">
        <div className={styles.sectionHead}>
          <div>
            <h2 id="stocked-title" className={styles.h2}>
              Widely stocked right now
            </h2>
            <p className={styles.sectionNote}>Cards with the most in-stock offers checked in the last 24 hours.</p>
          </div>
          <Link to={searchHref(WIDELY_STOCKED)} className={styles.more}>
            See more →
          </Link>
        </div>
        {stocked.isError ? (
          <ErrorState error={stocked.error} onRetry={() => void stocked.refetch()} compact />
        ) : (
          <ul role="list" className={styles.grid}>
            {stocked.data
              ? stocked.data.cards.map((c, i) => (
                  <li key={c.id}>
                    <ProductCard card={c} eagerImage={i < 4} />
                  </li>
                ))
              : Array.from({ length: 8 }, (_, i) => (
                  <li key={i}>
                    <Skeleton className={styles.cardSkeleton} />
                  </li>
                ))}
          </ul>
        )}
      </section>

      <section className={`page ${styles.how}`} aria-labelledby="how-title">
        <h2 id="how-title" className={styles.h2}>
          How PriceLens compares prices
        </h2>
        <ol role="list" className={styles.steps}>
          <li>
            <h3>Same printing, same condition</h3>
            <p>
              Offers are only compared within one printing, language, finish, condition or grade, and currency. A Near
              Mint card is never ranked against a played copy.
            </p>
          </li>
          <li>
            <h3>Checked in the last 24 hours</h3>
            <p>
              Only offers verified in stock within 24 hours can be shown as the lowest price. Older listings are shown
              separately and never recommended.
            </p>
          </li>
          <li>
            <h3>Shipping stated honestly</h3>
            <p>
              Delivered totals are shown only when the shipping cost is known. Estimates are labelled, and unknown
              shipping is never treated as free.
            </p>
          </li>
        </ol>
      </section>
    </div>
  );
}
