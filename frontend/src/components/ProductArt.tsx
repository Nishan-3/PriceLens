import type { CatalogItem } from "../api/types";
import { displayTitle } from "../lib/title";
import styles from "./ProductArt.module.css";

/** Two colours per game: a deep ground and a bright second lens. Ours, not the publishers'. */
const PALETTES: Record<string, readonly [string, string]> = {
  POKEMON: ["#c2410c", "#ffd043"], MTG: ["#46306e", "#f0a35c"], YUGIOH: ["#74450f", "#ffd27a"], ONE_PIECE: ["#a3231c", "#7fd0f0"], LORCANA: ["#37358a", "#e0b8ff"],
  HAIKYU: ["#1b3c86", "#ff9a4d"], NEOPETS: ["#0a6b4a", "#ffdc5c"], MY_LITTLE_PONY: ["#a12a73", "#9adcff"], HOLOLIVE: ["#0a6c90", "#aef2ff"], UNION_ARENA: ["#232f4e", "#ff7a70"],
  DRAGON_BALL_FUSION_WORLD: ["#b23c0b", "#58d2e8"], GUNDAM: ["#29478f", "#ffd34d"], RIFTBOUND: ["#0e5563", "#ffbe7d"], DIGIMON: ["#155ea8", "#ffc04a"], CARDFIGHT_VANGUARD: ["#80193a", "#8ec5ff"],
  FOOTBALL: ["#14532d", "#c0ee6a"], BASKETBALL: ["#8f3312", "#ffc48a"], BASEBALL: ["#1d3b60", "#ff8d8d"], SOCCER: ["#166034", "#ffe469"],
};
const NEUTRAL = ["#39465e", "#a8ccff"] as const;

function seedOf(id: string): number {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** "HV-P02-082" → big "082", small "HV-P02"; "4/102" stays whole. */
export function numberParts(number: string | null, setCode: string | null): { big: string; small: string } {
  if (!number) return { big: "", small: setCode ?? "" };
  const at = number.includes("/") ? -1 : number.lastIndexOf("-");
  return at > 0 ? { big: number.slice(at + 1), small: number.slice(0, at) } : { big: number, small: setCode ?? "" };
}

export type SealedKind = "box" | "pack" | "deck";
export function sealedKind(name: string): SealedKind {
  if (/\b(box|case|bundle|chest|tin)\b/i.test(name)) return "box";
  if (/\bdecks?\b/i.test(name)) return "deck";
  return /\b(packs?|blister|booster)\b/i.test(name) ? "pack" : "box";
}

function Card({ item, seed, ground, second }: { item: CatalogItem; seed: number; ground: string; second: string }) {
  const t = displayTitle(item);
  const { big, small } = numberParts(t.number, t.setCode);
  // The lenses sit somewhere else on every card, so a page of one game is not a wall of the same picture.
  const x = 34 + (seed % 40);
  const y = (big || small ? 44 : 64) + ((seed >>> 6) % 34);
  const r = 38 + ((seed >>> 12) % 14);
  const angle = ((seed >>> 18) % 360) * (Math.PI / 180);
  const x2 = x + Math.cos(angle) * r * 0.95;
  const y2 = y + Math.sin(angle) * r * 0.95;
  return (
    <svg viewBox="0 0 126 176" className={styles.card} aria-hidden="true" focusable="false">
      <rect width="126" height="176" fill={ground} />
      <circle cx={x} cy={y} r={r + 22} fill="#fff" opacity="0.06" />
      <circle cx={x} cy={y} r={r} fill="#fff" opacity="0.16" />
      <circle cx={x2} cy={y2} r={r} fill={second} opacity="0.88" />
      <circle cx={x} cy={y} r={r} fill="none" stroke="#fff" strokeWidth="1.5" opacity="0.75" />
      {(big || small) && <rect y="116" width="126" height="60" fill={ground} />}
      <rect x="5" y="5" width="116" height="166" rx="5" fill="none" stroke="#fff" strokeWidth="1" opacity="0.35" />
      {small && (
        <text x="13" y={big ? 136 : 158} className={styles.small} fontSize={big ? 9.5 : Math.min(24, 150 / small.length)}>
          {small}
        </text>
      )}
      {big && (
        <text x="12" y="161" className={styles.big} fontSize={Math.min(27, 162 / big.length)}>
          {big}
        </text>
      )}
    </svg>
  );
}

function Sealed({ item, ground, second }: { item: CatalogItem; ground: string; second: string }) {
  const kind = sealedKind(item.name);
  const code = displayTitle(item).setCode;
  // A set code, or for sports the season it is sold by.
  const label = code && code.length <= 7 ? code : (/\b(?:19|20)\d\d\b/.exec(item.name)?.[0] ?? "");
  if (kind === "pack") {
    return (
      <svg viewBox="0 0 176 176" className={styles.sealed} aria-hidden="true" focusable="false">
        <rect x="45" y="14" width="86" height="148" rx="2" fill={ground} />
        <circle cx="76" cy="80" r="27" fill="#fff" opacity="0.18" />
        <circle cx="100" cy="80" r="27" fill={second} opacity="0.9" />
        <circle cx="76" cy="80" r="27" fill="none" stroke="#fff" strokeWidth="1.6" opacity="0.8" />
        <path d="M45 14h86v11H45zM45 151h86v11H45z" fill="#fff" opacity="0.28" />
        <path d="M51 14v11M58 14v11M65 14v11M72 14v11M79 14v11M86 14v11M93 14v11M100 14v11M107 14v11M114 14v11M121 14v11M51 151v11M58 151v11M65 151v11M72 151v11M79 151v11M86 151v11M93 151v11M100 151v11M107 151v11M114 151v11M121 151v11" stroke={ground} strokeWidth="1" opacity="0.5" />
        <path d="M52 25h9v126h-9z" fill="#fff" opacity="0.1" />
        <text x="88" y="136" textAnchor="middle" className={styles.big} fontSize="14">
          {label}
        </text>
      </svg>
    );
  }
  // Front, top and side of a box; a deck is the same box, narrow and tall.
  const [l, r, top, bottom] = kind === "deck" ? [44, 116, 40, 156] : [12, 138, 50, 156];
  const d = kind === "deck" ? 18 : 26;
  const cx = (l + r) / 2;
  const cy = (top + bottom) / 2 - (label ? 8 : 0);
  const radius = kind === "deck" ? 21 : 25;
  return (
    <svg viewBox="0 0 176 176" className={styles.sealed} aria-hidden="true" focusable="false">
      <path d={`M${l} ${top}L${l + d} ${top - d * 0.8}H${r + d}L${r} ${top}Z`} fill={ground} />
      <path d={`M${l} ${top}L${l + d} ${top - d * 0.8}H${r + d}L${r} ${top}Z`} fill="#fff" opacity="0.32" />
      <path d={`M${r} ${top}L${r + d} ${top - d * 0.8}V${bottom - d * 0.8}L${r} ${bottom}Z`} fill={ground} />
      <path d={`M${r} ${top}L${r + d} ${top - d * 0.8}V${bottom - d * 0.8}L${r} ${bottom}Z`} fill="#000" opacity="0.28" />
      <rect x={l} y={top} width={r - l} height={bottom - top} fill={ground} />
      <circle cx={cx - radius * 0.45} cy={cy} r={radius} fill="#fff" opacity="0.18" />
      <circle cx={cx + radius * 0.45} cy={cy} r={radius} fill={second} opacity="0.9" />
      <circle cx={cx - radius * 0.45} cy={cy} r={radius} fill="none" stroke="#fff" strokeWidth="1.6" opacity="0.8" />
      {label && (
        <text x={cx} y={bottom - 11} textAnchor="middle" className={styles.big} fontSize="13">
          {label}
        </text>
      )}
    </svg>
  );
}

/**
 * Stands in for a photo PriceLens has no permission to show. It is drawn from the product's own game, number and type,
 * and is meant to look like a PriceLens picture, never like the real card.
 */
export function ProductArt({ item }: { item: CatalogItem }) {
  const [ground, second] = PALETTES[item.game] ?? NEUTRAL;
  return item.category === "SEALED" ? <Sealed item={item} ground={ground} second={second} /> : <Card item={item} seed={seedOf(item.id)} ground={ground} second={second} />;
}
