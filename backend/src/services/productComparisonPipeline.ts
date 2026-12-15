import type { ProductListing } from "../types/productListing.js";
import { compareListings, type ComparisonResult } from "./priceComparison.js";
import { matchProducts, type ProductMatchReason } from "./productMatcher.js";

interface ListingWithReasons {
  listing: ProductListing;
  reasons: ProductMatchReason[];
}

export interface ProductComparisonResult extends ComparisonResult {
  matchedListings: ProductListing[];
  rejectedListings: ListingWithReasons[];
  uncertainListings: ListingWithReasons[];
}

export function compareProductListings(
  reference: ProductListing,
  candidates: readonly ProductListing[],
): ProductComparisonResult {
  const matchedListings: ProductListing[] = [];
  const rejectedListings: ListingWithReasons[] = [];
  const uncertainListings: ListingWithReasons[] = [];

  for (const candidate of candidates) {
    const { decision, reasons } = matchProducts(reference, candidate);
    const listing = { ...candidate };
    switch (decision) {
      case "MATCH":
        matchedListings.push(listing);
        break;
      case "NO_MATCH":
        rejectedListings.push({ listing, reasons });
        break;
      case "UNCERTAIN":
        uncertainListings.push({ listing, reasons });
        break;
    }
  }

  return {
    matchedListings,
    rejectedListings,
    uncertainListings,
    ...compareListings(matchedListings),
  };
}
