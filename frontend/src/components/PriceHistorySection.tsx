import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlertCircle, TrendingDown, TrendingUp } from "lucide-react";
import { fetchCardPriceHistory } from "../lib/apiClient";
import {
  formatCents,
  formatNumber,
  formatTimestamp,
} from "../lib/format";
import type { CardPriceObservation, CardVariant } from "../types/api";

interface PriceHistorySectionProps {
  cardId: string;
  variants: CardVariant[];
  selectedVariantId?: string;
}

type DateRangePreset = "7d" | "30d" | "90d" | "all";

function computeFromIso(preset: DateRangePreset): string | undefined {
  if (preset === "all") return undefined;
  const days = preset === "7d" ? 7 : preset === "30d" ? 30 : 90;
  const date = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return date.toISOString();
}

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
  }).format(date);
}

interface ChartPoint {
  observedAt: string;
  label: string;
  priceDollars: number;
  priceCents: number;
  shippingCents: number | null;
  currency: string;
  retailerName: string;
  inStock: boolean | null;
}

function CustomTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload: ChartPoint }>;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs shadow-md">
      <p className="font-semibold text-slate-900">
        {formatCents(point.priceCents, point.currency)}
      </p>
      <p className="mt-1 text-slate-700">{point.retailerName}</p>
      <p className="text-slate-500">{formatTimestamp(point.observedAt)}</p>
      <p className="mt-1 text-slate-600">
        Shipping:{" "}
        {point.shippingCents !== null
          ? formatCents(point.shippingCents, point.currency)
          : "Unknown"}
      </p>
      <p className="text-slate-600">
        Stock:{" "}
        {point.inStock === true
          ? "In stock"
          : point.inStock === false
            ? "Out of stock"
            : "Unknown"}
      </p>
    </div>
  );
}

export function PriceHistorySection({
  cardId,
  variants,
  selectedVariantId,
}: PriceHistorySectionProps) {
  const [range, setRange] = useState<DateRangePreset>("all");
  const [variantId, setVariantId] = useState<string>(selectedVariantId ?? "");
  const [retailer, setRetailer] = useState<string>("");
  const [currency, setCurrency] = useState<string>("");

  useEffect(() => {
    setVariantId(selectedVariantId ?? "");
  }, [selectedVariantId]);

  const fromIso = useMemo(() => computeFromIso(range), [range]);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: [
      "card-price-history",
      cardId,
      range,
      variantId || "all",
      retailer || "all",
      currency || "all",
    ],
    queryFn: ({ signal }) =>
      fetchCardPriceHistory(
        cardId,
        {
          from: fromIso,
          variantId: variantId || undefined,
          retailer: retailer || undefined,
          currency: currency || undefined,
          limit: 100,
          sort: "observed_asc",
        },
        signal,
      ),
    staleTime: 60_000,
  });

  const history = data?.data;
  const availableCurrencies = history?.summary.byCurrency ?? [];

  // Never mix currencies on the same chart axis
  const activeCurrency = useMemo(() => {
    if (currency) return currency;
    if (availableCurrencies.length > 0) {
      return availableCurrencies[0]!.currency;
    }
    return history?.summary.latestObservedCurrency ?? "USD";
  }, [currency, availableCurrencies, history]);

  const activeCurrencySummary = useMemo(
    () =>
      availableCurrencies.find(c => c.currency === activeCurrency) ?? null,
    [availableCurrencies, activeCurrency],
  );

  const observationsForCurrency: CardPriceObservation[] = useMemo(() => {
    if (!history) return [];
    return history.observations.filter(o => o.currency === activeCurrency);
  }, [history, activeCurrency]);

  const chartPoints: ChartPoint[] = useMemo(
    () =>
      observationsForCurrency.map(obs => ({
        observedAt: obs.observedAt,
        label: formatShortDate(obs.observedAt),
        priceDollars: obs.priceCents / 100,
        priceCents: obs.priceCents,
        shippingCents: obs.shippingCents,
        currency: obs.currency,
        retailerName: obs.retailerName,
        inStock: obs.inStock,
      })),
    [observationsForCurrency],
  );

  const observedRetailers = useMemo(() => {
    if (!history) return [];
    const seen = new Map<string, string>();
    for (const obs of history.observations) {
      if (!seen.has(obs.retailerSlug)) {
        seen.set(obs.retailerSlug, obs.retailerName);
      }
    }
    return Array.from(seen.entries()).map(([slug, name]) => ({ slug, name }));
  }, [history]);

  return (
    <section
      aria-labelledby="price-history-heading"
      className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 sm:p-6"
    >
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2
            id="price-history-heading"
            className="text-lg font-semibold text-slate-900"
          >
            Historical Price Observations
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Actual recorded observations only. Missing dates are never
            interpolated or fabricated.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5"
            role="group"
            aria-label="Date range"
          >
            {(["7d", "30d", "90d", "all"] as const).map(preset => (
              <button
                key={preset}
                type="button"
                onClick={() => setRange(preset)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  range === preset
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {preset === "all" ? "All" : preset.toUpperCase()}
              </button>
            ))}
          </div>

          {variants.length > 1 && (
            <select
              aria-label="History variant filter"
              value={variantId}
              onChange={e => setVariantId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-500 focus:outline-none"
            >
              <option value="">All variants</option>
              {variants.map(v => (
                <option key={v.variantId} value={v.variantId}>
                  {[v.language, v.finish].filter(Boolean).join(" / ") ||
                    `Variant #${v.variantId}`}
                </option>
              ))}
            </select>
          )}

          {observedRetailers.length > 1 && (
            <select
              aria-label="History retailer filter"
              value={retailer}
              onChange={e => setRetailer(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-500 focus:outline-none"
            >
              <option value="">All retailers</option>
              {observedRetailers.map(r => (
                <option key={r.slug} value={r.slug}>
                  {r.name}
                </option>
              ))}
            </select>
          )}

          {availableCurrencies.length > 1 && (
            <select
              aria-label="History currency filter"
              value={activeCurrency}
              onChange={e => setCurrency(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-500 focus:outline-none"
            >
              {availableCurrencies.map(c => (
                <option key={c.currency} value={c.currency}>
                  {c.currency} ({c.observationCount})
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="h-64 animate-pulse rounded-lg bg-slate-100" />
      ) : isError ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4" />
            Unable to load price history
          </div>
          <p className="mt-1 text-xs text-rose-700">
            {error instanceof Error ? error.message : "Unexpected error"}
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="mt-2 rounded bg-rose-600 px-3 py-1 text-xs font-medium text-white hover:bg-rose-700"
          >
            Retry
          </button>
        </div>
      ) : !history || observationsForCurrency.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-8 text-center">
          <p className="text-sm font-medium text-slate-900">
            No price history observations in this window
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Try expanding the date range or clearing retailer/variant filters.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Historical Min ({activeCurrency})
              </p>
              <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                {formatCents(
                  activeCurrencySummary?.historicalMinPriceCents ??
                    history.summary.historicalMinPriceCents,
                  activeCurrency,
                )}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Historical Max ({activeCurrency})
              </p>
              <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                {formatCents(
                  activeCurrencySummary?.historicalMaxPriceCents ??
                    history.summary.historicalMaxPriceCents,
                  activeCurrency,
                )}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Latest Observed
              </p>
              <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                {formatCents(
                  activeCurrencySummary?.latestObservedPriceCents ??
                    history.summary.latestObservedPriceCents,
                  activeCurrency,
                )}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {formatTimestamp(
                  activeCurrencySummary?.latestObservedAt ??
                    history.summary.latestObservedAt,
                )}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Recorded Changes
              </p>
              <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                {formatNumber(
                  activeCurrencySummary?.observedPriceChanges ??
                    history.summary.observedPriceChanges,
                )}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {formatNumber(observationsForCurrency.length)}{" "}
                {observationsForCurrency.length === 1
                  ? "observation"
                  : "observations"}
              </p>
            </div>
          </div>

          {chartPoints.length === 1 && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
              Single observation recorded so far (
              {formatCents(chartPoints[0]!.priceCents, activeCurrency)} on{" "}
              {formatTimestamp(chartPoints[0]!.observedAt)}). Additional points
              will appear as future price changes are observed.
            </div>
          )}

          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={chartPoints}
                margin={{ top: 10, right: 16, left: 4, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  tickLine={false}
                  tickFormatter={val => `${activeCurrency === "USD" ? "$" : ""}${Number(val).toFixed(2)}`}
                  width={64}
                />
                <Tooltip content={<CustomTooltip />} />
                <Line
                  type="linear"
                  dataKey="priceDollars"
                  stroke="#0f172a"
                  strokeWidth={2}
                  dot={{ r: 4, fill: "#0f172a" }}
                  activeDot={{ r: 6 }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3.5 py-2">Observed At</th>
                  <th className="px-3.5 py-2">Retailer</th>
                  <th className="px-3.5 py-2">Price</th>
                  <th className="px-3.5 py-2">Change</th>
                  <th className="px-3.5 py-2">Stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {observationsForCurrency
                  .slice(-15)
                  .reverse()
                  .map(obs => (
                    <tr key={obs.observationId}>
                      <td className="px-3.5 py-2 whitespace-nowrap text-slate-600">
                        {formatTimestamp(obs.observedAt)}
                      </td>
                      <td className="px-3.5 py-2 text-slate-900">
                        {obs.retailerName}
                      </td>
                      <td className="px-3.5 py-2 font-medium tabular-nums text-slate-900">
                        {formatCents(obs.priceCents, obs.currency)}
                      </td>
                      <td className="px-3.5 py-2 whitespace-nowrap tabular-nums">
                        {obs.isPriceChange && obs.priceDeltaCents !== null ? (
                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              obs.priceDeltaCents < 0
                                ? "text-emerald-700"
                                : "text-rose-700"
                            }`}
                          >
                            {obs.priceDeltaCents < 0 ? (
                              <TrendingDown className="h-3 w-3" />
                            ) : (
                              <TrendingUp className="h-3 w-3" />
                            )}
                            {obs.priceDeltaCents > 0 ? "+" : ""}
                            {formatCents(obs.priceDeltaCents, obs.currency)}
                          </span>
                        ) : (
                          <span className="text-slate-400">Initial / unchanged</span>
                        )}
                      </td>
                      <td className="px-3.5 py-2 whitespace-nowrap text-slate-600">
                        {obs.inStock === true
                          ? "In stock"
                          : obs.inStock === false
                            ? "Out of stock"
                            : "Unknown"}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
