/**
 * Writes config/images/scryfall.bin: which Scryfall picture belongs to which Magic card of the public catalog.
 *   npx tsx src/scripts/buildImageIndex.ts <scryfall default-cards .jsonl.gz> <MTGJSON cardIdentifiers.csv.gz>
 * Reads the compact catalog only. A card gets a picture when the ID chain, set, number and name all name one printing.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import pg from "pg";
import { encodeIndex } from "../catalog/images.js";
import { type ScryfallCard, samePrinting, wizardsOnly } from "../catalog/scryfall.js";

const [cardsFile, idsFile] = process.argv.slice(2);
if (!cardsFile || !idsFile || !process.env.DATABASE_URL) throw new Error("Usage: buildImageIndex <default-cards.jsonl.gz> <cardIdentifiers.csv.gz>, with DATABASE_URL set to the compact catalog");
const lines = (path: string) => createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, options: "-c default_transaction_read_only=on" });
await db.connect();
const { rows } = await db.query<{ id: number; name: string; set_code: string | null; number: string | null }>(
  "SELECT id, name, set_code, number FROM product WHERE game = 'MTG' AND category = 'SINGLE' AND id >= 1000000000");
await db.end();
const products = new Map(rows.map(r => [r.id, r]));

/** Same rule as assignIds; two cards that share a number are told apart by set, number and name below. */
const productId = (key: string) => 1_000_000_000 + (createHash("sha256").update(key).digest().readUInt32BE(0) % 1_100_000_000);
const wanted = new Map<string, number[]>();
let columns: { uuid: number; scryfall: number } | null = null;
for await (const line of lines(idsFile)) {
  const cells = line.split(",").map(c => c.replace(/^"|"$/g, ""));
  if (!columns) { columns = { uuid: cells.indexOf("uuid"), scryfall: cells.indexOf("scryfallId") }; continue; }
  const id = productId(`mtgjson:${cells[columns.uuid]}`);
  const key = cells[columns.scryfall];
  if (key && products.has(id)) wanted.set(key, [...(wanted.get(key) ?? []), id]);
}

const found = new Map<number, string[]>();
const left = { otherPrinting: 0, otherRights: 0, noPicture: 0 };
for await (const line of lines(cardsFile)) {
  if (!line.startsWith("{")) continue;
  const card = JSON.parse(line) as ScryfallCard;
  for (const id of wanted.get(card.id) ?? []) {
    if (!samePrinting(products.get(id)!, card)) left.otherPrinting++;
    else if (!wizardsOnly(card)) left.otherRights++;
    else if (!["highres_scan", "lowres"].includes(card.image_status)) left.noPicture++;
    else found.set(id, [...(found.get(id) ?? []), card.id]);
  }
}
const sure = new Map([...found].filter(([, keys]) => keys.length === 1).map(([id, keys]) => [id, keys[0]!]));
const folder = new URL("../../config/images/", import.meta.url);
mkdirSync(folder, { recursive: true });
const out = encodeIndex(sure);
writeFileSync(new URL("scryfall.bin", folder), out);
console.log(JSON.stringify({ magicCards: products.size, withPicture: sure.size, ambiguous: found.size - sure.size, ...left, bytes: out.length }));
