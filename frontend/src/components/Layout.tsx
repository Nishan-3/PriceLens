import { Suspense } from "react";
import { Link, Outlet, useLocation, useSearchParams } from "react-router-dom";
import { MOCK_MODE, isBeta } from "../api/client";
import { useSavedCopy } from "../api/saved";
import { formatRecorded } from "../lib/format";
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

function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={`page-wide ${styles.footerInner}`}>
        <p>
          Prices are recorded from independent card stores and can change. The store's checkout has the final price, shipping
          and stock.
        </p>
        {isBeta() && (
          <p>
            Magic card list from MTGJSON and Pokémon card list from TCGdex, both under the MIT License (<a href="/licenses.txt">licenses</a>). PriceLens is an
            independent project, not affiliated with or endorsed by any store, game publisher or card manufacturer.
          </p>
        )}
        <p className={styles.copy}>© {new Date().getFullYear()} PriceLens</p>
      </div>
    </footer>
  );
}

export function Layout() {
  const location = useLocation();
  const [params] = useSearchParams();
  const onHome = location.pathname === "/";
  const savedAt = useSavedCopy();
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
      {isBeta() && (
        <aside className={styles.mockBanner} aria-label="Beta notice">
          Beta: prices come from a few US stores, so most cards have no price yet and this is not a full price comparison. Prices
          are recorded about once a day.
          <span role="status">{savedAt && ` The live server is starting, so this page shows a copy saved ${formatRecorded(savedAt)}.`}</span>
        </aside>
      )}
      <header className={styles.header}>
        <div className={`page-wide ${styles.bar}`} data-home={onHome || undefined}>
          <Logo />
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
          {/* The homepage has its own large search; every other page searches from the header. */}
          {!onHome && (
            <div className={styles.search}>
              <SearchBox key={state.q ?? ""} initialQuery={state.q ?? ""} />
            </div>
          )}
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
