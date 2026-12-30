import { areSetNamesCompatible } from "../services/tcgComparison.js";

/**
 * Checks a listing that ingestion filed under a catalog card. A listing that states a different printing, or that
 * leaves open which of several printings it is, does not belong on that card's page: it is quarantined, which means
 * it stays searchable as that store's own item and is compared with nothing.
 *
 * Used by the index build and, for listings that changed since, by the product page.
 */
export interface FiledCard {
  game: string;
  name: string;
  setName: string | null;
  setCode: string | null;
  rarity: string | null;
  edition: string | null;
  artwork: string | null;
}
export interface FiledListing {
  title: string;
  setName: string | null;
  finish: string | null;
  edition: string | null;
  rarity: string | null;
  artwork: string | null;
}
export type Misfit = "SET" | "SPECIAL_PRINTING" | "RARITY" | "ARTWORK" | "FINISH" | "EDITION_NOT_STATED";

/** Printings that share their number with the ordinary card and are told apart only by these words. */
const SPECIAL: [string, string][] = [
  ["prerelease", "pre-?release"], ["promo pack", "promo pack"], ["staff", "staff"], ["stamped", "stamped"], ["winner", "winner"], ["finalist", "finalist"],
  ["participant", "participant"], ["champion", "champion"], ["top", "top (?:4|8|16|32|64)"], ["judge", "judge"], ["demo", "demo deck"], ["revision pack", "revision pack"],
  ["prize pack", "prize pack"], ["anniversary", "anniversary"], ["buy a box", "buy-a-box"], ["oversize", "oversized?"], ["galaxy foil", "galaxy foil"], ["game day", "game day"],
];
const specials = SPECIAL.map(([name, source]) => [name, new RegExp(`\\b${source}\\b`, "i")] as const);
/** The same words for PostgreSQL, to read only listings worth checking. */
const SPECIAL_TITLE = String.raw`\m(${SPECIAL.map(([, source]) => source).join("|")})\M`;

/** Games whose promotional sets reuse the number of the ordinary card. */
const SET_REUSES_NUMBER = new Set(["DRAGON_BALL_SUPER", "DRAGON_BALL_FUSION_WORLD", "ONE_PIECE", "DIGIMON", "MTG"]);
const EVENT_SET_NAME = /\b(pre-?release|promos?|promotion|tournament cards|demo deck)\b/i;

/** Games that print one number with several artworks, so the number does not settle the artwork. */
export const ARTWORK_GAMES = ["YUGIOH", "ONE_PIECE", "DIGIMON", "DRAGON_BALL_FUSION_WORLD", "DRAGON_BALL_SUPER", "FLESH_AND_BLOOD"];
const artworkGames = new Set(ARTWORK_GAMES);
/** Games where the number settles the printing, so a differently worded rarity does not split a comparison. */
export const RARITY_NOT_IDENTITY = ["POKEMON", "MTG", "LORCANA", "FLESH_AND_BLOOD", "RIFTBOUND", "STAR_WARS_UNLIMITED"];
const ARTWORK: [string, RegExp][] = [
  ["alternate", /\b(?:alternate|alternative|alt)[ -]art\b/i], ["extended", /\bextended[ -]art\b/i], ["full", /\bfull[ -]art\b/i], ["parallel", /\bparallel\b/i], ["manga", /\bmanga\b/i],
  ["showcase", /\bshowcase\b/i], ["borderless", /\bborderless\b/i], ["sp", /(?:^|[([ ])SP(?:$|[)\] ])/], ["tr", /(?:^|[([])TR(?:$|[)\]])/],
];
const ARTWORK_TITLE = String.raw`(\m(alternate|alternative|alt|extended|full)[ -]art\M|\m(parallel|manga|showcase|borderless)\M|[(\[](sp|tr)[)\]])`;
/** Every artwork named in these texts, as one comparable key; empty for the ordinary printing. */
export function artworkKey(...texts: (string | null)[]): string {
  return ARTWORK.filter(([, pattern]) => texts.some(t => t !== null && pattern.test(t))).map(([name]) => name).join("+");
}

type NamedArtwork = { title: string; artworkVariant: string | null };
/**
 * One store listing a card both with and without an artwork name sells two printings under one number, so the number
 * does not settle the artwork and offers with and without that name must not be compared. The same holds when a few
 * stores name an artwork without printing the number, against three times as many that name none.
 */
export function mixesArtworks(game: string, number: string | null, offers: readonly (NamedArtwork & { retailerId: string })[]): boolean {
  if (artworkGames.has(game)) return false; // these games always compare by artwork
  const naming = new Set<string>();
  const silent = new Set<string>();
  let unproven = false;
  const digits = number?.split("/")[0]!.replace(/^0+/, "").replace(/[^A-Za-z0-9]/g, "");
  const printed = digits ? new RegExp(`(?:^|[^A-Za-z0-9])0*${digits}(?:[^A-Za-z0-9]|$)`, "i") : null;
  for (const o of offers) {
    const named = artworkKey(o.title, o.artworkVariant) !== "";
    (named ? naming : silent).add(o.retailerId);
    if (named && !printed?.test(o.title)) unproven = true;
  }
  return [...naming].some(r => silent.has(r)) || (unproven && silent.size >= 3 * naming.size);
}
/** The artwork this offer itself names, for display. */
export const statedArtwork = (o: NamedArtwork): string | null =>
  artworkKey(o.title, o.artworkVariant).split("+").filter(Boolean).map(k => k[0]!.toUpperCase() + k.slice(1) + (/^(alternate|extended|full)$/.test(k) ? " Art" : "")).join(", ") || null;

const same = (a: string | null, b: string | null): boolean => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
const EDITION = /\b(1st|first) ed|\bunlimited\b|\bshadowless\b/i;

/** Flesh and Blood lists each finish as its own card and writes it last; without it the card is the plain one. */
export function namedFinish(name: string): string {
  return /(rainbow foil|cold foil)\s*$/i.exec(name)?.[1]?.toLowerCase() ?? "normal";
}
export function statedFinish(title: string, finish: string | null): string | null {
  const own = finish && !/^(1st edition|unlimited)$/i.test(finish) ? finish.toLowerCase() : /(normal|rainbow foil|cold foil)\s*$/i.exec(title)?.[1]?.toLowerCase() ?? null;
  return own === "non-foil" ? "normal" : own;
}

/** Why a listing does not belong to the card it was filed under, or null when it does. */
export function misfit(card: FiledCard, listing: FiledListing): Misfit | null {
  if (!sameSet(card, listing.setName)) return "SET";
  const about = [card.name, card.setName, card.artwork, card.rarity].filter(Boolean).join(" ");
  if (specials.some(([, pattern]) => pattern.test(listing.title) && !pattern.test(about))) return "SPECIAL_PRINTING";
  if (SET_REUSES_NUMBER.has(card.game) && EVENT_SET_NAME.test(card.setName ?? "") && !EVENT_SET_NAME.test(listing.title)) return "SPECIAL_PRINTING";
  if (card.game === "YUGIOH" && card.rarity && !same(listing.rarity, card.rarity) && (listing.rarity || !listing.title.toLowerCase().includes(card.rarity.toLowerCase()))) return "RARITY";
  if (artworkGames.has(card.game) && artworkKey(listing.title, listing.artwork) !== artworkKey(card.name, card.artwork)) return "ARTWORK";
  if (card.game === "FLESH_AND_BLOOD" && statedFinish(listing.title, listing.finish) !== namedFinish(card.name)) return "FINISH";
  // "Unlimited" is printed on neither of the two unlimited Base Set printings, so Shadowless has to be named.
  if (card.game === "POKEMON" && /shadowless/i.test(card.setName ?? "") && !/shadowless/i.test(`${listing.title} ${listing.setName ?? ""} ${listing.edition ?? ""}`)) return "EDITION_NOT_STATED";
  if (card.game === "POKEMON" && EDITION.test(`${card.setName ?? ""} ${card.edition ?? ""}`) && !EDITION.test(`${listing.title} ${listing.edition ?? ""} ${listing.finish ?? ""}`)) return "EDITION_NOT_STATED";
  return null;
}
/** One set under two names; the number is the same in both. */
const setKey = (s: string): string => clean(s).replace(/^(?:universes beyond|mega evolution): /, "").replace("school of mages mystical archive", "mystical archive").replace(/^sld$/, "secret lair drop series");
export function sameSet(card: Pick<FiledCard, "setName" | "setCode">, setName: string | null): boolean {
  if (!setName || !card.setName || setKey(setName) === setKey(card.setName)) return true;
  return Boolean(card.setCode) && areSetNamesCompatible(clean(card.setCode!), clean(setName), clean(card.setName));
}
const clean = (s: string): string => s.trim().toLowerCase().replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ");

/**
 * The catalog copied a card's artwork from the first listing it saw, which can be the odd one out. What most stores
 * mean by the card decides instead; a tie keeps the catalog's word.
 */
export function settledArtwork(card: FiledCard, listings: readonly (FiledListing & { retailerId: string })[]): string | null {
  const stores = new Map<string, Set<string>>();
  const wording = new Map<string, string | null>();
  for (const l of listings) {
    const key = artworkKey(l.title, l.artwork);
    stores.set(key, (stores.get(key) ?? new Set()).add(l.retailerId));
    if (!wording.get(key)) wording.set(key, l.artwork);
  }
  const current = artworkKey(card.name, card.artwork);
  const most = Math.max(0, ...[...stores.values()].map(s => s.size));
  if ((stores.get(current)?.size ?? 0) === most) return card.artwork;
  const key = [...stores].filter(([, s]) => s.size === most).map(([k]) => k).sort()[0]!;
  const artwork = key === artworkKey(card.name) ? null : wording.get(key) ?? null;
  return artworkKey(card.name, artwork) === key ? artwork : card.artwork;
}

export interface Suspect extends FiledListing { id: string; cardId: string; retailerId: string; active: boolean }

/** Decides every listing of the given cards: which artwork each card has, and which listings do not belong to it. */
export function judge(cards: ReadonlyMap<string, FiledCard>, listings: readonly Suspect[]): { corrected: [string, string | null][]; held: [string, Misfit][] } {
  const byCard = new Map<string, Suspect[]>();
  for (const l of listings) {
    const list = byCard.get(l.cardId);
    if (list) list.push(l);
    else byCard.set(l.cardId, [l]);
  }
  const corrected: [string, string | null][] = [];
  const held: [string, Misfit][] = [];
  for (const [id, list] of byCard) {
    let card = cards.get(id)!;
    const artwork = settledArtwork(card, list.filter(l => l.active && [null, "ARTWORK"].includes(misfit(card, l))));
    if (artwork !== card.artwork) {
      card = { ...card, artwork };
      corrected.push([id, artwork]);
    }
    for (const l of list) {
      const why = misfit(card, l);
      if (why) held.push([l.id, why]);
    }
  }
  return { corrected, held };
}

/**
 * SQL that finds the listings worth judging. `l` and `c` are the aliases of the listing and its card. For games with open artworks every listing of a card is needed once one of them names an artwork.
 */
export const suspectSql = (l: string, c: string, artCards: string): string => `(${artCards} OR lower(${l}.set_name) <> lower(${c}.set_name) OR ${l}.title ~* '${SPECIAL_TITLE}'
  OR (${l}.game NOT IN ('POKEMON', 'YUGIOH') AND ${c}.set_name ~* '(pre-?release|promo|tournament|demo)') OR (${l}.game = 'YUGIOH' AND lower(${l}.rarity) IS DISTINCT FROM lower(${c}.rarity))
  OR ${l}.game = 'FLESH_AND_BLOOD' OR (${l}.game = 'POKEMON' AND concat_ws(' ', ${c}.set_name, ${c}.edition) ~* '(1st|first) ed|unlimited|shadowless'))`;
export const namesArtworkSql = (l: string, c: string, art: string): string =>
  `(${l}.game IN (${ARTWORK_GAMES.map(g => `'${g}'`).join(", ")}) AND (${l}.${art} IS NOT NULL OR ${c}.${art} IS NOT NULL OR ${l}.title ~* '${ARTWORK_TITLE}'))`;
