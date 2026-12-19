import { Suspense } from "react";
import { Link, Outlet, useLocation, useSearchParams } from "react-router-dom";
import { MOCK_MODE } from "../api/client";
import { useStats } from "../api/queries";
import { activeNav, parseSearchParams, searchHref, type NavKey } from "../lib/searchState";
import { Logo } from "./Logo";
import { SearchBox } from "./SearchBox";
import { PageLoading } from "./States";
import styles from "./Layout.module.css";

export { Logo };

export const NAV_ITEMS: { key: NavKey; label: string; href: string }[] = [
  { key: "TCG", label: "TCG", href: searchHref({ domain: "TCG" }) },
  { key: "SPORTS", label: "Sports", href: searchHref({ domain: "SPORTS" }) },
  { key: "NON_SPORTS", label: "Non-Sports", href: searchHref({ domain: "NON_SPORTS" }) },
  { key: "SEALED", label: "Sealed", href: searchHref({ category: "SEALED" }) },
];

/** Quick links to the largest trading card games. */
export const GAME_LINKS: { game: string; label: string }[] = [
  { game: "POKEMON", label: "Pokémon" },
  { game: "MTG", label: "Magic" },
  { game: "YUGIOH", label: "Yu-Gi-Oh!" },
  { game: "ONE_PIECE", label: "One Piece" },
  { game: "LORCANA", label: "Lorcana" },
  { game: "FLESH_AND_BLOOD", label: "Flesh and Blood" },
  { game: "STAR_WARS_UNLIMITED", label: "Star Wars: Unlimited" },
];

function Footer() {
  // Independent of the page's own queries; the count simply appears when stats arrive.
  const stats = useStats();
  const stores = stats.data?.stockedRetailers;
  return (
    <footer className={styles.footer}>
      <div className={`page ${styles.footerInner}`}>
        <p>
          © {new Date().getFullYear()} PriceLens · Independent US stores
          {stores ? ` · ${stores} stores with stock checked` : ""}
        </p>
        <p>Prices are retailer listings and can change. The retailer's checkout sets the final amount.</p>
      </div>
    </footer>
  );
}

export function Layout() {
  const location = useLocation();
  const [params] = useSearchParams();
  const state = location.pathname === "/search" ? parseSearchParams(params) : {};
  const active = new Set(activeNav(state));

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      {MOCK_MODE && (
        <div className={styles.mockBanner} role="status">
          Mock data mode: prices and offers on this page are sample fixtures, not live retailer data.
        </div>
      )}
      <header className={styles.header}>
        <div className={`page ${styles.bar}`}>
          <Logo />
          <div className={styles.search}>
            <SearchBox key={state.q ?? ""} initialQuery={state.q ?? ""} />
          </div>
          <p className={styles.region}>US stores only</p>
        </div>
        <div className={`page ${styles.navRow}`}>
          <nav aria-label="Browse" className={styles.nav}>
            <ul role="list" className={styles.navList}>
              {NAV_ITEMS.map(item => (
                <li key={item.key}>
                  <Link to={item.href} className={styles.navLink} aria-current={active.has(item.key) ? "page" : undefined}>
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <span className={styles.navDivider} aria-hidden="true" />
          <nav aria-label="Games" className={styles.games}>
            <ul role="list" className={styles.navList}>
              {GAME_LINKS.map(g => (
                <li key={g.game}>
                  <Link
                    to={searchHref({ domain: "TCG", game: g.game })}
                    className={styles.gameLink}
                    aria-current={state.game === g.game ? "page" : undefined}
                  >
                    {g.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </header>
      <main id="main" className={styles.main} tabIndex={-1}>
        <Suspense fallback={<PageLoading />}>
          <Outlet />
        </Suspense>
      </main>
      <Footer />
    </>
  );
}
