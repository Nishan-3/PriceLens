import { Link, Outlet, useLocation, useSearchParams } from "react-router-dom";
import { MOCK_MODE, isBeta } from "../api/client";
import { useSummary } from "../api/queries";
import { useSavedCopy } from "../api/saved";
import { formatRecorded } from "../lib/format";
import { activeNav, parseSearchParams, searchHref, type NavKey } from "../lib/searchState";
import { Logo } from "./Logo";
import { SearchBox } from "./SearchBox";
import styles from "./Layout.module.css";

export { Logo };

export const NAV_ITEMS: { key: NavKey; label: string; href: string }[] = [
  { key: "SINGLE", label: "Singles", href: searchHref({ category: "SINGLE" }) },
  { key: "SEALED", label: "Sealed", href: searchHref({ category: "SEALED" }) },
  { key: "SPORTS", label: "Sports", href: searchHref({ domain: "SPORTS" }) },
];
/** The hosted site opens on products with prices, so the complete card list has its own entry. */
const CATALOG_ITEM = { key: "ALL", label: "Full catalog", href: "/search?view=all" } as const;

function Footer() {
  const notices = useSummary().data?.imageNotices;
  return (
    <footer className={styles.footer}>
      <div className={`page-wide ${styles.footerInner}`}>
        <div>
          <p>Prices were seen at independent stores on the date shown and can change. The store's checkout has the final price, shipping and stock.</p>
          {isBeta() && (
            <p>
              {notices ? "Many pictures are PriceLens illustrations, not photos of the products." : "Pictures are PriceLens illustrations, not photos of the products."} Card lists from MTGJSON (Magic) and TCGdex (Pokémon), used under the MIT License (
              <a href="/licenses.txt">licenses</a>). PriceLens is independent and not endorsed by any store, publisher or manufacturer.
            </p>
          )}
          {notices?.map(n => <p key={n}>{n} Card images from Scryfall, which does not endorse PriceLens.</p>)}
        </div>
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
        <aside className={styles.beta} aria-label="Beta notice">
          Beta: many prices are not from today. Check the store before you buy.
          <span role="status">{savedAt && ` The live server is starting, so this page shows a copy saved ${formatRecorded(savedAt)}.`}</span>
        </aside>
      )}
      <header className={styles.header}>
        <div className={`page-wide ${styles.bar}`} data-home={onHome || undefined}>
          <Logo />
          <nav aria-label="Browse" className={styles.nav}>
            <ul role="list" className={styles.navList}>
              {[...NAV_ITEMS, ...(isBeta() ? [CATALOG_ITEM] : [])].map(item => (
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
        <Outlet />
      </main>
      <Footer />
    </>
  );
}
