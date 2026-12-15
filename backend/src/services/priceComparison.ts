import type { ProductListing } from "../types/productListing.js";

export type ExclusionReason =
  | "OUT_OF_STOCK"
  | "UNKNOWN_AVAILABILITY"
  | "UNKNOWN_SHIPPING"
  | "UNSUPPORTED_CURRENCY"
  | "NON_NEW_CONDITION"
  | "UNSAFE_TOTAL";

export type RankedListing = ProductListing & { totalCents: number };

export interface ExcludedListing {
  listing: ProductListing;
  reasons: ExclusionReason[];
}

export interface ComparisonResult {
  rankedListings: RankedListing[];
  cheapestListings: RankedListing[];
  lowestTotalCents: number | null;
  excludedListings: ExcludedListing[];
}

/**
 * Compare validated listings for one exact variant. Report every applicable
 * reason in the order below. Unknown shipping leaves no total to check.
 */
export function compareListings(listings: ProductListing[]): ComparisonResult {
  const rankedListings: RankedListing[] = [];
  const excludedListings: ExcludedListing[] = [];

  for (const listing of listings) {
    const reasons: ExclusionReason[] = [];
    if (listing.inStock === false) reasons.push("OUT_OF_STOCK");
    if (listing.inStock === null) reasons.push("UNKNOWN_AVAILABILITY");
    if (listing.shippingCents === null) reasons.push("UNKNOWN_SHIPPING");
    if (listing.currency !== "USD") reasons.push("UNSUPPORTED_CURRENCY");
    if (listing.condition !== "NEW") reasons.push("NON_NEW_CONDITION");

    const totalCents = listing.shippingCents === null
      ? null
      : listing.priceCents + listing.shippingCents;
    if (totalCents !== null && !Number.isSafeInteger(totalCents)) {
      reasons.push("UNSAFE_TOTAL");
    }

    if (reasons.length > 0 || totalCents === null) {
      excludedListings.push({ listing: { ...listing }, reasons });
    } else {
      rankedListings.push({ ...listing, totalCents });
    }
  }

  // Stable sorting preserves input order when the comparator returns zero.
  rankedListings.sort((a, b) => a.totalCents - b.totalCents);
  const lowestTotalCents = rankedListings[0]?.totalCents ?? null;
  const cheapestListings = rankedListings.filter(
    (listing) => listing.totalCents === lowestTotalCents,
  );

  return { rankedListings, cheapestListings, lowestTotalCents, excludedListings };
}
