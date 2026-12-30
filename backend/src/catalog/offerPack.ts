/**
 * All offers of one product, packed into a single compressed value.
 *
 * Title, page address and check time are the same for every offer on a store's product page, so they are
 * stored once per page; each offer adds only its exact price, stock flag, attributes and variant id.
 * JSON (see PackedPage) is deflated with a dictionary shared by the whole catalog.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";

export interface PackOffer {
  hostId: number;
  /** Last part of the page address, with a trailing slash when the store uses one. */
  slug: string;
  title: string;
  /** Seconds since 1970; the master keeps fractions of a second. */
  checkedAt: number;
  seenAt: number;
  variantId: number;
  attrId: number;
  priceCents: number;
  inStock: boolean | null;
  quantity: number | null;
  certNumber: string | null;
  url: string;
  offerKey: string;
}

type Extra = { u?: string; k?: string; q?: number; g?: string; s?: number };
/** [host, slug or 0 when it follows from the title, title or 0 when it is the product name, product id, checked, offers, extras] */
type PackedPage = [number, string | 0, string | 0, number, number, number[], Record<string, Extra>?];
type Pack = { c: [number, number][]; p: PackedPage[] };

const EPOCH = 1_700_000_000;
const slugify = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function encodePack(name: string, offers: readonly PackOffer[], hosts: ReadonlyMap<number, string>, dictionary: Buffer): Buffer {
  const combos = new Map<string, number>();
  const pack: Pack = { c: [], p: [] };
  const pages = new Map<string, { page: PackedPage; members: { o: PackOffer; vid: number }[] }>();
  for (const o of offers) {
    const m = /^shopify:(\d+):(\d+)$/.exec(o.offerKey);
    const pid = m ? Number(m[1]) : 0;
    const key = JSON.stringify([o.hostId, o.slug, o.title, pid, o.checkedAt]);
    let entry = pages.get(key);
    if (!entry) {
      const page: PackedPage = [o.hostId, slugify(o.title) === o.slug ? 0 : o.slug, o.title === name ? 0 : o.title, pid, o.checkedAt - EPOCH, []];
      pages.set(key, (entry = { page, members: [] }));
      pack.p.push(page);
    }
    entry.members.push({ o, vid: m ? Number(m[2]) : 0 });
  }
  for (const { page, members } of pages.values()) {
    members.sort((a, b) => a.vid - b.vid);
    let previous = 0;
    members.forEach(({ o, vid }, i) => {
      const comboKey = `${o.variantId}:${o.attrId}`;
      let combo = combos.get(comboKey);
      if (combo === undefined) {
        combos.set(comboKey, (combo = pack.c.length));
        pack.c.push([o.variantId, o.attrId]);
      }
      page[5].push(combo, o.priceCents, o.inStock === null ? 2 : o.inStock ? 1 : 0, vid - previous);
      previous = vid;
      const extra: Extra = {};
      if (o.url !== `${hosts.get(o.hostId)}${o.slug}?variant=${vid}`) extra.u = o.url;
      if (o.offerKey !== `shopify:${page[3]}:${vid}`) extra.k = o.offerKey;
      if (o.quantity !== null) extra.q = o.quantity;
      if (o.certNumber !== null) extra.g = o.certNumber;
      if (o.seenAt !== o.checkedAt) extra.s = o.seenAt;
      if (Object.keys(extra).length) (page[6] ??= {})[i] = extra;
    });
  }
  return deflateRawSync(JSON.stringify(pack), { level: 9, dictionary });
}

export function decodePack(name: string, data: Buffer, hosts: ReadonlyMap<number, string>, dictionary: Buffer): PackOffer[] {
  const pack = JSON.parse(inflateRawSync(data, { dictionary }).toString()) as Pack;
  return pack.p.flatMap(([hostId, packedSlug, packedTitle, pid, checked, flat, extras]) => {
    const title = packedTitle === 0 ? name : packedTitle;
    const slug = packedSlug === 0 ? slugify(title) : packedSlug;
    const offers: PackOffer[] = [];
    let vid = 0;
    for (let i = 0; i * 4 < flat.length; i++) {
      const [variantId, attrId] = pack.c[flat[i * 4]!]!;
      const stock = flat[i * 4 + 2]!;
      vid += flat[i * 4 + 3]!;
      const x = extras?.[i];
      offers.push({
        hostId, slug, title, checkedAt: checked + EPOCH, seenAt: x?.s ?? checked + EPOCH, variantId, attrId,
        priceCents: flat[i * 4 + 1]!, inStock: stock === 2 ? null : stock === 1, quantity: x?.q ?? null, certNumber: x?.g ?? null,
        url: x?.u ?? `${hosts.get(hostId)}${slug}?variant=${vid}`, offerKey: x?.k ?? `shopify:${pid}:${vid}`,
      });
    }
    return offers;
  });
}

/** 0 in stock when last seen, 1 not known, 2 sold out. A lower number is the better price to lead with, whatever the amounts. */
export const stockRank = (inStock: boolean | null, quantity: number | null): 0 | 1 | 2 => (inStock === false || quantity === 0 ? 2 : inStock ? 0 : 1);

/** Condition and grader filters, by position in item.cond. */
export const BUCKETS = ["NM", "LP", "MP", "HP", "DMG", "SEALED", "PSA", "UNKNOWN", "CGC", "BGS", "SGC", "TAG", "ACE", "OTHER"] as const;
/** cond[n] holds the bucket's price and store count in one number: price * COND_STORES + stores. */
export const COND_STORES = 1000;
