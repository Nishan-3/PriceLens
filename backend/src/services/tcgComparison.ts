import type { TcgOffer } from "../types/tcgListing.js";

export type TcgMatchDecision = "MATCH" | "NO_MATCH" | "UNCERTAIN";

export type TcgMatchReason =
  | "ACCESSORY_EXCLUDED"
  | "COPY_ATTRIBUTE_MISMATCH"
  | "CATEGORY_MISMATCH"
  | "GAME_MISMATCH"
  | "MISSING_GAME"
  | "SET_MISMATCH"
  | "MISSING_SET"
  | "COLLECTOR_NUMBER_MISMATCH"
  | "MISSING_COLLECTOR_NUMBER"
  | "CARD_NAME_MISMATCH"
  | "MISSING_CARD_NAME"
  | "LANGUAGE_MISMATCH"
  | "MISSING_LANGUAGE"
  | "FINISH_MISMATCH"
  | "MISSING_FINISH"
  | "GRADING_STATE_MISMATCH"
  | "CONDITION_MISMATCH"
  | "UNKNOWN_CONDITION"
  | "GRADING_COMPANY_MISMATCH"
  | "GRADE_MISMATCH"
  | "MISSING_GRADE";

export type TcgExclusionReason =
  | "OUT_OF_STOCK"
  | "UNKNOWN_AVAILABILITY"
  | "UNKNOWN_SHIPPING"
  | "UNKNOWN_CURRENCY"
  | "UNSUPPORTED_CURRENCY"
  | "UNSAFE_TOTAL";

export type RankedTcgOffer = TcgOffer & { totalCents: number };

export interface TcgMatchResult {
  decision: TcgMatchDecision;
  reasons: TcgMatchReason[];
}

export interface TcgComparisonResult {
  matchedOffers: TcgOffer[];
  rejectedOffers: Array<{ offer: TcgOffer; reasons: TcgMatchReason[] }>;
  uncertainOffers: Array<{ offer: TcgOffer; reasons: TcgMatchReason[] }>;
  rankedOffers: RankedTcgOffer[];
  cheapestOffers: RankedTcgOffer[];
  lowestTotalCents: number | null;
  excludedOffers: Array<{ offer: TcgOffer; reasons: TcgExclusionReason[] }>;
}

function norm(value: string | null | undefined): string {
  return value?.trim().toLowerCase().replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ") ?? "";
}

function normCollectorNumber(value: string | null | undefined): string {
  return norm(value).replace(/^#/, "").replace(/^0+(?=\d)/, "");
}

export const GENERIC_ERA_SET_CODES = new Set(["xy", "ex", "dp", "pl", "hgss", "bw", "sm", "swsh", "sv"]);
export const DISTINCT_REPRINT_COLLECTIONS = new Set([
  "the list",
  "mystery booster",
  "mystery booster 2",
  "one piece promotion cards",
  "promotion cards",
  "black star promos",
]);

function normSetDisplay(value: string): string {
  return value
    .replace(/[:\-–—]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isSyntheticCodeSetName(value: string, setCode: string): boolean {
  const cleaned = norm(value);
  return cleaned === setCode || /^[a-z]{1,6}[-]?\d{1,3}(?:-[a-z0-9]+)?\s*-/i.test(cleaned);
}

export function areSetNamesCompatible(setCode: string, leftName: string, rightName: string): boolean {
  if (leftName === rightName) return true;

  // Synthetic bracket labels like "OP17 - OP17-099" or "BT-26 - BT26-050 UR" are code-derived placeholders, not conflicting set names.
  if (isSyntheticCodeSetName(leftName, setCode) || isSyntheticCodeSetName(rightName, setCode)) {
    const leftPrefix = leftName.match(/^([a-z]{2,6}\d{1,3})\s*-/i)?.[1]?.toLowerCase();
    const rightPrefix = rightName.match(/^([a-z]{2,6}\d{1,3})\s*-/i)?.[1]?.toLowerCase();
    if (leftPrefix && leftPrefix !== setCode && !setCode.startsWith(leftPrefix)) return false;
    if (rightPrefix && rightPrefix !== setCode && !setCode.startsWith(rightPrefix)) return false;
    return true;
  }

  // Distinct reprint labels (e.g. MTG "The List" sharing THS/ULG/MH2 setCode with the original set) must never match the original print.
  if (DISTINCT_REPRINT_COLLECTIONS.has(leftName) || DISTINCT_REPRINT_COLLECTIONS.has(rightName)) {
    return false;
  }

  const a = normSetDisplay(leftName);
  const b = normSetDisplay(rightName);
  if (a === b) return true;

  // Generic era codes (e.g. Pokémon "XY", "EX") span dozens of distinct sets and must not override differing set names.
  if (GENERIC_ERA_SET_CODES.has(setCode)) {
    return false;
  }

  // Allow safe phrasing variants (e.g. "Obsidian Flames" vs "SV03: Obsidian Flames" or "Scarlet & Violet" vs "Scarlet & Violet: Base Set")
  // while rejecting distinct sub-products (Commander, Promos, Trainer Kit).
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  const tokensA = new Set(a.split(" "));
  const tokensB = new Set(b.split(" "));
  const shared = [...tokensA].filter(t => tokensB.has(t));
  const extraTokens = [...tokensA, ...tokensB].filter(t => !(tokensA.has(t) && tokensB.has(t)));
  const hasSubsetQualifier = extraTokens.some(t =>
    ["commander", "promos", "promo", "prerelease", "kit", "latias", "latios"].includes(t),
  );
  if (hasSubsetQualifier) return false;

  if (longer.startsWith(`${shorter} `)) {
    const tail = longer.slice(shorter.length).trim();
    if (tail === "base set" || tail === "set") return true;
  }
  if (longer.endsWith(` ${shorter}`) && extraTokens.every(t => t === setCode || /^[a-z0-9]{2,6}$/.test(t))) {
    return true;
  }

  return shared.length >= 2 && shared.length / Math.max(tokensA.size, tokensB.size) >= 0.7;
}

function compareSet(
  left: TcgOffer,
  right: TcgOffer,
  reasons: TcgMatchReason[],
): boolean {
  const leftName = norm(left.setName);
  const rightName = norm(right.setName);
  const leftCode = norm(left.setCode);
  const rightCode = norm(right.setCode);

  if (leftCode && rightCode) {
    if (leftCode !== rightCode) {
      reasons.push("SET_MISMATCH");
      return true;
    }
    if (leftName && rightName && !areSetNamesCompatible(leftCode, leftName, rightName)) {
      reasons.push("SET_MISMATCH");
      return true;
    }
    return false;
  }
  if (leftName && rightName) {
    if (leftName !== rightName) {
      reasons.push("SET_MISMATCH");
      return true;
    }
    return false;
  }
  reasons.push("MISSING_SET");
  return false;
}

export function matchTcgOffers(reference: TcgOffer, candidate: TcgOffer): TcgMatchResult {
  const reasons: TcgMatchReason[] = [];
  let hasMismatch = false;

  if (reference.category === "ACCESSORY" || candidate.category === "ACCESSORY") {
    return { decision: "NO_MATCH", reasons: ["ACCESSORY_EXCLUDED"] };
  }
  if (
    reference.category === "UNKNOWN" ||
    candidate.category === "UNKNOWN" ||
    reference.category !== candidate.category
  ) {
    reasons.push("CATEGORY_MISMATCH");
    hasMismatch = true;
  }

  const attributes = (offer: TcgOffer) => [
    offer.collectibleDomain ?? "TCG", norm(offer.edition), norm(offer.artworkVariant),
    norm(offer.parallelName), norm(offer.serialNumbered), norm(offer.playerName),
    norm(offer.team), norm(offer.league), norm(offer.sport), offer.releaseYear ?? null,
    !!offer.isRookie, !!offer.isAutograph, !!offer.isMemorabilia, !!offer.isPromo,
    offer.packCount ?? null, offer.cardsPerPack ?? null,
  ];
  const other = attributes(candidate);
  if (attributes(reference).some((value, index) => value !== other[index])) {
    reasons.push("COPY_ATTRIBUTE_MISMATCH");
    hasMismatch = true;
  }

  const checkField = (
    left: string,
    right: string,
    missing: TcgMatchReason,
    mismatch: TcgMatchReason,
  ) => {
    if (!left || !right) {
      reasons.push(missing);
    } else if (left !== right) {
      reasons.push(mismatch);
      hasMismatch = true;
    }
  };

  checkField(
    reference.game === "UNKNOWN" ? "" : reference.game,
    candidate.game === "UNKNOWN" ? "" : candidate.game,
    "MISSING_GAME",
    "GAME_MISMATCH",
  );

  if (reference.category === "SEALED" && candidate.category === "SEALED") {
    checkField(norm(reference.title), norm(candidate.title), "MISSING_CARD_NAME", "CARD_NAME_MISMATCH");
    checkField(norm(reference.language), norm(candidate.language), "MISSING_LANGUAGE", "LANGUAGE_MISMATCH");
  } else {
    if (compareSet(reference, candidate, reasons)) {
      hasMismatch = true;
    }
    checkField(
      normCollectorNumber(reference.collectorNumber),
      normCollectorNumber(candidate.collectorNumber),
      "MISSING_COLLECTOR_NUMBER",
      "COLLECTOR_NUMBER_MISMATCH",
    );
    checkField(norm(reference.cardName), norm(candidate.cardName), "MISSING_CARD_NAME", "CARD_NAME_MISMATCH");
    checkField(norm(reference.language), norm(candidate.language), "MISSING_LANGUAGE", "LANGUAGE_MISMATCH");
    checkField(norm(reference.finish), norm(candidate.finish), "MISSING_FINISH", "FINISH_MISMATCH");

    if (reference.isGraded !== candidate.isGraded) {
      reasons.push("GRADING_STATE_MISMATCH");
      hasMismatch = true;
    } else if (reference.isGraded) {
      checkField(
        norm(reference.gradingCompany),
        norm(candidate.gradingCompany),
        "MISSING_GRADE",
        "GRADING_COMPANY_MISMATCH",
      );
      checkField(norm(reference.grade), norm(candidate.grade), "MISSING_GRADE", "GRADE_MISMATCH");
    } else {
      checkField(
        reference.condition === "UNKNOWN" || !reference.condition ? "" : reference.condition,
        candidate.condition === "UNKNOWN" || !candidate.condition ? "" : candidate.condition,
        "UNKNOWN_CONDITION",
        "CONDITION_MISMATCH",
      );
    }
  }

  if (hasMismatch) return { decision: "NO_MATCH", reasons };
  return { decision: reasons.length > 0 ? "UNCERTAIN" : "MATCH", reasons };
}

export function compareTcgOffers(
  reference: TcgOffer,
  candidates: readonly TcgOffer[],
  targetCurrency = "USD",
): TcgComparisonResult {
  const matchedOffers: TcgOffer[] = [];
  const rejectedOffers: Array<{ offer: TcgOffer; reasons: TcgMatchReason[] }> = [];
  const uncertainOffers: Array<{ offer: TcgOffer; reasons: TcgMatchReason[] }> = [];

  for (const candidate of candidates) {
    const { decision, reasons } = matchTcgOffers(reference, candidate);
    const copy = { ...candidate };
    if (decision === "MATCH") matchedOffers.push(copy);
    else if (decision === "NO_MATCH") rejectedOffers.push({ offer: copy, reasons });
    else uncertainOffers.push({ offer: copy, reasons });
  }

  const rankedOffers: RankedTcgOffer[] = [];
  const excludedOffers: Array<{ offer: TcgOffer; reasons: TcgExclusionReason[] }> = [];

  for (const offer of matchedOffers) {
    const reasons: TcgExclusionReason[] = [];
    if (offer.inStock === false) reasons.push("OUT_OF_STOCK");
    if (offer.inStock === null) reasons.push("UNKNOWN_AVAILABILITY");
    if (offer.shippingCents === null) reasons.push("UNKNOWN_SHIPPING");
    if (offer.currency === "UNKNOWN") reasons.push("UNKNOWN_CURRENCY");
    else if (offer.currency !== targetCurrency) reasons.push("UNSUPPORTED_CURRENCY");

    const totalCents = offer.shippingCents === null ? null : offer.priceCents + offer.shippingCents;
    if (totalCents !== null && !Number.isSafeInteger(totalCents)) {
      reasons.push("UNSAFE_TOTAL");
    }

    if (reasons.length > 0 || totalCents === null) {
      excludedOffers.push({ offer: { ...offer }, reasons });
    } else {
      rankedOffers.push({ ...offer, totalCents });
    }
  }

  rankedOffers.sort((a, b) => a.totalCents - b.totalCents);
  // Do not claim a cheapest delivered winner when any in-stock target-currency match lacks shipping.
  const hasUnknownShippingCompetitor = excludedOffers.some(
    ({ reasons }) =>
      reasons.includes("UNKNOWN_SHIPPING") &&
      !reasons.includes("OUT_OF_STOCK") &&
      !reasons.includes("UNKNOWN_AVAILABILITY") &&
      !reasons.includes("UNKNOWN_CURRENCY") &&
      !reasons.includes("UNSUPPORTED_CURRENCY"),
  );
  const lowestTotalCents = hasUnknownShippingCompetitor ? null : (rankedOffers[0]?.totalCents ?? null);
  const cheapestOffers =
    lowestTotalCents === null ? [] : rankedOffers.filter(o => o.totalCents === lowestTotalCents);

  return {
    matchedOffers,
    rejectedOffers,
    uncertainOffers,
    rankedOffers,
    cheapestOffers,
    lowestTotalCents,
    excludedOffers,
  };
}
