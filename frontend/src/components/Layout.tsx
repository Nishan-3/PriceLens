import { useState, type FormEvent, type ReactNode } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Search } from "lucide-react";

interface LayoutProps {
  children?: ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const isHome = location.pathname === "/";
  const [headerQuery, setHeaderQuery] = useState("");

  function handleHeaderSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = headerQuery.trim();
    if (!trimmed) {
      navigate("/search");
      return;
    }
    navigate(`/search?q=${encodeURIComponent(trimmed)}`);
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
            <form onSubmit={handleHeaderSubmit} className="flex w-full max-w-md items-center gap-2 sm:w-auto sm:flex-1">
              <label htmlFor="header-card-search" className="sr-only">
                Search cards
              </label>
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="header-card-search"
                  type="search"
                  value={headerQuery}
                  onChange={e => setHeaderQuery(e.target.value)}
                  placeholder="Search cards, sets, numbers..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"
              >
                Search
              </button>
            </form>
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
