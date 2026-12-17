import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ArrowLeft, Layers, Store } from "lucide-react";
import { ApiError, fetchCardDetail, fetchCardVariants } from "../lib/apiClient";
import {
  formatCategoryLabel,
  formatCents,
  formatDomainLabel,
  formatGameLabel,
  formatNumber,
} from "../lib/format";
import { CardImage } from "../components/CardImage";
import { OffersComparisonSection } from "../components/OffersComparisonSection";
import { PriceHistorySection } from "../components/PriceHistorySection";

export function CardDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedVariantId = searchParams.get("variantId") || undefined;

  const cardQuery = useQuery({
    queryKey: ["card-detail", id],
    queryFn: ({ signal }) => fetchCardDetail(id, signal),
    enabled: Boolean(id),
    staleTime: 60_000,
  });

  const variantsQuery = useQuery({
    queryKey: ["card-variants", id],
    queryFn: ({ signal }) => fetchCardVariants(id, { limit: 100 }, signal),
    enabled: Boolean(id),
    staleTime: 60_000,
  });

  const card = cardQuery.data;
  const variants = useMemo(
    () => variantsQuery.data?.variants ?? card?.variants ?? [],
    [variantsQuery.data, card?.variants],
  );

  const selectedVariant = useMemo(
    () => variants.find(v => v.variantId === selectedVariantId),
    [variants, selectedVariantId],
  );

  const handleSelectVariant = (variantId?: string) => {
    const next = new URLSearchParams(searchParams);
    if (variantId) {
      next.set("variantId", variantId);
    } else {
      next.delete("variantId");
    }
    setSearchParams(next, { replace: true });
  };

  if (cardQuery.isLoading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="h-5 w-32 animate-pulse rounded bg-slate-200" />
        <div className="mt-6 grid gap-8 lg:grid-cols-[280px_1fr]">
          <div className="aspect-[3/4] animate-pulse rounded-xl bg-slate-200" />
          <div className="space-y-4">
            <div className="h-8 w-2/3 animate-pulse rounded bg-slate-200" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-slate-200" />
            <div className="h-32 animate-pulse rounded-xl bg-slate-100" />
          </div>
        </div>
      </div>
    );
  }

  if (cardQuery.isError) {
    const isNotFound =
      cardQuery.error instanceof ApiError && cardQuery.error.status === 404;

    return (
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 text-rose-600" />
            <div>
              <h1 className="text-lg font-semibold text-rose-900">
                {isNotFound ? "Card not found" : "Unable to load card details"}
              </h1>
              <p className="mt-1 text-sm text-rose-700">
                {cardQuery.error instanceof Error
                  ? cardQuery.error.message
                  : "Unexpected error"}
              </p>
              <div className="mt-4 flex gap-3">
                <Link
                  to="/search"
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Back to search
                </Link>
                {!isNotFound && (
                  <button
                    type="button"
                    onClick={() => void cardQuery.refetch()}
                    className="rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-700"
                  >
                    Retry
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!card) return null;

  const displayImage = selectedVariant?.imageUrl ?? card.imageUrl;
  const displayLowestCents = selectedVariant
    ? selectedVariant.lowestInStockPriceCents
    : card.lowestInStockPriceCents;
  const displayLowestCurrency = selectedVariant
    ? (selectedVariant.lowestInStockCurrency ?? "USD")
    : (card.lowestInStockCurrency ?? "USD");
  const displayRetailerCount = selectedVariant
    ? selectedVariant.retailerCount
    : card.retailerCount;
  const displayInStockCount = selectedVariant
    ? selectedVariant.inStockOfferCount
    : card.inStockOfferCount;

  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
      <div>
        <Link
          to="/search"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to search results
        </Link>
      </div>

      {/* Product Header */}
      <section className="grid gap-8 rounded-xl border border-slate-200 bg-white p-5 sm:p-6 lg:grid-cols-[280px_1fr]">
        <div className="mx-auto w-full max-w-[260px]">
          <CardImage
            src={displayImage}
            alt={card.name}
            className="aspect-[3/4] w-full rounded-xl border border-slate-200 bg-slate-50"
          />
        </div>

        <div className="flex flex-col justify-between gap-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-semibold text-white">
                {formatGameLabel(card.game)}
              </span>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                {formatDomainLabel(card.collectibleDomain)}
              </span>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                {formatCategoryLabel(card.category)}
              </span>
              {card.rarity && (
                <span className="rounded border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-700">
                  {card.rarity}
                </span>
              )}
              {card.isPromo && (
                <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                  Promo
                </span>
              )}
            </div>

            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              {card.name}
            </h1>

            <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2.5 text-sm sm:grid-cols-3">
              {(card.setName || card.setCode) && (
                <div>
                  <dt className="text-xs text-slate-500">Set</dt>
                  <dd className="font-medium text-slate-900">
                    {card.setName ?? card.setCode}
                    {card.setName && card.setCode ? ` (${card.setCode})` : ""}
                  </dd>
                </div>
              )}
              {card.collectorNumber && (
                <div>
                  <dt className="text-xs text-slate-500">Card Number</dt>
                  <dd className="font-medium text-slate-900">
                    #{card.collectorNumber}
                  </dd>
                </div>
              )}
              {card.edition && (
                <div>
                  <dt className="text-xs text-slate-500">Edition</dt>
                  <dd className="font-medium text-slate-900">{card.edition}</dd>
                </div>
              )}
              {card.series && (
                <div>
                  <dt className="text-xs text-slate-500">Series</dt>
                  <dd className="font-medium text-slate-900">{card.series}</dd>
                </div>
              )}
              {card.playerName && (
                <div>
                  <dt className="text-xs text-slate-500">Player</dt>
                  <dd className="font-medium text-slate-900">
                    {card.playerName}
                  </dd>
                </div>
              )}
              {card.team && (
                <div>
                  <dt className="text-xs text-slate-500">Team</dt>
                  <dd className="font-medium text-slate-900">{card.team}</dd>
                </div>
              )}
              {card.releaseYear && (
                <div>
                  <dt className="text-xs text-slate-500">Release Year</dt>
                  <dd className="font-medium text-slate-900">
                    {card.releaseYear}
                  </dd>
                </div>
              )}
            </dl>
          </div>

          {/* Summary KPI strip */}
          <div className="grid grid-cols-1 gap-3 border-t border-slate-200 pt-4 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="text-xs text-slate-500">Lowest In-Stock Item Price</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-slate-900">
                {displayLowestCents !== null
                  ? formatCents(displayLowestCents, displayLowestCurrency)
                  : "No in-stock price"}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="flex items-center gap-1 text-xs text-slate-500">
                <Store className="h-3.5 w-3.5" />
                Retailers
              </p>
              <p className="mt-1 text-xl font-bold tabular-nums text-slate-900">
                {formatNumber(displayRetailerCount)}
              </p>
              <p className="text-[11px] text-slate-500">
                {formatNumber(displayInStockCount)} in-stock{" "}
                {displayInStockCount === 1 ? "offer" : "offers"}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="flex items-center gap-1 text-xs text-slate-500">
                <Layers className="h-3.5 w-3.5" />
                Variants
              </p>
              <p className="mt-1 text-xl font-bold tabular-nums text-slate-900">
                {formatNumber(variants.length || card.variantCount)}
              </p>
              <p className="text-[11px] text-slate-500">
                Compatible variant groups
              </p>
            </div>
          </div>

          {/* Variant Selector */}
          {variants.length > 0 && (
            <div className="border-t border-slate-200 pt-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Select Compatible Variant
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handleSelectVariant(undefined)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    !selectedVariantId
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  All variants ({variants.length})
                </button>
                {variants.map(variant => {
                  const label =
                    [variant.language, variant.finish]
                      .filter(Boolean)
                      .join(" · ") || `Variant #${variant.variantId}`;
                  const isActive = selectedVariantId === variant.variantId;
                  return (
                    <button
                      key={variant.variantId}
                      type="button"
                      onClick={() => handleSelectVariant(variant.variantId)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        isActive
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <span>{label}</span>
                      {variant.lowestInStockPriceCents !== null && (
                        <span
                          className={`ml-1.5 tabular-nums ${
                            isActive ? "text-slate-200" : "text-slate-500"
                          }`}
                        >
                          {formatCents(
                            variant.lowestInStockPriceCents,
                            variant.lowestInStockCurrency ?? "USD",
                          )}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      <OffersComparisonSection
        cardId={card.id}
        selectedVariantId={selectedVariantId}
      />

      <PriceHistorySection
        cardId={card.id}
        variants={variants}
        selectedVariantId={selectedVariantId}
      />
    </div>
  );
}
