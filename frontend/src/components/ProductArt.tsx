import type { CatalogItem } from "../api/types";
import { displayTitle } from "../lib/title";
import styles from "./ProductArt.module.css";

/** A deep ground, a bright second colour and a pattern per game. Ours, not the publishers'. */
type Motif = "lenses" | "rays" | "waves" | "facets" | "rings" | "dots" | "stripes" | "peaks" | "blocks";
type Look = readonly [ground: string, second: string, main: Motif, other: Motif];
const LOOKS: Record<string, Look> = {
  POKEMON: ["#c2410c", "#ffd043", "rays", "rings"], MTG: ["#46306e", "#f0a35c", "facets", "peaks"], YUGIOH: ["#74450f", "#ffd27a", "rings", "facets"], ONE_PIECE: ["#a3231c", "#7fd0f0", "waves", "rays"],
  LORCANA: ["#37358a", "#e0b8ff", "peaks", "dots"], HAIKYU: ["#1b3c86", "#ff9a4d", "stripes", "lenses"], NEOPETS: ["#0a6b4a", "#ffdc5c", "dots", "waves"], MY_LITTLE_PONY: ["#a12a73", "#9adcff", "waves", "rings"],
  HOLOLIVE: ["#0a6c90", "#aef2ff", "lenses", "dots"], UNION_ARENA: ["#232f4e", "#ff7a70", "blocks", "stripes"], DRAGON_BALL_FUSION_WORLD: ["#b23c0b", "#58d2e8", "lenses", "rays"], DRAGON_BALL_SUPER: ["#8f2d56", "#ffc65c", "rays", "lenses"],
  GUNDAM: ["#29478f", "#ffd34d", "blocks", "facets"], RIFTBOUND: ["#0e5563", "#ffbe7d", "facets", "waves"], DIGIMON: ["#155ea8", "#ffc04a", "blocks", "dots"], CARDFIGHT_VANGUARD: ["#80193a", "#8ec5ff", "stripes", "facets"],
  STAR_WARS_UNLIMITED: ["#1f2937", "#5eead4", "rays", "stripes"], FLESH_AND_BLOOD: ["#7f1d1d", "#fbbf6b", "peaks", "stripes"], FOOTBALL: ["#14532d", "#c0ee6a", "stripes", "blocks"], BASKETBALL: ["#8f3312", "#ffc48a", "rings", "stripes"],
  BASEBALL: ["#1d3b60", "#ff8d8d", "stripes", "rings"], SOCCER: ["#166034", "#ffe469", "facets", "rings"], HOCKEY: ["#164e63", "#a5f3fc", "facets", "stripes"],
};
const NEUTRAL: Look = ["#39465e", "#a8ccff", "lenses", "blocks"];
const lookOf = (game: string): Look => LOOKS[game] ?? NEUTRAL;
/** The game's colour, for the ground a picture stands on. */
export const gameColor = (game: string): string => lookOf(game)[0];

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

const point = (x: number, y: number, r: number, degrees: number) =>
  `${(x + r * Math.cos((degrees * Math.PI) / 180)).toFixed(1)} ${(y + r * Math.sin((degrees * Math.PI) / 180)).toFixed(1)}`;

/** The pattern on a 120 × 120 field. The seed moves it, so two cards of one game are related but not the same. */
function Pattern({ motif, seed, ground, second }: { motif: Motif; seed: number; ground: string; second: string }) {
  const x = 30 + (seed % 60);
  const y = 34 + ((seed >>> 6) % 48);
  const turn = (seed >>> 12) % 360;
  const size = 26 + ((seed >>> 20) % 16);
  const steps = (n: number) => Array.from({ length: n }, (_, i) => i);
  const shapes = {
    lenses: () => {
      const [x2, y2] = point(x, y, size, turn).split(" ");
      return (
        <>
          <circle cx={x} cy={y} r={size + 20} fill="#fff" opacity="0.08" />
          <circle cx={x} cy={y} r={size} fill="#fff" opacity="0.2" />
          <circle cx={x2} cy={y2} r={size} fill={second} opacity="0.9" />
          <circle cx={x} cy={y} r={size} fill="none" stroke="#fff" strokeWidth="1.5" opacity="0.8" />
        </>
      );
    },
    rays: () => (
      <>
        {steps(12).map(i => (
          <path key={i} d={`M${x} ${y}L${point(x, y, 200, turn + i * 30)}L${point(x, y, 200, turn + i * 30 + 13)}Z`} fill={second} opacity={i % 3 ? 0.28 : 0.6} />
        ))}
        <circle cx={x} cy={y} r={size * 0.72} fill={second} />
        <circle cx={x} cy={y} r={size * 0.42} fill={ground} />
      </>
    ),
    waves: () =>
      steps(5).map(i => {
        const top = 26 + i * 20 + (seed % 9);
        const lift = i % 2 ? -14 : 14;
        return <path key={i} d={`M-10 ${top}Q20 ${top - lift} 50 ${top}T110 ${top}T170 ${top}V130H-10Z`} fill={i % 2 ? ground : second} opacity={i % 2 ? 0.7 : 0.35 + i * 0.13} />;
      }),
    facets: () => (
      <>
        {steps(6).map(i => (
          <path key={i} d={`M${x} ${y}L${point(x, y, size + 22, turn + i * 60)}L${point(x, y, size + 22, turn + i * 60 + 60)}Z`} fill={i % 2 ? second : "#fff"} opacity={0.25 + ((i * 2) % 5) * 0.14} />
        ))}
        <path d={`M${steps(6).map(i => point(x, y, size + 32, turn + i * 60)).join("L")}Z`} fill="none" stroke={second} strokeWidth="1.5" opacity="0.7" />
      </>
    ),
    rings: () => steps(5).map(i => <circle key={i} cx={x} cy={y} r={8 + i * (size / 2.2)} fill={i ? "none" : second} stroke={i % 2 ? "#fff" : second} strokeWidth={i % 2 ? 2 : 7} opacity={i % 2 ? 0.55 : 0.9 - i * 0.12} />),
    dots: () =>
      steps(56).map(i => {
        const [cx, cy] = [8 + (i % 8) * 15, 8 + Math.floor(i / 8) * 17];
        const r = Math.max(1.2, 8.5 - Math.hypot(cx - x, cy - y) / 9);
        return <circle key={i} cx={cx} cy={cy} r={r} fill={(i + seed) % 7 ? second : "#fff"} opacity={r > 3 ? 0.95 : 0.5} />;
      }),
    stripes: () => (
      <g transform={`rotate(${20 + (seed % 5) * 12} 60 60)`}>
        {steps(7).map(i => (
          <rect key={i} x={-50 + i * 34 + (turn % 20)} y="-60" width={i % 3 ? 6 : 17} height="240" fill={i % 2 ? second : "#fff"} opacity={i % 2 ? 0.85 : 0.18} />
        ))}
      </g>
    ),
    peaks: () => (
      <>
        <circle cx={x} cy={y - 8} r={size * 0.62} fill={second} />
        <path d={`M-5 120L${x - 14} 58L${x + 22} 96L${x + 52} 48L130 112V125H-5Z`} fill="#fff" opacity="0.24" />
        <path d={`M-5 122L${120 - x} 74L${150 - x} 104L130 80V125H-5Z`} fill="#000" opacity="0.34" />
      </>
    ),
    blocks: () =>
      steps(20).map(i => {
        const on = (seed >>> i) & 1;
        return <rect key={i} x={(i % 4) * 30} y={Math.floor(i / 4) * 24} width={on ? 30 : 15} height={on ? 24 : 12} fill={i % 3 ? second : "#fff"} opacity={on ? 0.75 - (i % 4) * 0.13 : 0.14} />;
      }),
  };
  return (
    <>
      <rect x="-60" y="-60" width="240" height="240" fill={ground} />
      {shapes[motif]()}
    </>
  );
}

/** The pattern of a game on its own, cut to the box it is put in. */
export function GamePattern({ game, seed = 4242 }: { game: string; seed?: number }) {
  const [ground, second, motif] = lookOf(game);
  return (
    <svg viewBox="0 0 120 120" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <Pattern motif={motif} seed={seed} ground={ground} second={second} />
    </svg>
  );
}

/** Three card layouts: a dark frame, a light frame and a picture to the edge. */
function Card({ item, look: [ground, second, main, other] }: { item: CatalogItem; look: Look }) {
  const seed = seedOf(item.id);
  const { number, setCode } = displayTitle(item);
  const { big, small } = numberParts(number, setCode);
  const layout = (["dark", "light", "full"] as const)[(seed >>> 3) % 3]!;
  const light = layout === "light";
  const ink = light ? ground : "#fff";
  const label = Boolean(big || small);
  const [x, y, w, h] = layout === "full" ? [0, 0, 126, 176] : [9, 9, 108, label ? 112 : 158];
  return (
    <svg viewBox="0 0 126 176" className={styles.card} aria-hidden="true" focusable="false">
      <rect width="126" height="176" fill={light ? "#fffaf0" : ground} />
      {!light && layout === "dark" && <rect width="126" height="176" fill="#000" opacity="0.28" />}
      <svg x={x} y={y} width={w} height={h} viewBox="0 0 120 120" preserveAspectRatio="xMidYMid slice">
        <Pattern motif={(seed >>> 9) % 3 ? main : other} seed={seed} ground={ground} second={second} />
      </svg>
      {layout === "full" && label && <path d="M0 122L126 108V176H0Z" fill={ground} />}
      <rect x="0.5" y="0.5" width="125" height="175" rx="6" fill="none" stroke={light ? ground : "#fff"} opacity="0.3" />
      {small && (
        <text x="12" y={big ? 137 : 158} className={styles.small} fill={ink} fontSize={big ? 9.5 : Math.min(24, 150 / small.length)}>
          {small}
        </text>
      )}
      {big && (
        <text x="11" y="162" className={styles.big} fill={ink} fontSize={Math.min(27, 162 / big.length)}>
          {big}
        </text>
      )}
    </svg>
  );
}

function Sealed({ item, look: [ground, second, main, other] }: { item: CatalogItem; look: Look }) {
  const seed = seedOf(item.id);
  const pattern = <Pattern motif={seed % 3 ? main : other} seed={seed} ground={ground} second={second} />;
  const kind = sealedKind(item.name);
  const code = displayTitle(item).setCode;
  // A set code, or for sports the season it is sold by.
  const label = code && code.length <= 7 ? code : (/\b(?:19|20)\d\d\b/.exec(item.name)?.[0] ?? "");
  if (kind === "pack") {
    return (
      <svg viewBox="0 0 176 176" className={styles.sealed} aria-hidden="true" focusable="false">
        <rect x="45" y="14" width="86" height="148" rx="2" fill={ground} />
        <svg x="45" y="25" width="86" height="126" viewBox="0 0 120 120" preserveAspectRatio="xMidYMid slice">
          {pattern}
        </svg>
        {label && <rect x="45" y="118" width="86" height="26" fill={ground} />}
        <path d="M45 14h86v11H45zM45 151h86v11H45z" fill="#fff" opacity="0.28" />
        <path d="M51 14v11M58 14v11M65 14v11M72 14v11M79 14v11M86 14v11M93 14v11M100 14v11M107 14v11M114 14v11M121 14v11M51 151v11M58 151v11M65 151v11M72 151v11M79 151v11M86 151v11M93 151v11M100 151v11M107 151v11M114 151v11M121 151v11" stroke={ground} strokeWidth="1" opacity="0.5" />
        <path d="M52 25h9v126h-9z" fill="#fff" opacity="0.1" />
        <text x="88" y="136" textAnchor="middle" className={styles.big} fill="#fff" fontSize="14">
          {label}
        </text>
      </svg>
    );
  }
  // Front, top and side of a box; a deck is the same box, narrow and tall.
  const [l, r, top, bottom] = kind === "deck" ? [44, 116, 40, 156] : [12, 138, 50, 156];
  const d = kind === "deck" ? 18 : 26;
  const cx = (l + r) / 2;
  return (
    <svg viewBox="0 0 176 176" className={styles.sealed} aria-hidden="true" focusable="false">
      <path d={`M${l} ${top}L${l + d} ${top - d * 0.8}H${r + d}L${r} ${top}Z`} fill={ground} />
      <path d={`M${l} ${top}L${l + d} ${top - d * 0.8}H${r + d}L${r} ${top}Z`} fill="#fff" opacity="0.32" />
      <path d={`M${r} ${top}L${r + d} ${top - d * 0.8}V${bottom - d * 0.8}L${r} ${bottom}Z`} fill={ground} />
      <path d={`M${r} ${top}L${r + d} ${top - d * 0.8}V${bottom - d * 0.8}L${r} ${bottom}Z`} fill="#000" opacity="0.28" />
      <rect x={l} y={top} width={r - l} height={bottom - top} fill={ground} />
      <svg x={l} y={top} width={r - l} height={bottom - top} viewBox="0 0 120 120" preserveAspectRatio="xMidYMid slice">
        {pattern}
      </svg>
      {label && <rect x={l} y={bottom - 28} width={r - l} height="28" fill={ground} />}
      {label && (
        <text x={cx} y={bottom - 11} textAnchor="middle" className={styles.big} fill="#fff" fontSize="13">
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
  const look = lookOf(item.game);
  return item.category === "SEALED" ? <Sealed item={item} look={look} /> : <Card item={item} look={look} />;
}
