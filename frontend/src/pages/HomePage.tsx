import { Link } from "react-router-dom";
import { useSearch } from "../api/queries";
import type { CardSummary } from "../api/types";
import { CardImage } from "../components/CardImage";
import { SearchBox } from "../components/SearchBox";
import { ErrorState, Skeleton } from "../components/States";
import { plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { searchHref } from "../lib/searchState";
import styles from "./HomePage.module.css";

const EXAMPLES = ["Charizard ex", "Sheoldred, the Apocalypse", "LOB-001"];

// Decorative tile colours only; no card artwork is invented.
const GAMES: { code: string | null; label: string; tint: string; card: string }[] = [
  { code: "POKEMON", label: "Pokémon", tint: "#f3e6c8", card: "#e2b33f" },
  { code: "MTG", label: "Magic: The Gathering", tint: "#f0ded4", card: "#b5532a" },
  { code: "YUGIOH", label: "Yu-Gi-Oh!", tint: "#e5def0", card: "#6e4fa3" },
  { code: "ONE_PIECE", label: "One Piece", tint: "#f3dcdb", card: "#c63a33" },
  { code: "LORCANA", label: "Disney Lorcana", tint: "#dce6f1", card: "#2f6fb0" },
  { code: null, label: "More games", tint: "#eae8e3", card: "#9b978d" },
];

const WIDELY_STOCKED = { inStockOnly: true, sort: "offers_desc" } as const;

function CardFan({ color }: { color: string }) {
  return (
    <svg viewBox="0 0 120 80" className={styles.fan} aria-hidden="true">
      <rect x="32" y="12" width="40" height="58" rx="3" fill="#fff" transform="rotate(-9 52 41)" />
      <rect x="48" y="12" width="40" height="58" rx="3" fill="#fff" transform="rotate(9 68 41)" />
      <rect x="40" y="8" width="40" height="60" rx="3" fill="#fff" />
      <rect x="43" y="11" width="34" height="54" rx="2" fill={color} />
    </svg>
  );
}

function CompactCard({ card }: { card: CardSummary }) {
  const price = formatCents(card.lowestInStockPriceCents, card.lowestInStockCurrency);
  return (
    <Link to={`/cards/${encodeURIComponent(card.id)}`} className={styles.compact}>
      <div className={styles.thumb}>
        <CardImage src={card.imageUrl} alt={card.name} size="thumb" />
      </div>
      <div className={styles.compactBody}>
        <p className={styles.compactName}>{card.name}</p>
        <p className={styles.compactMeta}>
          {card.setName ?? card.setCode}
          {card.collectorNumber && (
            <>
              {" · "}
              <span className="num">{card.collectorNumber}</span>
            </>
          )}
        </p>
        {price ? (
          <p className={styles.compactPrice}>
            From <span className="num">{price}</span> · {plural(card.retailerCount, "store")}
          </p>
        ) : (
          <p className={styles.compactMeta}>Not in stock at tracked stores</p>
        )}
        <p className={styles.compactNote}>Item price, any condition</p>
      </div>
    </Link>
  );
}

export default function HomePage() {
  const stocked = useSearch(WIDELY_STOCKED, { limit: 4 });

  return (
    <div className={styles.home}>
      <section className={`page ${styles.hero}`} aria-labelledby="home-title">
        <h1 id="home-title" className={styles.title}>
          Compare trading card prices across independent US stores.
        </h1>
        <p className={styles.lede}>Find the exact printing, see who has it in stock, then buy straight from the retailer.</p>
        <div className={styles.search}>
          <SearchBox variant="hero" />
        </div>
        <p className={styles.examples}>
          Try{" "}
          {EXAMPLES.map((q, i) => (
            <span key={q}>
              {i > 0 && " · "}
              <Link to={searchHref({ q })}>{q}</Link>
            </span>
          ))}
        </p>
      </section>

      <section className="page" aria-labelledby="games-title">
        <h2 id="games-title" className={styles.h2}>
          Shop by game
        </h2>
        <ul role="list" className={styles.games}>
          {GAMES.map(g => (
            <li key={g.label} className={styles.game}>
              <Link
                to={searchHref(g.code ? { domain: "TCG", game: g.code } : { domain: "TCG" })}
                className={styles.gameLink}
              >
                <span className={styles.gameArt} style={{ background: g.tint }}>
                  <CardFan color={g.card} />
                </span>
                <span className={styles.gameName}>{g.label}</span>
              </Link>
              <p className={styles.gameSub}>
                <Link to={searchHref(g.code ? { domain: "TCG", game: g.code, category: "SINGLE" } : { domain: "TCG", category: "SINGLE" })}>
                  Singles
                </Link>
                {" · "}
                <Link to={searchHref(g.code ? { domain: "TCG", game: g.code, category: "SEALED" } : { domain: "TCG", category: "SEALED" })}>
                  Sealed
                </Link>
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section className="page" aria-labelledby="stocked-title">
        <div className={styles.sectionHead}>
          <h2 id="stocked-title" className={styles.h2}>
            Widely stocked right now
          </h2>
          <Link to={searchHref(WIDELY_STOCKED)} className={styles.more}>
            See more
          </Link>
        </div>
        <p className={styles.sectionNote}>Cards with the most in-stock offers checked in the last 24 hours.</p>
        {stocked.isError ? (
          <ErrorState error={stocked.error} onRetry={() => void stocked.refetch()} compact />
        ) : (
          <ul role="list" className={styles.compactGrid}>
            {stocked.data
              ? stocked.data.cards.map(c => (
                  <li key={c.id}>
                    <CompactCard card={c} />
                  </li>
                ))
              : Array.from({ length: 4 }, (_, i) => (
                  <li key={i}>
                    <Skeleton className={styles.compactSkeleton} />
                  </li>
                ))}
          </ul>
        )}
      </section>

      <section className="page" aria-labelledby="how-title">
        <h2 id="how-title" className={styles.h2}>
          How prices work on PriceLens
        </h2>
        <div className={styles.how}>
          <p>
            <strong>We only compare like with like.</strong> A 1st Edition and an Unlimited printing, or a PSA 10 and a
            raw copy, are never ranked against each other.
          </p>
          <p>
            <strong>Every offer shows when we last checked it.</strong> Offers we haven't confirmed in the last 24 hours
            stay visible but aren't called lowest.
          </p>
          <p>
            <strong>We aren't a store.</strong> You buy from the retailer, and their checkout sets the final amount,
            including shipping and tax.
          </p>
        </div>
      </section>
    </div>
  );
}
