import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { useSearch, useSpotlight, useStats } from "../api/queries";
import type { CardSummary } from "../api/types";
import { CardImage } from "../components/CardImage";
import { ProductCard, StoreCount, cardHref, cleanSetName, exactPrinting } from "../components/ProductCard";
import { ErrorState, Skeleton } from "../components/States";
import { formatCount, gameLabel, plural } from "../lib/format";
import { formatCents } from "../lib/money";
import { searchHref, type SearchState } from "../lib/searchState";
import { shortConditionLabel, type Spotlight } from "../lib/spotlight";
import styles from "./HomePage.module.css";

/** Featured games: tiles, shelf tabs and their shared in-stock queries. */
const FEATURED: { game: string; tab: string }[] = [
  { game: "POKEMON", tab: "Pokémon" },
  { game: "MTG", tab: "Magic" },
  { game: "YUGIOH", tab: "Yu-Gi-Oh!" },
  { game: "ONE_PIECE", tab: "One Piece" },
  { game: "LORCANA", tab: "Lorcana" },
];

// Every section is its own query: a slow or failed section never blocks search or the others.
// All of them are in-stock only (the search default), so prices are fresh (≤ 24 h) offers.
const shelfState = (game: string): SearchState => ({ domain: "TCG", game, category: "SINGLE", sort: "offers_desc" });
const SPOTLIGHT_POOL: SearchState = { category: "SINGLE", minPriceCents: 1000, sort: "offers_desc" };
const SEALED: SearchState = { category: "SEALED", sort: "offers_desc" };
const AFFORDABLE_MAX_CENTS = 999;
const AFFORDABLE: SearchState = { category: "SINGLE", maxPriceCents: AFFORDABLE_MAX_CENTS, sort: "offers_desc" };

function SectionHead({ id, title, sub, more }: { id: string; title: string; sub?: string; more?: { href: string; label: string } }) {
  return (
    <div className={styles.sectionHead}>
      <div>
        <h2 id={id} className="h2">
          {title}
        </h2>
        {sub && <p className={styles.sectionSub}>{sub}</p>}
      </div>
      {more && (
        <Link to={more.href} className="link-more">
          {more.label}
        </Link>
      )}
    </div>
  );
}

function priceOf(card: CardSummary): string | null {
  return formatCents(card.lowestInStockPriceCents, card.lowestInStockCurrency);
}

/* ---------- Shop by game ---------- */

function GameTile({ game, short, count }: { game: string; short: string; count: number | undefined }) {
  const shelf = useSearch(shelfState(game), { limit: 6, keepPrevious: false });
  const img = shelf.data?.cards.find(c => c.imageUrl)?.imageUrl;
  return (
    <li>
      <Link to={searchHref({ domain: "TCG", game })} className={styles.gameTile}>
        {img && <CardImage src={img} alt="" size="thumb" tone="clear" className={styles.gameArt} />}
        <span className={styles.gameText}>
          <span className={styles.gameName}>
            <span className={styles.gameFull}>{gameLabel(game)}</span>
            <span className={styles.gameShort} aria-hidden="true">
              {short}
            </span>
          </span>
          {count !== undefined && <span className={styles.gameCount}>{plural(count, "item")}</span>}
        </span>
      </Link>
    </li>
  );
}

function ShopByGame() {
  const stats = useStats();
  const counts = new Map((stats.data?.games ?? []).map(g => [g.game, g.itemCount]));
  const tcgGames = (stats.data?.games ?? []).filter(g => g.domain === "TCG" && g.itemCount > 0);
  const others = tcgGames
    .filter(g => !FEATURED.some(f => f.game === g.game))
    .sort((a, b) => b.itemCount - a.itemCount)
    .slice(0, 2);
  return (
    <section aria-labelledby="games-title" className={styles.section}>
      <SectionHead
        id="games-title"
        title="Shop by game"
        more={{ href: searchHref({ domain: "TCG" }), label: tcgGames.length ? `All ${tcgGames.length} trading card games` : "All trading card games" }}
      />
      <ul role="list" className={styles.games}>
        {FEATURED.map(f => (
          <GameTile key={f.game} game={f.game} short={f.tab} count={counts.get(f.game)} />
        ))}
        <li>
          <Link to={searchHref({ domain: "TCG" })} className={styles.moreGames}>
            {others.length > 0 && (
              <span className={styles.moreChips}>
                {others.map(g => (
                  <span key={g.game}>{gameLabel(g.game)}</span>
                ))}
              </span>
            )}
            <span className={styles.moreLabel}>
              More games <span aria-hidden="true">→</span>
            </span>
          </Link>
        </li>
      </ul>
    </section>
  );
}

/* ---------- Spotlight ---------- */

function SpotlightCard({ s }: { s: Spotlight }) {
  const { card, group, rec } = s;
  const href = `${cardHref(card)}?group=${encodeURIComponent(group.groupKey)}`;
  const condition = s.ladder.find(l => l.groupKey === group.groupKey)?.label ?? "";
  const meta = exactPrinting(card);
  return (
    <article className={styles.spotlight} aria-labelledby="spotlight-title">
      <Link to={href} className={styles.spotImage} tabIndex={-1} aria-hidden="true">
        <CardImage src={card.imageUrl} alt="" size="detail" tone="clear" eager />
      </Link>
      <div className={styles.spotBody}>
        <p className={styles.spotEyebrow}>Widely stocked right now</p>
        <h2 id="spotlight-title" className={styles.spotName}>
          {card.name}
        </h2>
        <p className={styles.spotMeta}>
          {meta}
          {card.collectorNumber && (
            <>
              {meta && " · "}
              <span className="num">{card.collectorNumber}</span>
            </>
          )}
        </p>
        <p className={styles.spotLadderTitle} id="ladder-title">
          {s.ladder.some(l => l.basis === "DELIVERED") ? "Lowest current price by condition" : "Lowest in-stock item price by condition"}
        </p>
        <ul role="list" className={styles.ladder} aria-labelledby="ladder-title">
          {s.ladder.map(l => {
            const g = s.offers.groups.find(x => x.groupKey === l.groupKey)!;
            const price = formatCents(l.priceCents, l.currency);
            const delivered = l.basis === "DELIVERED";
            return (
              <li key={l.groupKey}>
                <Link
                  to={`${cardHref(card)}?group=${encodeURIComponent(l.groupKey)}`}
                  className={styles.rung}
                  aria-current={l.groupKey === group.groupKey ? "true" : undefined}
                >
                  <span className={styles.rungLabel}>
                    <span aria-hidden="true">{shortConditionLabel(g.compatibility)}</span>
                    <span className="visually-hidden">{l.label}</span>
                    {delivered && <span aria-hidden="true"> · delivered</span>}
                  </span>
                  <span className={`num ${styles.rungPrice}`}>{price}</span>
                  <span className="visually-hidden">
                    {delivered ? " delivered" : " item price"}, {plural(l.retailerCount, "store")}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        <p className={styles.spotStock}>
          <span className={styles.spotDot} aria-hidden="true" />
          {condition}: in stock at {plural(rec.retailerCount, "store")} · checked in the last 24 h
        </p>
        <Link to={href} className={styles.spotCta}>
          Compare {rec.retailerCount} stores <span aria-hidden="true">→</span>
          <span className="visually-hidden">
            {" "}
            for {card.name}, {condition}
          </span>
        </Link>
      </div>
    </article>
  );
}

function CompactCard({ card }: { card: CardSummary }) {
  const price = priceOf(card);
  return (
    <Link to={cardHref(card)} className={styles.compact}>
      <CardImage src={card.imageUrl} alt="" size="thumb" className={styles.compactImg} />
      <span className={styles.compactBody}>
        <span className={styles.compactName}>{card.name}</span>
        <span className={styles.compactMeta}>
          {[cleanSetName(card), card.collectorNumber].filter(Boolean).join(" · ")}
        </span>
        {price ? (
          <>
            <span className={`num ${styles.compactPrice}`}>{price}</span>
            <StoreCount count={card.retailerCount} />
          </>
        ) : (
          <span className={styles.compactMeta}>Not in stock</span>
        )}
      </span>
    </Link>
  );
}

function SpotlightRow() {
  const pool = useSearch(SPOTLIGHT_POOL, { limit: 7, keepPrevious: false });
  const spotlight = useSpotlight(pool.data?.cards);
  const featuredId = spotlight.data?.card.id;
  const rest = (pool.data?.cards ?? []).filter(c => c.id !== featuredId).slice(0, 6);

  return (
    <div className={styles.spotRow}>
      <section aria-label="Spotlight" className={styles.spotCol}>
        {pool.isError ? (
          <ErrorState error={pool.error} onRetry={() => void pool.refetch()} compact />
        ) : spotlight.isError ? (
          <ErrorState error={spotlight.error} onRetry={() => void spotlight.refetch()} compact />
        ) : spotlight.data ? (
          <SpotlightCard s={spotlight.data} />
        ) : spotlight.isSuccess ? (
          <div className={styles.spotEmpty}>
            <p className="h2">No multi-store comparison right now</p>
            <p>None of the most widely stocked cards has two or more stores with a current offer for the same printing and condition.</p>
          </div>
        ) : (
          <Skeleton className={styles.spotSkeleton} />
        )}
      </section>
      <section aria-labelledby="also-title" className={styles.section}>
        <SectionHead
          id="also-title"
          title="More widely stocked singles"
          more={{ href: searchHref({ category: "SINGLE", sort: "offers_desc" }), label: "See all" }}
        />
        {pool.isError ? null : (
          <ul role="list" className={styles.compactGrid}>
            {pool.data
              ? rest.map(c => (
                  <li key={c.id}>
                    <CompactCard card={c} />
                  </li>
                ))
              : Array.from({ length: 6 }, (_, i) => (
                  <li key={i}>
                    <Skeleton className={styles.compactSkeleton} />
                  </li>
                ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ---------- Shelf with game tabs ---------- */

function Shelf() {
  const [tab, setTab] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const focusNext = useRef(false);
  const game = FEATURED[tab]!.game;
  const shelf = useSearch(shelfState(game), { limit: 6, keepPrevious: false });

  useEffect(() => {
    if (focusNext.current) tabRefs.current[tab]?.focus();
    focusNext.current = false;
  }, [tab]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const last = FEATURED.length - 1;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = tab === last ? 0 : tab + 1;
    else if (e.key === "ArrowLeft") next = tab === 0 ? last : tab - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    if (next !== null) {
      e.preventDefault();
      focusNext.current = true;
      setTab(next);
    }
  }

  return (
    <section aria-labelledby="shelf-title" className={styles.section}>
      <div className={styles.shelfHead}>
        <div>
          <h2 id="shelf-title" className="h2">
            In stock now, most stores first
          </h2>
          <p className={styles.sectionSub}>Lowest in-stock item price in any condition, checked in the last 24 hours.</p>
        </div>
        <div role="tablist" aria-label="Game" className={styles.tabs} onKeyDown={onKeyDown}>
          {FEATURED.map((f, i) => (
            <button
              key={f.game}
              ref={el => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`shelf-tab-${f.game}`}
              aria-selected={i === tab}
              aria-controls="shelf-panel"
              tabIndex={i === tab ? 0 : -1}
              className={styles.tab}
              onClick={() => setTab(i)}
            >
              {f.tab}
            </button>
          ))}
        </div>
      </div>
      <div id="shelf-panel" role="tabpanel" aria-labelledby={`shelf-tab-${game}`}>
        {shelf.isError ? (
          <ErrorState error={shelf.error} onRetry={() => void shelf.refetch()} compact />
        ) : shelf.data && shelf.data.cards.length === 0 ? (
          <p className={styles.sectionSub}>No {gameLabel(game)} singles are in stock right now.</p>
        ) : (
          <ul role="list" className={styles.shelfGrid}>
            {shelf.data
              ? shelf.data.cards.map(c => (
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
        <p className={styles.shelfMore}>
          <Link to={searchHref(shelfState(game))} className="link-more">
            See all {gameLabel(game)} singles in stock
          </Link>
        </p>
      </div>
    </section>
  );
}

/* ---------- Sealed ---------- */

function SealedBand() {
  const sealed = useSearch(SEALED, { limit: 6, keepPrevious: false });
  return (
    <section aria-labelledby="sealed-title" className={styles.sealed}>
      <SectionHead id="sealed-title" title="Sealed product in stock" more={{ href: searchHref({ category: "SEALED" }), label: "Browse sealed" }} />
      {sealed.isError ? (
        <ErrorState error={sealed.error} onRetry={() => void sealed.refetch()} compact />
      ) : sealed.data && sealed.data.cards.length === 0 ? (
        <p className={styles.sectionSub}>No sealed products are in stock right now.</p>
      ) : (
        <ul role="list" className={styles.sealedGrid}>
          {sealed.data
            ? sealed.data.cards.map(c => {
                const price = priceOf(c);
                return (
                  <li key={c.id}>
                    <Link to={cardHref(c)} className={styles.sealedCard}>
                      <span className={styles.sealedImg}>
                        <CardImage src={c.imageUrl} alt="" size="thumb" tone="clear" />
                      </span>
                      <span className={styles.sealedBody}>
                        <span className="eyebrow">{gameLabel(c.game)} · Sealed</span>
                        <span className={styles.sealedName}>{c.name}</span>
                        {price && (
                          <span className={styles.sealedPrice}>
                            <span className={`num ${styles.sealedAmount}`}>{price}</span>
                            <StoreCount count={c.retailerCount} />
                          </span>
                        )}
                      </span>
                    </Link>
                  </li>
                );
              })
            : Array.from({ length: 6 }, (_, i) => (
                <li key={i}>
                  <Skeleton className={styles.sealedSkeleton} />
                </li>
              ))}
        </ul>
      )}
    </section>
  );
}

/* ---------- Affordable ---------- */

function Affordable() {
  const affordable = useSearch(AFFORDABLE, { limit: 6, keepPrevious: false });
  // Defensive: only USD prices genuinely under $10 are listed.
  const cards = (affordable.data?.cards ?? [])
    .filter(c => c.lowestInStockCurrency === "USD" && c.lowestInStockPriceCents !== null && c.lowestInStockPriceCents <= AFFORDABLE_MAX_CENTS)
    .slice(0, 5);
  return (
    <section aria-labelledby="affordable-title" className={styles.listPanel}>
      <div className={styles.listHead}>
        <SectionHead
          id="affordable-title"
          title="Affordable singles under $10"
          sub="In stock at the most stores first, lowest item price in any condition."
          more={{ href: searchHref(AFFORDABLE), label: "See all under $10" }}
        />
      </div>
      {affordable.isError ? (
        <div className={styles.listBody}>
          <ErrorState error={affordable.error} onRetry={() => void affordable.refetch()} compact />
        </div>
      ) : affordable.data && cards.length === 0 ? (
        <p className={`${styles.listBody} ${styles.sectionSub}`}>No singles under $10 are in stock right now.</p>
      ) : (
        <ol role="list" className={styles.list}>
          {affordable.data
            ? cards.map(c => (
                <li key={c.id}>
                  <Link to={cardHref(c)} className={styles.listRow}>
                    <CardImage src={c.imageUrl} alt="" size="thumb" className={styles.listImg} />
                    <span className={styles.listText}>
                      <span className={styles.listName}>{c.name}</span>
                      <span className={styles.listMeta}>{exactPrinting(c, true)}</span>
                    </span>
                    <StoreCount count={c.retailerCount} className={styles.listStores} />
                    <span className={`num ${styles.listPrice}`}>{priceOf(c)}</span>
                  </Link>
                </li>
              ))
            : Array.from({ length: 5 }, (_, i) => (
                <li key={i} className={styles.listBody}>
                  <Skeleton className={styles.rowSkeleton} />
                </li>
              ))}
        </ol>
      )}
    </section>
  );
}

function SideLinks() {
  const stats = useStats();
  const count = (domain: string) => stats.data?.domains.find(d => d.domain === domain)?.itemCount;
  const links = [
    { domain: "SPORTS" as const, title: "Sports cards", sub: "Basketball, football and soccer" },
    { domain: "NON_SPORTS" as const, title: "Non-Sports", sub: "Entertainment and art cards" },
  ];
  return (
    <div className={styles.side}>
      {links.map(l => {
        const n = count(l.domain);
        return (
          <Link key={l.domain} to={searchHref({ domain: l.domain })} className={styles.sideLink}>
            <span>
              <span className={styles.sideTitle}>{l.title}</span>
              <span className={styles.sideSub}>
                {l.sub}
                {n ? ` · ${formatCount(n)} ${n === 1 ? "item" : "items"}` : ""}
              </span>
            </span>
            <span aria-hidden="true" className={styles.sideArrow}>
              →
            </span>
          </Link>
        );
      })}
      <div className={styles.promise}>
        <p className={styles.promiseTitle}>Like-for-like comparisons</p>
        <p>
          Printings, conditions and grades are never ranked against each other. Offers not checked in the last 24 hours are
          never called lowest, and unknown shipping is never shown as free.
        </p>
      </div>
    </div>
  );
}

export default function HomePage() {
  useEffect(() => {
    document.title = "PriceLens · Compare trading card prices across US stores";
  }, []);

  return (
    <div className={`page ${styles.home}`}>
      <h1 className="visually-hidden">Compare trading card prices across independent US stores</h1>
      <ShopByGame />
      <SpotlightRow />
      <Shelf />
      <SealedBand />
      <div className={styles.bottom}>
        <Affordable />
        <SideLinks />
      </div>
    </div>
  );
}
