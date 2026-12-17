import type { CollectibleDomain, ProductCategory } from "../types/api";

const GAME_LABELS: Record<string, string> = {
  POKEMON: "Pokémon",
  MTG: "Magic: The Gathering",
  LORCANA: "Disney Lorcana",
  ONE_PIECE: "One Piece",
  YUGIOH: "Yu-Gi-Oh!",
  DIGIMON: "Digimon",
  FLESH_AND_BLOOD: "Flesh and Blood",
  STAR_WARS_UNLIMITED: "Star Wars: Unlimited",
  DRAGON_BALL_SUPER: "Dragon Ball Super",
  DRAGON_BALL_FUSION_WORLD: "Dragon Ball Fusion World",
  WEISS_SCHWARZ: "Weiss Schwarz",
  CARDFIGHT_VANGUARD: "Cardfight!! Vanguard",
  SHADOWVERSE_EVOLVE: "Shadowverse: Evolve",
  UNION_ARENA: "Union Arena",
  GRAND_ARCHIVE: "Grand Archive",
  FINAL_FANTASY_TCG: "Final Fantasy TCG",
  ANIME_CARDS: "Anime Cards",
  COMIC_CARDS: "Comic Cards",
  ENTERTAINMENT_CARDS: "Entertainment Cards",
};

const DOMAIN_LABELS: Record<CollectibleDomain, string> = {
  TCG: "Trading Card Games",
  SPORTS: "Sports Cards",
  NON_SPORTS: "Non-Sports",
};

const CATEGORY_LABELS: Record<ProductCategory, string> = {
  SINGLE: "Single Card",
  SEALED: "Sealed Product",
};

export function formatCents(cents: number | null | undefined, currency = "USD"): string {
  if (cents === null || cents === undefined) return "—";
  const amount = cents / 100;
  if (!currency || currency === "UNKNOWN") {
    return `${amount.toFixed(2)}`;
  }
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function formatGameLabel(game: string): string {
  if (GAME_LABELS[game]) return GAME_LABELS[game];
  return game
    .toLowerCase()
    .split("_")
    .map(w => (w ? w[0]!.toUpperCase() + w.slice(1) : ""))
    .join(" ");
}

export function formatDomainLabel(domain: CollectibleDomain): string {
  return DOMAIN_LABELS[domain] ?? domain;
}

export function formatCategoryLabel(category: ProductCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "Unknown";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatAgeFromSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds}s ago`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function formatExclusionReason(reason: string): string {
  return reason
    .toLowerCase()
    .split("_")
    .map(w => (w ? w[0]!.toUpperCase() + w.slice(1) : ""))
    .join(" ");
}
