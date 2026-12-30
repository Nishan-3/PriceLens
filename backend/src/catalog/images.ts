/**
 * Finds the picture of a product, whichever provider it comes from. Pictures are never copied here: the answer is a set of
 * addresses at the provider, plus the credit its terms ask for. Off unless CARD_IMAGE_SOURCES names a permitted source.
 */
import { readFileSync } from "node:fs";

export interface ItemImage {
  source: string;
  /** Smallest first; every size shows the whole card. */
  sizes: { url: string; width: number; height: number }[];
  credit: string;
}

interface Source { status: string; notice?: string; credit?: string }

/** One provider: turns the 16-byte key stored for a product into addresses. */
type Provider = (key: Buffer) => ItemImage["sizes"];

const uuid = (b: Buffer): string => b.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

export const PROVIDERS: Record<string, Provider> = {
  scryfall: key => {
    const id = uuid(key);
    const at = (kind: string, width: number, height: number) => ({ url: `https://cards.scryfall.io/${kind}/front/${id[0]}/${id[1]}/${id}.webp`, width, height });
    return [at("thumb", 146, 204), at("grid", 488, 680), at("display", 672, 936)];
  },
};

const MAGIC = Buffer.from("PLIMG1\0\0");

/** File: 8-byte mark, sorted uint32 product ids, then the 16-byte key of each. Small enough to stay in memory (20 bytes a card). */
export function encodeIndex(entries: ReadonlyMap<number, string>): Buffer {
  const ids = [...entries.keys()].sort((a, b) => a - b);
  const out = Buffer.alloc(8 + ids.length * 20);
  MAGIC.copy(out);
  ids.forEach((id, i) => {
    out.writeUInt32LE(id, 8 + i * 4);
    if (out.write(entries.get(id)!.replaceAll("-", ""), 8 + ids.length * 4 + i * 16, "hex") !== 16) throw new Error(`Bad key for ${id}`);
  });
  return out;
}

export function lookup(index: Buffer, id: number): Buffer | null {
  const n = (index.length - 8) / 20;
  let low = 0;
  let high = n - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const found = index.readUInt32LE(8 + mid * 4);
    if (found === id) return index.subarray(8 + n * 4 + mid * 16, 24 + n * 4 + mid * 16);
    if (found < id) low = mid + 1;
    else high = mid - 1;
  }
  return null;
}

export function openIndex(file: Buffer): Buffer {
  if (!file.subarray(0, 8).equals(MAGIC) || (file.length - 8) % 20 !== 0) throw new Error("Not a picture index");
  return file;
}

export interface Resolver { image(id: string): ItemImage | null; notices: string[] }

export function createResolver(names: readonly string[], sources: Record<string, Source>, read: (name: string) => Buffer): Resolver {
  const active = names.map(name => {
    const source = sources[name];
    const provider = PROVIDERS[name];
    if (!source || !provider || source.status !== "permitted" || !source.notice || !source.credit) throw new Error(`Image source "${name}" is not permitted; see config/image-sources.json`);
    return { name, provider, credit: source.credit, notice: source.notice, index: openIndex(read(name)) };
  });
  return {
    notices: active.map(a => a.notice),
    image(id) {
      const n = Number(id);
      // Store items have negative ids and no confirmed printing, so they never get a picture.
      if (!Number.isInteger(n) || n <= 0 || n > 0xffffffff) return null;
      for (const a of active) {
        const key = lookup(a.index, n);
        if (key) return { source: a.name, sizes: a.provider(key), credit: a.credit };
      }
      return null;
    },
  };
}

const file = (path: string) => readFileSync(new URL(`../../config/${path}`, import.meta.url));
const names = (process.env.CARD_IMAGE_SOURCES ?? "").split(",").map(s => s.trim()).filter(Boolean);
/** A private catalog has its own product ids, so it brings its own index; the rules about sources stay the same. */
const indexFile = (name: string) => (process.env.CARD_IMAGE_INDEX_DIR ? readFileSync(`${process.env.CARD_IMAGE_INDEX_DIR}/${name}.bin`) : file(`images/${name}.bin`));
/** Null when no source is switched on; answers are then exactly what they were before pictures existed. */
export const images: Resolver | null = names.length
  ? createResolver(names, (JSON.parse(file("image-sources.json").toString()) as { sources: Record<string, Source> }).sources, indexFile)
  : null;
