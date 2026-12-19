import type { Offer } from "../api/types";
import { formatCents } from "./money";

export type ShippingKind = "exact" | "estimate" | "unknown" | "unsupported" | "minimum";

export interface ShippingDescription {
  kind: ShippingKind;
  /** Short cell text, e.g. "+$4.99 shipping", "Est. +$4.99", "Shipping not listed". */
  label: string;
  /** Longer explanation for a tooltip or footnote. */
  detail: string;
  /** Delivered total text: exact or explicitly estimated; null when unknown. */
  totalLabel: string | null;
}

/**
 * Shipping copy for one offer. Unknown shipping is never rendered as $0 or free:
 * "Free shipping" only appears for an EXACT basis with shippingCents === 0.
 */
export function describeShipping(o: Offer): ShippingDescription {
  switch (o.shippingBasis) {
    case "EXACT": {
      const ship = formatCents(o.shippingCents, o.currency);
      const total = formatCents(o.deliveredPriceCents, o.currency);
      if (ship === null || o.shippingStatus !== "KNOWN") return unknown();
      return {
        kind: "exact",
        label: o.shippingCents === 0 ? "Free shipping" : `+${ship} shipping`,
        detail: "Shipping from the retailer's published policy for US delivery.",
        totalLabel: total ? `${total} delivered` : null,
      };
    }
    case "ESTIMATED": {
      const ship = formatCents(o.estimatedShippingCents, o.currency);
      const total = formatCents(o.estimatedDeliveredPriceCents, o.currency);
      if (ship === null) return unknown();
      return {
        kind: "estimate",
        label: `Est. +${ship} shipping`,
        detail: "Estimated from the retailer's shipping policy. Checkout determines the final amount.",
        totalLabel: total ? `Est. ${total} delivered` : null,
      };
    }
    case "UNSUPPORTED":
      return {
        kind: "unsupported",
        label: "Shipping not calculated",
        detail: "PriceLens cannot calculate shipping for this retailer and destination. See the retailer's checkout.",
        totalLabel: null,
      };
    case "MINIMUM_NOT_MET":
      return {
        kind: "minimum",
        label: "Below order minimum",
        detail: "This item alone is below the retailer's minimum order, so shipping can't be calculated for it.",
        totalLabel: null,
      };
    case "UNKNOWN":
    default:
      return unknown();
  }
}

function unknown(): ShippingDescription {
  return {
    kind: "unknown",
    label: "Shipping not listed",
    detail: "The retailer's shipping cost is not known. It is added at checkout.",
    totalLabel: null,
  };
}

export interface DeliveredCell {
  /** Delivered amount text, or null when it can't be stated. */
  value: string | null;
  note: string;
}

/** Delivered column: exact totals, explicitly labelled estimates, otherwise nothing. */
export function deliveredCell(o: Offer): DeliveredCell {
  if (o.shippingBasis === "EXACT" && o.shippingStatus === "KNOWN") {
    const total = formatCents(o.deliveredPriceCents, o.currency);
    if (total) return { value: total, note: "Before tax" };
  }
  if (o.shippingBasis === "ESTIMATED") {
    const total = formatCents(o.estimatedDeliveredPriceCents, o.currency);
    if (total) return { value: `Est. ${total}`, note: "Estimate, before tax" };
  }
  return { value: null, note: "Needs exact shipping" };
}

/** Short qualifier shown under the shipping amount. */
export function shippingNote(kind: ShippingKind): string {
  switch (kind) {
    case "exact":
      return "Exact, store policy";
    case "estimate":
      return "Estimate";
    default:
      return "See retailer";
  }
}
