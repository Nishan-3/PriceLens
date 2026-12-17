import { Link } from "react-router-dom";
import type { CardSummary } from "../types/api";
import { formatCategoryLabel, formatCents, formatGameLabel } from "../lib/format";
import { CardImage } from "./CardImage";

interface CardTileProps {
  card: CardSummary;
  viewMode: "grid" | "list";
}

export function CardTile({ card, viewMode }: CardTileProps) {
  const subtitleParts = [
    card.setName ?? card.setCode,
    card.collectorNumber ? `#${card.collectorNumber}` : null,
    card.rarity,
  ].filter(Boolean);

  const hasInStock = card.inStockOfferCount > 0 && card.lowestInStockPriceCents !== null;
  const priceDisplay = hasInStock
    ? formatCents(card.lowestInStockPriceCents, card.lowestInStockCurrency ?? "USD")
    : card.activeOfferCount > 0
      ? "Unavailable / Stale"
      : "Out of stock";

  if (viewMode === "list") {
    return (
      <Link
        to={`/cards/${card.id}`}
        className={`group flex items-center gap-4 rounded-xl border p-4 transition-colors hover:border-indigo-300 hover:bg-indigo-50/20 ${
          hasInStock
            ? "border-slate-200 bg-white"
            : "border-slate-200/80 bg-slate-50/60"
        }`}
      >
        <CardImage
          src={card.imageUrl}
          alt={card.name}
          gameLabel={formatGameLabel(card.game)}
          className="h-20 w-16 shrink-0"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
              {formatGameLabel(card.game)}
            </span>
            <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              {formatCategoryLabel(card.category)}
            </span>
          </div>
          <h3 className="mt-1 truncate text-base font-semibold text-slate-900 group-hover:text-indigo-700">
            {card.name}
          </h3>
          <p className="truncate text-xs text-slate-500">
            {subtitleParts.length > 0 ? subtitleParts.join(" · ") : card.collectibleDomain}
          </p>
        </div>

        <div className="shrink-0 text-right">
          <div
            className={`text-base font-bold tabular-nums ${
              hasInStock ? "text-slate-900" : "text-slate-400"
            }`}
          >
            {priceDisplay}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {card.retailerCount > 0
              ? `${card.retailerCount} ${card.retailerCount === 1 ? "store" : "stores"} · ${card.inStockOfferCount} in stock`
              : `${card.activeOfferCount} ${card.activeOfferCount === 1 ? "listing" : "listings"}`}
          </div>
        </div>
      </Link>
    );
  }

  return (
    <Link
      to={`/cards/${card.id}`}
      className={`group flex flex-col overflow-hidden rounded-xl border p-4 transition-colors hover:border-indigo-300 hover:shadow-sm ${
        hasInStock
          ? "border-slate-200 bg-white"
          : "border-slate-200/80 bg-slate-50/60"
      }`}
    >
      <div className="mb-3 flex aspect-[4/5] w-full items-center justify-center overflow-hidden rounded-lg bg-slate-50">
        <CardImage
          src={card.imageUrl}
          alt={card.name}
          gameLabel={formatGameLabel(card.game)}
          className={`h-full w-full border-0 ${hasInStock ? "" : "opacity-80"}`}
        />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
          {formatGameLabel(card.game)}
        </span>
        <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
          {formatCategoryLabel(card.category)}
        </span>
      </div>

      <h3 className="mt-2 line-clamp-2 text-sm font-semibold text-slate-900 group-hover:text-indigo-700">
        {card.name}
      </h3>

      <p className="mt-1 line-clamp-1 text-xs text-slate-500">
        {subtitleParts.length > 0 ? subtitleParts.join(" · ") : "Canonical catalog item"}
      </p>

      <div className="mt-auto flex items-baseline justify-between border-t border-slate-100 pt-3">
        <div>
          <span className="block text-[11px] font-medium uppercase tracking-wide text-slate-400">
            {hasInStock ? "From (item)" : "Availability"}
          </span>
          <span
            className={`text-base font-bold tabular-nums ${
              hasInStock ? "text-slate-900" : "text-slate-400"
            }`}
          >
            {priceDisplay}
          </span>
        </div>

        <div className="text-right text-xs text-slate-500">
          {card.retailerCount > 0 ? (
            <span>
              {card.retailerCount} {card.retailerCount === 1 ? "retailer" : "retailers"}
            </span>
          ) : (
            <span>{card.variantCount} {card.variantCount === 1 ? "variant" : "variants"}</span>
          )}
        </div>
      </div>
    </Link>
  );
}
