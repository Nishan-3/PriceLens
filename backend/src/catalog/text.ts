/**
 * Search text normalization for the local catalog index.
 * `normalizeSearchText` and the SQL in NORMALIZE_SQL must stay identical: the index is built with
 * the SQL version and queries are normalized with the TypeScript one (testCatalogIndex.ts compares them).
 */
const PUNCTUATION = /[-_.,:;!?()[\]{}"&+*|~@#$%^=<>\\‐‑‒–—•·★☆“”]+/g;

export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(PUNCTUATION, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Body of catalog_norm(text) in the index database. */
export const NORMALIZE_FUNCTION_SQL = String.raw`
CREATE OR REPLACE FUNCTION catalog_norm(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  SELECT btrim(regexp_replace(regexp_replace(regexp_replace(lower(
    regexp_replace(normalize(value, NFKD), '[\u0300-\u036f]', '', 'g')),
    '[''’‘${"`"}]', '', 'g'),
    '[-_.,:;!?()\[\]{}"&+*|~@#$%^=<>\\‐‑‒–—•·★☆“”]+', ' ', 'g'),
    '\s+', ' ', 'g'))
$fn$;`;

/** Escapes LIKE wildcards; normalized text cannot contain % or _, so this is defence in depth. */
export function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, ch => `\\${ch}`);
}

/** Game names people type next to a card name ("pokemon charizard"). Matched as whole phrases. */
const GAME_ALIASES: readonly (readonly [string, string])[] = [
  ["magic the gathering", "MTG"],
  ["mtg", "MTG"],
  ["pokemon", "POKEMON"],
  ["yu gi oh", "YUGIOH"],
  ["yugioh", "YUGIOH"],
  ["one piece", "ONE_PIECE"],
  ["flesh and blood", "FLESH_AND_BLOOD"],
  ["star wars unlimited", "STAR_WARS_UNLIMITED"],
  ["lorcana", "LORCANA"],
  ["digimon", "DIGIMON"],
  ["riftbound", "RIFTBOUND"],
];

/** Splits a normalized query into an optional game and the remaining words. */
export function splitGameAlias(normalized: string): { game: string | null; rest: string } {
  const padded = ` ${normalized} `;
  for (const [alias, game] of GAME_ALIASES) {
    const at = padded.indexOf(` ${alias} `);
    if (at < 0) continue;
    const rest = `${padded.slice(0, at)} ${padded.slice(at + alias.length + 1)}`.replace(/\s+/g, " ").trim();
    return { game, rest };
  }
  return { game: null, rest: normalized };
}

/** Obvious non-card merchandise that the classifier left without a game. Applied to UNKNOWN games only. */
export const NON_CARD_TITLE = String.raw`\m(paint|paints|sleeves|playmat|play mat|deck box|toploaders?|binder|dice|miniatures?|t-shirt|hoodie|plush|funko|jigsaw|board game)\M`;
/** Paid slots in a live pack opening, not a card or a sealed product. Must not match "Fast Break" or "BREAK" cards. */
export const BREAK_SLOT_TITLE = String.raw`\m(case|box) (random team )?break\M|\mbox (foot|base|basket)ball break\M|\mbreak #0\d{3,}|\mpick your team\M`;
