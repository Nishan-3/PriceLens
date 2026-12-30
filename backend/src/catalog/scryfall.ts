/** Which Scryfall cards may be shown, and whether one is exactly the printing of ours. */
export interface ScryfallCard {
  id: string; name: string; printed_name?: string; flavor_name?: string; set: string; collector_number: string; image_status: string;
  promo_types?: string[]; security_stamp?: string;
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function samePrinting(ours: { name: string; set_code: string | null; number: string | null }, card: ScryfallCard): boolean {
  const name = plain(ours.name.split(" (")[0]!.split(" // ")[0]!);
  return ours.set_code?.toUpperCase() === card.set.toUpperCase() && ours.number === card.collector_number && name !== ""
    && [card.name, card.printed_name, card.flavor_name].some(n => n && plain(n).startsWith(name));
}

/** The Fan Content Policy covers Wizards' own work, not that of the brands it borrows. Drops that mix both are left out whole. */
const MIXED_SETS = new Set(["sld", "slp", "slu", "slc", "slx", "pslc", "psld", "ptg"]);
export function wizardsOnly(card: ScryfallCard): boolean {
  const kinds = card.promo_types ?? [];
  return !kinds.includes("universesbeyond") && !kinds.includes("godzillaseries") && card.security_stamp !== "triangle" && !MIXED_SETS.has(card.set);
}
