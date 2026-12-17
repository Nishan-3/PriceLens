import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Layers, Package, Search, ShieldCheck, Store } from "lucide-react";
import { fetchCardStats } from "../lib/apiClient";
import { formatDomainLabel, formatGameLabel, formatNumber } from "../lib/format";
import type { CollectibleDomain } from "../types/api";

const DOMAIN_DESCRIPTIONS: Record<CollectibleDomain, string> = {
  TCG: "Pokémon, Magic: The Gathering, Lorcana, One Piece, Yu-Gi-Oh!, and more.",
  SPORTS: "Baseball, Basketball, Football, Soccer, Hockey, F1, UFC, and Wrestling.",
  NON_SPORTS: "Anime, Comic, Movie, and Entertainment trading cards & sealed boxes.",
};

export function HomePage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");

  const { data: stats, isLoading, isError } = useQuery({
    queryKey: ["card-stats"],
    queryFn: ({ signal }) => fetchCardStats(signal),
    staleTime: 5 * 60_000,
  });

  function handleSearch(event: FormEvent) {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      navigate("/search");
      return;
    }
    navigate(`/search?q=${encodeURIComponent(trimmed)}`);
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      {/* Hero + Universal Search */}
      <section className="rounded-2xl border border-slate-200 bg-white px-6 py-12 shadow-xs sm:px-10">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-xs font-semibold uppercase tracking-widest text-indigo-600">
            Universal Trading Card Intelligence
          </p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            Compare card prices across independent retailers
          </h1>
          <p className="mt-3 text-base text-slate-600">
            Search canonical singles and sealed products across TCGs, sports cards, and non-sports collectibles.
            Compare compatible conditions, finishes, slabs, and verified freshness.
          </p>

          <form onSubmit={handleSearch} className="mt-7 flex flex-col gap-3 sm:flex-row">
            <label htmlFor="home-search-input" className="sr-only">
              Search trading cards by name, set, or collector number
            </label>
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="home-search-input"
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search by card name, set, or number (e.g. Charizard, 199/165, Booster Box)..."
                className="w-full rounded-xl border border-slate-300 bg-white py-3 pl-11 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              <span>Search Cards</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-xs">
            <span className="text-slate-500">Quick filters:</span>
            <Link
              to="/search?category=SINGLE&inStockOnly=true"
              className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
            >
              In-Stock Singles
            </Link>
            <Link
              to="/search?category=SEALED&inStockOnly=true"
              className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
            >
              Sealed Products
            </Link>
            <Link
              to="/search?isGraded=true"
              className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
            >
              Graded Slabs
            </Link>
          </div>
        </div>
      </section>

      {/* Live Database Metrics */}
      <section aria-label="Catalog statistics" className="mt-8">
        {isError ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            Live catalog statistics are temporarily unavailable. You can still search the catalog directly.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
                <Layers className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                <span>Canonical Items</span>
              </div>
              <p className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                {isLoading || !stats ? "—" : formatNumber(stats.totalItems)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
                <Package className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                <span>Tracked Variants</span>
              </div>
              <p className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                {isLoading || !stats ? "—" : formatNumber(stats.totalVariants)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
                <Store className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                <span>Stocked Retailers</span>
              </div>
              <p className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                {isLoading || !stats
                  ? "—"
                  : `${formatNumber(stats.stockedRetailers)} / ${formatNumber(stats.registeredRetailers)}`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
                <ShieldCheck className="h-4 w-4 text-indigo-600" aria-hidden="true" />
                <span>In-Stock Listings</span>
              </div>
              <p className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
                {isLoading || !stats ? "—" : formatNumber(stats.inStockListings)}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Collectible Domains */}
      <section aria-labelledby="domains-heading" className="mt-10">
        <div className="flex items-center justify-between">
          <h2 id="domains-heading" className="text-xl font-bold tracking-tight text-slate-900">
            Browse by Collectible Domain
          </h2>
          <Link to="/search" className="text-sm font-medium text-indigo-600 hover:text-indigo-700">
            View all cards →
          </Link>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-3">
          {(["TCG", "SPORTS", "NON_SPORTS"] as const).map(domain => {
            const domainStat = stats?.domains.find(d => d.domain === domain);
            return (
              <Link
                key={domain}
                to={`/search?domain=${domain}`}
                className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 transition-colors hover:border-indigo-300"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-semibold text-slate-900 group-hover:text-indigo-700">
                      {formatDomainLabel(domain)}
                    </h3>
                    {domainStat ? (
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium tabular-nums text-slate-700">
                        {formatNumber(domainStat.itemCount)} items
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-2 text-sm text-slate-600">{DOMAIN_DESCRIPTIONS[domain]}</p>
                </div>
                <span className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600">
                  Explore {formatDomainLabel(domain)}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Canonical Games & Franchises */}
      <section aria-labelledby="games-heading" className="mt-10">
        <h2 id="games-heading" className="text-xl font-bold tracking-tight text-slate-900">
          Games &amp; Franchises
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Canonical catalog coverage across indexed trading card games and collectible categories.
        </p>

        {isLoading ? (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="h-20 animate-pulse rounded-xl border border-slate-200 bg-white" />
            ))}
          </div>
        ) : stats && stats.games.length > 0 ? (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {stats.games.map(entry => (
              <Link
                key={`${entry.domain}-${entry.game}`}
                to={`/search?domain=${entry.domain}&game=${encodeURIComponent(entry.game)}`}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-indigo-300"
              >
                <span className="text-sm font-semibold text-slate-900">{formatGameLabel(entry.game)}</span>
                <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
                  <span>{entry.domain}</span>
                  <span className="font-medium tabular-nums text-slate-700">
                    {formatNumber(entry.itemCount)} items
                  </span>
                </div>
              </Link>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}
