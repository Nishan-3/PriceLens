import { Suspense } from "react";
import { Link, Outlet, useLocation, useSearchParams } from "react-router-dom";
import { MOCK_MODE, isBeta } from "../api/client";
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

function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={`page-wide ${styles.footerInner}`}>
        <p>
          PriceLens {isBeta() ? "shows" : "compares"} item prices listed by independent US card stores. You buy from the store, not from
          PriceLens. The retailer's checkout sets the final
          amount, including shipping and tax.
        </p>
        <p className={styles.copy}>© {new Date().getFullYear()} PriceLens</p>
      </div>
    </footer>
  );
}

export function Layout() {
  const location = useLocation();
  const [params] = useSearchParams();
  const onHome = location.pathname === "/";
  const state = location.pathname === "/search" ? parseSearchParams(params) : {};
  const active = new Set(activeNav(state));
  // The beta catalog is small: leave out sections that hold nothing.
  const domains = useStats().data?.domains;
  const nav = isBeta() && domains ? NAV_ITEMS.filter(i => i.key === "SEALED" || domains.some(d => d.domain === i.key && d.itemCount > 0)) : NAV_ITEMS;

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
          Beta: a small catalog from a few US stores, with prices recorded about once a day. Confirm the price at the store.
          The first load can take a minute.
        </aside>
      )}
      <header className={styles.header}>
        <div className={`page-wide ${styles.bar}`} data-home={onHome || undefined}>
          <Logo />
          <nav aria-label="Browse" className={styles.nav}>
            <ul role="list" className={styles.navList}>
              {nav.map(item => (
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
