import { createHash } from "node:crypto";
import type { CardOfferCandidateRow } from "../repositories/cardRepository.js";
import { buildCanonicalReferenceOffer, buildCardOffersComparison, toTcgOffer, type ComparisonGroupView } from "../services/cardComparisonService.js";
import { matchTcgOffers } from "../services/tcgComparison.js";
import type { RetailerShippingPolicy } from "../services/shippingPolicyService.js";
import { ARTWORK_GAMES, misfit, mixesArtworks, RARITY_NOT_IDENTITY, sameSet, statedArtwork } from "./filing.js";
import { cardSummary, NOT_IDENTITY, type CardIdentity } from "./snapshot.js";

/** What stores were last seen asking for exactly the same thing. History, unless `currentStores` says otherwise. */
export interface RecordedSpread {
  /** Different stores with a recorded price. A store with several listings counts once, at its lowest price. */
  stores: number;
  /** Of these, stores with an in-stock offer checked in the last 24 hours. */
  currentStores: number;
  lowestCents: number;
  highestCents: number;
  spreadCents: number;
  /** The spread as a share of the lowest price. */
  spreadPercent: number;
  /** When the oldest and the newest of these prices were seen. */
  oldestAt: string;
  newestAt: string;
}
export type CatalogGroupView = ComparisonGroupView & { recorded: RecordedSpread | null };

/** Null unless two stores state the same condition or grade: other groups are listed, never compared. */
export function recordedSpread(group: ComparisonGroupView): RecordedSpread | null {
  const c = group.compatibility;
  if (c.isGraded ? !c.gradingCompany || !c.grade : !c.condition || c.condition === "UNKNOWN") return null;
  const best = new Map<string, { cents: number; at: string }>();
  const current = new Set(group.offers.map(o => o.retailer.id));
  for (const o of [...group.offers, ...group.excludedOffers]) {
    const reasons = o.eligibility.exclusionReasons;
    if (!o.itemPriceCents || o.itemPriceCents <= 0 || reasons.some(r => r === "MISSING_FINISH" || r === "MISSING_LANGUAGE" || r.endsWith("_MISMATCH"))) continue;
    const seen = best.get(o.retailer.id);
    const at = o.freshness.observedAt;
    if (!seen || o.itemPriceCents < seen.cents || (o.itemPriceCents === seen.cents && at > seen.at)) best.set(o.retailer.id, { cents: o.itemPriceCents, at });
  }
  if (best.size < 2) return null;
  const cents = [...best.values()].map(b => b.cents);
  const dates = [...best.values()].map(b => b.at).sort();
  const lowestCents = Math.min(...cents);
  const highestCents = Math.max(...cents);
  return {
    stores: best.size, currentStores: current.size, lowestCents, highestCents, spreadCents: highestCents - lowestCents,
    spreadPercent: Number(((100 * (highestCents - lowestCents)) / lowestCents).toFixed(1)), oldestAt: dates[0]!, newestAt: dates.at(-1)!,
  };
}
export const withSpread = (groups: ComparisonGroupView[]): CatalogGroupView[] => groups.map(g => ({ ...g, recorded: recordedSpread(g) }));

/** One statement: offers of every catalog entry of the card, and of the store pages linked to it. */
export const CARD_OFFERS_SQL = `
  WITH wanted AS (
    SELECT l.id, tv.product_id FROM tcg_item_variants tv JOIN listings l ON l.variant_id = tv.variant_id
      WHERE tv.product_id = ANY($1::bigint[]) AND l.is_active AND l.match_status = 'MATCH' AND l.listing_domain = 'TCG'
    UNION ALL SELECT x, NULL FROM unnest($2::bigint[]) x)
  SELECT l.id::text AS "listingId", COALESCE(l.variant_id, 0)::text AS "variantId", w.product_id::text AS "productId", r.id::text AS "retailerId", r.name AS "retailerName", r.slug AS "retailerSlug",
    l.offer_key AS "offerKey", l.external_offer_id AS "externalOfferId", l.title, l.card_name AS "cardName", COALESCE(l.set_code, ti.set_code) AS "setCode", COALESCE(l.set_name, ti.set_name) AS "setName",
    COALESCE(l.collector_number, ti.collector_number) AS "collectorNumber", l.language, l.finish, l.is_graded AS "isGraded", l.card_condition AS "cardCondition", l.grading_company AS "gradingCompany", l.grade,
    l.series, l.edition, l.rarity, l.artwork_variant AS "artworkVariant", l.cert_number AS "certNumber", l.barcode, l.available_quantity AS "availableQuantity",
    COALESCE(l.sport, ti.sport) AS sport, COALESCE(l.league, ti.league) AS league, COALESCE(l.player_name, ti.player_name) AS "playerName", COALESCE(l.team, ti.team) AS team,
    COALESCE(l.release_year, ti.release_year) AS "releaseYear", COALESCE(l.parallel_name, ti.parallel_name) AS "parallelName", COALESCE(l.serial_numbered, ti.serial_numbered) AS "serialNumbered",
    (l.is_rookie OR COALESCE(ti.is_rookie, FALSE)) AS "isRookie", (l.is_autograph OR COALESCE(ti.is_autograph, FALSE)) AS "isAutograph", (l.is_memorabilia OR COALESCE(ti.is_memorabilia, FALSE)) AS "isMemorabilia",
    l.url, COALESCE(l.image_url, pv.image_url) AS "imageUrl", l.latest_price_cents::float8 AS "priceCents", l.latest_shipping_cents::float8 AS "shippingCents", COALESCE(l.latest_currency, 'UNKNOWN') AS currency,
    l.latest_in_stock AS "inStock", l.last_seen_at AS "lastSeenAt", l.last_checked_at AS "lastCheckedAt",
    ti.name AS "ownName", ti.set_code AS "ownSetCode", ti.set_name AS "ownSetName", ti.collector_number AS "ownNumber",
    CASE WHEN sp.retailer_id IS NOT NULL THEN jsonb_build_object('retailerId', r.id::text, 'countryCode', sp.country_code, 'currency', sp.currency, 'policyStatus', sp.policy_status,
      'flatRateCents', sp.flat_rate_cents, 'freeShippingThresholdCents', sp.free_shipping_threshold_cents, 'minimumOrderCents', sp.minimum_order_cents,
      'shippingMethod', sp.shipping_method, 'exceptionsNote', sp.exceptions_note, 'sourceUrl', sp.source_url, 'verifiedAt', sp.verified_at) END AS "shippingPolicy"
  FROM wanted w JOIN listings l ON l.id = w.id JOIN retailers r ON r.id = l.retailer_id AND r.is_active
  LEFT JOIN tcg_items ti ON ti.product_id = w.product_id LEFT JOIN product_variants pv ON pv.id = l.variant_id
  LEFT JOIN retailer_shipping_policies sp ON sp.retailer_id = r.id AND sp.country_code = r.country_code AND sp.currency = l.latest_currency
  WHERE l.is_active AND NOT EXISTS (SELECT 1 FROM retailer_price_placeholders pp
    WHERE pp.retailer_id = l.retailer_id AND pp.currency = l.latest_currency AND pp.price_cents = l.latest_price_cents)
  ORDER BY l.latest_price_cents NULLS LAST, r.name, l.id`;

export type OfferRow = Omit<CardOfferCandidateRow, "lastSeenAt" | "lastCheckedAt" | "observedAt" | "ageSeconds" | "isFresh24h" | "matchStatus" | "shippingPolicy" | "collectibleDomain" | "game" | "productCategory" | "isPromo" | "packCount" | "cardsPerPack"> & {
  productId: string | null; lastSeenAt: Date; lastCheckedAt: Date | null; ownName: string | null; ownSetCode: string | null; ownSetName: string | null; ownNumber: string | null;
  shippingPolicy: RetailerShippingPolicy | null;
};

const lower = (v: string | null | undefined): string => v?.trim().toLowerCase() ?? "";

/** Some shops put the edition where the finish belongs; the finish itself is then only in the title. Same rule in buildCatalogIndex.ts. */
function fullFinish(game: string, finish: string | null, title: string): string | null {
  if (game !== "FLESH_AND_BLOOD" || !finish || !/^(1st edition|unlimited)$/i.test(finish)) return finish;
  return [finish, /(normal|rainbow foil|cold foil)\s*$/i.exec(title)?.[1]].filter(Boolean).join(" ");
}

/**
 * Comparison groups of one card. An offer joins a group only with the same language, finish, condition or grade,
 * edition and artwork. The linker or the ingestion matcher has proved the card itself, so spelling differences
 * of its set or number no longer split a comparison.
 */
export function comparableOffers(card: CardIdentity, promo: boolean, rows: readonly OfferRow[], now = Date.now()): ComparisonGroupView[] {
  const summary = cardSummary(card);
  const variants = new Map<string, string>();
  const stated = new Map<string, { title: string; language: string | null }>();
  const candidates: CardOfferCandidateRow[] = [];
  const sealed = card.category === "SEALED";
  // Where the number settles the printing, "Borderless" in one title and nothing in the other mean the same card.
  const artworkOpen = ARTWORK_GAMES.includes(card.game);
  const mixed = !sealed && mixesArtworks(card.game, card.number, rows);
  const rarityMatters = !RARITY_NOT_IDENTITY.includes(card.game);
  for (const { productId, ownName, ownSetCode, ownSetName, ownNumber, lastSeenAt, lastCheckedAt, ...row } of rows) {
    const observed = lastCheckedAt ?? lastSeenAt;
    const age = Math.max(0, Math.round((now - observed.getTime()) / 1000));
    const base: CardOfferCandidateRow = {
      ...row, collectibleDomain: card.domain as CardOfferCandidateRow["collectibleDomain"], game: card.game, productCategory: card.category as CardOfferCandidateRow["productCategory"],
      isPromo: promo, packCount: null, cardsPerPack: null, matchStatus: "MATCH", lastSeenAt: lastSeenAt.toISOString(), lastCheckedAt: lastCheckedAt?.toISOString() ?? null,
      observedAt: observed.toISOString(), ageSeconds: age, isFresh24h: lastCheckedAt !== null && lastCheckedAt.getTime() <= now && now - lastCheckedAt.getTime() <= 86_400_000,
    };
    if (productId !== null && !sealed) {
      // Filed under this card by ingestion: withheld when it is another printing. Usually the build already moved it.
      const own = cardSummary({ ...card, name: ownName!, setCode: ownSetCode, setName: ownSetName, number: ownNumber });
      const { reasons } = matchTcgOffers(buildCanonicalReferenceOffer(own, base), toTcgOffer(sameSet({ setName: ownSetName, setCode: ownSetCode }, base.setName) ? { ...base, setName: ownSetName, setCode: ownSetCode ?? base.setCode } : base));
      if (reasons.some(r => !NOT_IDENTITY.has(r))) continue;
      if (misfit({ game: card.game, name: ownName!, setName: ownSetName, setCode: ownSetCode, rarity: card.rarity, edition: card.edition, artwork: card.artwork },
        { title: row.title, setName: row.setName, finish: row.finish, edition: row.edition, rarity: row.rarity, artwork: row.artworkVariant })) continue;
    }
    const language = row.language ?? "English";
    const finish = sealed ? null : fullFinish(card.game, row.finish, row.title);
    const printing = `${lower(language)}|${lower(finish)}`;
    // One id per language and finish. Linked store pages have no variant of their own, so theirs is derived from the printing.
    if (!variants.has(printing)) {
      const free = row.variantId !== "0" && ![...variants.values()].includes(row.variantId);
      variants.set(printing, free ? row.variantId : `-${createHash("sha256").update(printing).digest().readUInt32BE(0)}`);
    }
    stated.set(row.listingId, { title: row.title, language: row.language });
    candidates.push({
      ...base, variantId: variants.get(printing)!, language, finish, ...(sealed ? { title: card.name } : {}),
      cardName: card.name, setCode: card.setCode, setName: card.setName, collectorNumber: card.number,
      edition: row.edition ?? card.edition, artworkVariant: mixed ? statedArtwork(row) : artworkOpen ? row.artworkVariant ?? card.artwork : card.artwork, rarity: rarityMatters ? (row.rarity ?? (productId === null ? null : card.rarity)) : card.rarity,
    });
  }
  const query = { market: "ALL" as const, includeIneligible: true, includeUnavailable: true };
  const { groups } = buildCardOffersComparison(summary, candidates, query as Parameters<typeof buildCardOffersComparison>[2]);
  // The page shows what the store wrote; a language it did not state stays empty.
  const restore = <T extends { listingId: string }>(o: T): T => ({ ...o, ...stated.get(o.listingId)! });
  return groups.map(g => ({ ...g, offers: g.offers.map(restore), deliveredOffers: g.deliveredOffers.map(restore), excludedOffers: g.excludedOffers.map(restore) }));
}
