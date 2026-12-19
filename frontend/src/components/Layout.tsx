import { Suspense } from "react";
import { Link, Outlet, useLocation, useSearchParams } from "react-router-dom";
import { MOCK_MODE } from "../api/client";
import { activeNav, parseSearchParams, searchHref, type NavKey } from "../lib/searchState";
import { SearchBox } from "./SearchBox";
import { PageLoading } from "./States";
import styles from "./Layout.module.css";

export const NAV_ITEMS: { key: NavKey; label: string; href: string }[] = [
  { key: "TCG", label: "TCG", href: searchHref({ domain: "TCG" }) },
  { key: "SPORTS", label: "Sports", href: searchHref({ domain: "SPORTS" }) },
  { key: "NON_SPORTS", label: "Non-Sports", href: searchHref({ domain: "NON_SPORTS" }) },
  { key: "SEALED", label: "Sealed", href: searchHref({ category: "SEALED" }) },
];

export function Logo() {
  return (
    <Link to="/" className={styles.logo}>
      <span className={styles.mark} aria-hidden="true">
        PL
      </span>
      <span className={styles.wordmark}>PriceLens</span>
      <span className="visually-hidden"> home</span>
    </Link>
  );
}

export function Layout() {
  const location = useLocation();
  const [params] = useSearchParams();
  const isHome = location.pathname === "/";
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
          <nav aria-label="Browse" className={styles.nav}>
            <ul role="list" className={styles.navList}>
              {NAV_ITEMS.map(item => (
                <li key={item.key}>
                  <Link
                    to={item.href}
                    className={styles.navLink}
                    aria-current={active.has(item.key) ? "page" : undefined}
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {!isHome && (
            <div className={styles.search}>
              <SearchBox key={state.q ?? ""} variant="compact" initialQuery={state.q ?? ""} />
            </div>
          )}
        </div>
      </header>
      <main id="main" className={styles.main} tabIndex={-1}>
        <Suspense fallback={<PageLoading />}>
          <Outlet />
        </Suspense>
      </main>
      <footer className={styles.footer}>
        <div className={`page ${styles.footerInner}`}>
          <Logo />
          <p className={styles.footnote}>
            PriceLens compares listed prices from independent retailers. Prices and availability change; the retailer's
            checkout determines the final amount. PriceLens does not sell cards.
          </p>
        </div>
      </footer>
    </>
  );
}
