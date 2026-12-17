import { type ReactNode } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { SearchBar } from "./SearchBar";

interface LayoutProps {
  children?: ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const isHome = location.pathname === "/";

  function handleHeaderSubmit(normalizedQuery: string) {
    if (!normalizedQuery) {
      navigate("/search");
      return;
    }
    navigate(`/search?q=${encodeURIComponent(normalizedQuery)}`);
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-indigo-600 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link
              to="/"
              className="flex items-center gap-2 text-lg font-bold tracking-tight text-slate-900 hover:text-indigo-600"
            >
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-indigo-600 text-xs font-bold text-white">
                PL
              </span>
              <span>PriceLens</span>
            </Link>

            <nav aria-label="Primary categories" className="hidden items-center gap-1 md:flex">
              <Link
                to="/search?domain=TCG"
                className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                TCG
              </Link>
              <Link
                to="/search?domain=SPORTS"
                className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                Sports
              </Link>
              <Link
                to="/search?domain=NON_SPORTS"
                className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                Non-Sports
              </Link>
              <Link
                to="/search?category=SEALED"
                className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                Sealed
              </Link>
            </nav>
          </div>

          {!isHome ? (
            <div className="w-full max-w-md sm:w-auto sm:flex-1">
              <SearchBar
                inputId="header-card-search"
                variant="header"
                showSubmitButton
                submitButtonLabel="Search"
                placeholder="Search cards, sets, numbers..."
                ariaLabel="Search cards"
                onSubmitSearch={handleHeaderSubmit}
              />
            </div>
          ) : (
            <Link
              to="/search"
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Browse Catalog
            </Link>
          )}
        </div>
      </header>

      <main id="main-content" className="flex-1">
        {children ?? <Outlet />}
      </main>

      <footer className="border-t border-slate-200 bg-white py-6 text-xs text-slate-500">
        <div className="mx-auto flex max-w-7xl flex-col justify-between gap-2 px-4 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <p>
            PriceLens — Universal trading card discovery &amp; price comparison. Direct outbound links to independent retailers.
          </p>
          <p>Prices and availability reflect persisted retailer observations; unknown shipping is never treated as free.</p>
        </div>
      </footer>
    </div>
  );
}
