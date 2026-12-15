import type { ProductListing } from "../types/productListing.js";

export type ProductMatchDecision = "MATCH" | "NO_MATCH" | "UNCERTAIN";

type Mismatch = "BRAND_MISMATCH" | "MODEL_MISMATCH" | "COLOR_MISMATCH" | "CONDITION_MISMATCH";
type Missing = "MISSING_BRAND" | "MISSING_MODEL" | "MISSING_COLOR" | "UNKNOWN_CONDITION";
export type ProductMatchReason = Mismatch | Missing;

export interface ProductMatchResult {
  decision: ProductMatchDecision;
  reasons: ProductMatchReason[];
}

export interface NormalizedProductIdentity {
  normalizedBrand: string;
  normalizedModel: string;
}

export function normalizeText(value: string | null): string {
  return value?.trim().toLowerCase().replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ") ?? "";
}

export function normalizeModel(value: string | null, sony: boolean): string {
  const model = normalizeText(value);
  if (/^[ -]*$/.test(model)) return "";
  // Only fold separators at recognized Sony token boundaries. Keep the full suffix.
  return sony ? model.replace(/^wh[ -]?1000[ -]?xm(\d)(\/[a-z0-9]+)?$/, "wh1000xm$1$2") : model;
}

export function normalizeProductIdentity(
  brand: string | null,
  model: string | null,
): NormalizedProductIdentity {
  const normalizedBrand = normalizeText(brand);
  return {
    normalizedBrand,
    normalizedModel: normalizeModel(model, normalizedBrand === "sony"),
  };
}

export function matchProducts(
  reference: ProductListing,
  candidate: ProductListing,
): ProductMatchResult {
  const reasons: ProductMatchReason[] = [];
  let hasMismatch = false;

  function compare(left: string, right: string, missing: Missing, mismatch: Mismatch) {
    if (!left || !right) {
      reasons.push(missing);
    } else if (left !== right) {
      reasons.push(mismatch);
      hasMismatch = true;
    }
  }

  // Check every field in a stable order, even after a definite mismatch.
  const leftBrand = normalizeText(reference.brand);
  const rightBrand = normalizeText(candidate.brand);
  const sony = leftBrand === "sony" && rightBrand === "sony";
  compare(leftBrand, rightBrand, "MISSING_BRAND", "BRAND_MISMATCH");
  compare(normalizeModel(reference.model, sony), normalizeModel(candidate.model, sony),
    "MISSING_MODEL", "MODEL_MISMATCH");
  compare(normalizeText(reference.color), normalizeText(candidate.color), "MISSING_COLOR", "COLOR_MISMATCH");
  compare(
    reference.condition === "UNKNOWN" ? "" : reference.condition,
    candidate.condition === "UNKNOWN" ? "" : candidate.condition,
    "UNKNOWN_CONDITION",
    "CONDITION_MISMATCH",
  );

  if (hasMismatch) return { decision: "NO_MATCH", reasons };
  return { decision: reasons.length ? "UNCERTAIN" : "MATCH", reasons };
}
