import type { CatalogItem } from "../api/types";
import { gameLabel } from "./format";

/**
 * Stores put everything into one title: "Rintaro Suna (UC) – HV-P02-028 – The Greatest Contender". This splits what is
 * already written there into name, rarity, number and set. It adds nothing: a title that does not fit is shown as it is.
 */
export interface DisplayTitle {
  name: string;
  /** "The Greatest Contender · HV-P02-028", or the game when the title says no more than a name. */
  line: string;
  /** Short facts such as "UC" or "Pre-order". */
  tags: string[];
  number: string | null;
  setCode: string | null;
}

const PARTS = /^(.+?)\s*\(([^()]{1,16})\)\s+[–-]\s+※?([A-Za-z][A-Za-z0-9-]*\d[A-Za-z0-9]*)\s+[–-]\s+(.+)$/;
const PREORDER = /^pre-?order[\s:–-]+/i;
const NUMBER = /#\s?(\d+(?:\/\d+)?)|\b([A-Z]{1,4}\d{0,3}-\d{2,4})\b/;
/** The game is shown next to the name already. */
const LEAD = /^(?:pok[eé]mon tcg|magic:? the gathering|yu-gi-oh!(?: tcg)?|union arena|digimon card game|gundam card game|hololive official card game|dragon ball super(?: card game:?)? fusion world|cardfight!! vanguard)\s*(?:[:–|—-]\s*)?(?=\S)/i;
const BRACKET = /\s*\[([A-Z]{1,5}\d{0,3}-?[A-Z]{0,3}\d{0,3}[A-Z]{0,2})\]/;

/** Set name without a trailing collector number some catalogs append ("SM9 - 14/181" → "SM9"). */
export function cleanSetName(item: CatalogItem): string | null {
  const set = item.setName ?? item.setCode;
  if (!set) return null;
  const num = item.number;
  if (num && set !== num && set.endsWith(num)) return set.slice(0, -num.length).replace(/[\s\-–·:#]+$/, "") || set;
  return set;
}

export function displayTitle(item: CatalogItem): DisplayTitle {
  if (item.kind === "CARD" && item.category === "SINGLE") {
    return { name: item.name, line: [cleanSetName(item), item.number, item.note].filter(Boolean).join(" · "), tags: [], number: item.number, setCode: item.setCode };
  }
  const tags: string[] = [];
  let name = item.name.trim();
  if (PREORDER.test(name)) {
    tags.push("Pre-order");
    name = name.replace(PREORDER, "");
  }
  const parts = PARTS.exec(name);
  if (parts) return { name: parts[1]!, line: `${parts[4]} · ${parts[3]}`, tags: [...tags, parts[2]!], number: parts[3]!, setCode: null };
  const at = item.category === "SEALED" ? null : NUMBER.exec(name);
  const code = BRACKET.exec(name)?.[1] ?? null;
  name = name.replace(BRACKET, "").replace(LEAD, "");
  name = name.charAt(0).toUpperCase() + name.slice(1);
  const set = item.kind === "CARD" ? cleanSetName(item) : null;
  return { name, line: [item.game === "UNKNOWN" ? null : gameLabel(item.game), set && !name.includes(set) ? set : null].filter(Boolean).join(" · "), tags, number: at?.[1] ?? at?.[2] ?? null, setCode: code ?? item.setCode };
}
