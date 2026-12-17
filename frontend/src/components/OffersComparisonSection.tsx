import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  ShieldAlert,
  Store,
} from "lucide-react";
import { fetchCardOffers } from "../lib/apiClient";
import {
  formatAgeFromSeconds,
  formatCents,
  formatExclusionReason,
  formatTimestamp,
} from "../lib/format";
import type { ComparableOffer, ComparisonGroup } from "../types/api";

interface OffersComparisonSectionProps {
  cardId: string;
  selectedVariantId?: string;
}

function buildCompatibilityTags(group: ComparisonGroup): string[] {
  const c = group.compatibility;
  const tags: string[] = [];
  if (c.language) tags.push(c.language);
  if (c.finish) tags.push(c.finish);
  if (c.edition) tags.push(c.edition);
  if (c.condition) tags.push(`Condition: ${c.condition}`);
  if (c.isGraded) {
    const gradeLabel = [c.gradingCompany, c.grade].filter(Boolean).join(" ");
    tags.push(gradeLabel ? `Graded ${gradeLabel}` : "Graded");
  }
  tags.push(c.currency);
  return tags;
}

function OfferRow({
  offer,
  isCheapestItem,
  isCheapestDelivered,
}: {
  offer: ComparableOffer;
  isCheapestItem: boolean;
  isCheapestDelivered: boolean;
}) {
  const shippingKnown =
    offer.shippingStatus === "KNOWN" && offer.shippingCents !== null;

  return (
    <tr
      className={
        isCheapestItem || isCheapestDelivered
          ? "bg-emerald-50/50"
          : "hover:bg-slate-50/80"
      }
    >
      <td className="px-4 py-3.5 align-top">
        <div className="flex items-start gap-2">
          <Store className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-900">
                {offer.retailer.name}
              </span>
              {isCheapestItem && (
                <span className="inline-flex items-center rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                  Lowest item
                </span>
              )}
              {isCheapestDelivered && (
                <span className="inline-flex items-center rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800">
                  Lowest delivered
                </span>
              )}
            </div>
            <p className="mt-0.5 line-clamp-1 max-w-xs text-xs text-slate-500">
              {offer.title}
            </p>
          </div>
        </div>
      </td>

      <td className="px-4 py-3.5 align-top whitespace-nowrap">
        <span className="text-sm font-semibold tabular-nums text-slate-900">
          {formatCents(offer.itemPriceCents, offer.currency)}
        </span>
      </td>

      <td className="px-4 py-3.5 align-top whitespace-nowrap text-sm tabular-nums">
        {shippingKnown ? (
          <span className="text-slate-700">
            {offer.shippingCents === 0
              ? "Free ($0.00)"
              : formatCents(offer.shippingCents, offer.currency)}
          </span>
        ) : (
          <span
            className="inline-flex items-center gap-1 text-xs font-medium text-amber-700"
            title="Retailer shipping cost is not reported; never assumed free"
          >
            Unknown
          </span>
        )}
      </td>

      <td className="px-4 py-3.5 align-top whitespace-nowrap text-sm tabular-nums">
        {shippingKnown && offer.deliveredPriceCents !== null ? (
          <span className="font-semibold text-slate-900">
            {formatCents(offer.deliveredPriceCents, offer.currency)}
          </span>
        ) : (
          <span className="text-xs text-slate-400">
            N/A (shipping unknown)
          </span>
        )}
      </td>

      <td className="px-4 py-3.5 align-top whitespace-nowrap">
        {offer.inStock === true ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
            <CheckCircle2 className="h-3 w-3" />
            In stock
            {offer.availableQuantity !== null && offer.availableQuantity > 0
              ? ` (${offer.availableQuantity})`
              : ""}
          </span>
        ) : offer.inStock === false ? (
          <span className="inline-flex items-center rounded-full bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
            Out of stock
          </span>
        ) : (
          <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
            Stock unknown
          </span>
        )}
      </td>

      <td className="px-4 py-3.5 align-top whitespace-nowrap text-xs text-slate-600">
        <div
          className="inline-flex items-center gap-1"
          title={`Observed: ${formatTimestamp(offer.freshness.observedAt)}${
            offer.freshness.lastCheckedAt
              ? ` | Last checked: ${formatTimestamp(offer.freshness.lastCheckedAt)}`
              : ""
          }`}
        >
          <Clock className="h-3.5 w-3.5 text-slate-400" />
          <span>{formatAgeFromSeconds(offer.freshness.ageSeconds)}</span>
        </div>
        {!offer.freshness.isFresh && (
          <div className="mt-0.5 text-[11px] font-medium text-amber-700">
            Stale (&gt;{offer.freshness.freshnessPolicyHours}h)
          </div>
        )}
      </td>

      <td className="px-4 py-3.5 align-top whitespace-nowrap text-right">
        <a
          href={offer.productUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-slate-50"
        >
          View offer
          <ExternalLink className="h-3 w-3" />
        </a>
      </td>
    </tr>
  );
}

export function OffersComparisonSection({
  cardId,
  selectedVariantId,
}: OffersComparisonSectionProps) {
  const [showExcluded, setShowExcluded] = useState(false);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["card-offers", cardId, selectedVariantId ?? "all"],
    queryFn: ({ signal }) =>
      fetchCardOffers(
        cardId,
        {
          variantId: selectedVariantId,
          includeIneligible: true,
        },
        signal,
      ),
    staleTime: 60_000,
  });

  if (isLoading) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
        <div className="mt-4 space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-12 animate-pulse rounded bg-slate-100" />
          ))}
        </div>
      </section>
    );
  }

  if (isError) {
    return (
      <section className="rounded-xl border border-rose-200 bg-rose-50 p-6">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 text-rose-600" />
          <div>
            <h2 className="text-sm font-semibold text-rose-900">
              Unable to load comparable offers
            </h2>
            <p className="mt-1 text-sm text-rose-700">
              {error instanceof Error ? error.message : "Unexpected error"}
            </p>
            <button
              type="button"
              onClick={() => void refetch()}
              className="mt-3 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700"
            >
              Retry
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!data) return null;

  const { summary, groups, freshnessPolicyHours } = data;

  return (
    <section
      aria-labelledby="offers-comparison-heading"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 sm:p-6"
    >
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2
            id="offers-comparison-heading"
            className="text-lg font-semibold text-slate-900"
          >
            Retailer Price Comparison
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            US market (USD) offers grouped strictly by compatible variant,
            condition, language, finish, and grading. Freshness policy:{" "}
            {freshnessPolicyHours}h. Unknown shipping is never treated as free,
            and US retailer location does not guarantee shipping to every US
            address.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="rounded-lg bg-slate-50 px-3 py-1.5 text-xs text-slate-700">
            <span className="font-semibold text-slate-900">
              {summary.availableOfferCount}
            </span>{" "}
            eligible{" "}
            {summary.availableOfferCount === 1 ? "offer" : "offers"}
            {summary.excludedOfferCount > 0 && (
              <span className="text-slate-500">
                {" "}
                · {summary.excludedOfferCount} excluded
              </span>
            )}
          </div>

          {summary.excludedOfferCount > 0 && (
            <button
              type="button"
              onClick={() => setShowExcluded(prev => !prev)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {showExcluded ? "Hide excluded" : "Show excluded"} (
              {summary.excludedOfferCount})
            </button>
          )}
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-8 text-center">
          <p className="text-sm font-medium text-slate-900">
            No active offers matched this filter
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Try selecting a different variant or clearing variant-specific
            filters.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map(group => {
            const tags = buildCompatibilityTags(group);
            const cheapestItemListingId =
              group.offers[0]?.eligibility.eligibleForItemComparison &&
              group.summary.lowestItemPriceCents !== null
                ? group.offers.find(
                    o => o.itemPriceCents === group.summary.lowestItemPriceCents,
                  )?.listingId
                : undefined;

            const cheapestDeliveredListingId =
              group.comparisonBasis === "DELIVERED" &&
              group.summary.lowestDeliveredPriceCents !== null
                ? group.deliveredOffers[0]?.listingId
                : undefined;

            return (
              <div
                key={group.groupKey}
                className="overflow-hidden rounded-lg border border-slate-200"
              >
                <div className="flex flex-col gap-2 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {tags.map(tag => (
                      <span
                        key={tag}
                        className="rounded bg-white px-2 py-0.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    {group.summary.lowestItemPriceCents !== null ? (
                      <span className="font-medium text-emerald-700">
                        Lowest item:{" "}
                        {formatCents(
                          group.summary.lowestItemPriceCents,
                          group.compatibility.currency,
                        )}
                        {group.summary.cheapestItemRetailer
                          ? ` (${group.summary.cheapestItemRetailer.name})`
                          : ""}
                      </span>
                    ) : (
                      <span className="text-slate-500">
                        No eligible fresh offers
                      </span>
                    )}

                    {group.comparisonBasis === "DELIVERED" &&
                    group.summary.lowestDeliveredPriceCents !== null ? (
                      <span className="font-medium text-sky-700">
                        Lowest delivered:{" "}
                        {formatCents(
                          group.summary.lowestDeliveredPriceCents,
                          group.compatibility.currency,
                        )}
                      </span>
                    ) : (
                      group.offers.length > 0 && (
                        <span
                          className="inline-flex items-center gap-1 text-slate-500"
                          title="Shipping cost is unknown for one or more offers, so delivered price cannot be ranked"
                        >
                          <Info className="h-3.5 w-3.5" />
                          Delivered comparison unavailable
                        </span>
                      )
                    )}
                  </div>
                </div>

                {group.offers.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-left">
                      <thead className="bg-white text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-4 py-2.5">Retailer</th>
                          <th className="px-4 py-2.5">Item Price</th>
                          <th className="px-4 py-2.5">Shipping</th>
                          <th className="px-4 py-2.5">Delivered</th>
                          <th className="px-4 py-2.5">Availability</th>
                          <th className="px-4 py-2.5">Freshness</th>
                          <th className="px-4 py-2.5 text-right">Link</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {group.offers.map(offer => (
                          <OfferRow
                            key={offer.listingId}
                            offer={offer}
                            isCheapestItem={
                              offer.listingId === cheapestItemListingId
                            }
                            isCheapestDelivered={
                              offer.listingId === cheapestDeliveredListingId
                            }
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="bg-white px-4 py-4 text-xs text-slate-500">
                    All offers in this compatibility group were excluded from
                    cheapest-price comparison (out of stock, stale &gt;
                    {freshnessPolicyHours}h, or missing price).
                  </div>
                )}

                {showExcluded && group.excludedOffers.length > 0 && (
                  <div className="border-t border-slate-200 bg-amber-50/40 px-4 py-3">
                    <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Excluded from comparison ({group.excludedOffers.length})
                    </div>
                    <ul className="space-y-2">
                      {group.excludedOffers.map(offer => (
                        <li
                          key={offer.listingId}
                          className="flex flex-col justify-between gap-2 rounded border border-amber-200/70 bg-white px-3 py-2 text-xs sm:flex-row sm:items-center"
                        >
                          <div>
                            <span className="font-medium text-slate-900">
                              {offer.retailer.name}
                            </span>
                            <span className="mx-1.5 text-slate-300">·</span>
                            <span className="tabular-nums text-slate-700">
                              {formatCents(offer.itemPriceCents, offer.currency)}
                            </span>
                            <span className="mx-1.5 text-slate-300">·</span>
                            <span className="text-slate-500">
                              Observed{" "}
                              {formatAgeFromSeconds(offer.freshness.ageSeconds)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {offer.eligibility.exclusionReasons.map(reason => (
                              <span
                                key={reason}
                                className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800"
                              >
                                {formatExclusionReason(reason)}
                              </span>
                            ))}
                            <a
                              href={offer.productUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-slate-600 underline hover:text-slate-900"
                            >
                              Visit
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
