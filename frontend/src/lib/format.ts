const GAME_LABELS: Record<string, string> = {
  MTG: "Magic: The Gathering",
  HOLOLIVE_OCG: "hololive OCG",
  NEOPETS_BATTLEDOME: "Neopets Battledome",
  MY_LITTLE_PONY_TCG: "My Little Pony TCG",
  HAIKYU_VOBACA_BREAK: "Haikyu Vobaca Break",
  POKEMON: "Pokémon",
  YUGIOH: "Yu-Gi-Oh!",
  LORCANA: "Disney Lorcana",
  ONE_PIECE: "One Piece",
  FLESH_AND_BLOOD: "Flesh and Blood",
  STAR_WARS_UNLIMITED: "Star Wars: Unlimited",
  DRAGON_BALL_SUPER: "Dragon Ball Super",
  DRAGON_BALL_FUSION_WORLD: "Dragon Ball Fusion World",
  WEISS_SCHWARZ: "Weiß Schwarz",
  SHADOWVERSE_EVOLVE: "Shadowverse: Evolve",
  DIGIMON: "Digimon",
  GUNDAM: "Gundam",
  RIFTBOUND: "Riftbound",
};

/** Human label for a canonical game code; unknown codes are title-cased, never dropped. */
export function gameLabel(code: string | null | undefined): string {
  if (!code) return "Unknown game";
  return (
    GAME_LABELS[code] ??
    code
      .toLowerCase()
      .split("_")
      .map(w => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ")
  );
}

export const DOMAIN_LABELS: Record<string, string> = {
  TCG: "TCG",
  SPORTS: "Sports",
  NON_SPORTS: "Non-Sports",
};

export const CONDITION_LABELS: Record<string, string> = {
  NM: "Near Mint",
  LP: "Lightly Played",
  MP: "Moderately Played",
  HP: "Heavily Played",
  DMG: "Damaged",
  SEALED: "Sealed",
  UNKNOWN: "Unknown condition",
};

export function conditionLabel(code: string | null | undefined): string {
  if (!code) return "Condition not stated";
  return CONDITION_LABELS[code] ?? code;
}

const integer = new Intl.NumberFormat("en-US");
export function formatCount(n: number): string {
  return integer.format(n);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** "checked 3 h ago" style relative age; returns null for missing/invalid timestamps. */
export function formatAge(iso: string | null | undefined, now: number = Date.now()): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const seconds = Math.max(0, Math.round((now - t) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
const dateOnly = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function formatDateTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : dateTime.format(t);
}

const hourOnly = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dayHour = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric" });

export function formatShortDate(ms: number): string {
  return dateOnly.format(ms);
}

/** Axis label whose precision matches the visible span (times for < 1 day, dates otherwise). */
export function formatAxisTime(ms: number, spanMs: number): string {
  if (spanMs < 86_400_000) return hourOnly.format(ms);
  if (spanMs < 4 * 86_400_000) return dayHour.format(ms);
  return dateOnly.format(ms);
}

/** Only http(s) URLs are ever rendered as outbound links. */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
