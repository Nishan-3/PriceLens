import assert from "node:assert/strict";
import { createResolver, encodeIndex, lookup, openIndex } from "../catalog/images.js";
import { samePrinting, wizardsOnly, type ScryfallCard } from "../catalog/scryfall.js";

const A = "9aeb44e0-2257-444a-b805-7e939ca5f6fe";
const index = encodeIndex(new Map([[2_099_999_999, A], [1_000_000_005, "00000000-0000-4000-8000-000000000001"], [1_500_000_000, "ffffffff-ffff-4fff-8fff-ffffffffffff"]]));
assert.equal(lookup(openIndex(index), 2_099_999_999)?.toString("hex"), A.replaceAll("-", ""));
assert.equal(lookup(index, 1_000_000_006), null);
assert.equal(lookup(encodeIndex(new Map()), 1), null);
assert.throws(() => openIndex(Buffer.from("nonsense")));

const permitted = { scryfall: { status: "permitted", notice: "n", credit: "c" } };
const r = createResolver(["scryfall"], permitted, () => index);
assert.deepEqual(r.image("2099999999")?.sizes.map(s => [s.width, s.height]), [[146, 204], [488, 680], [672, 936]]);
assert.equal(r.image("2099999999")!.sizes[1]!.url, `https://cards.scryfall.io/grid/front/9/a/${A}.webp`);
assert.equal(r.image("2099999999")!.credit, "c");
assert.equal(r.image("-2099999999"), null, "a store item never gets a picture");
assert.equal(r.image("7"), null);
assert.throws(() => createResolver(["tcgdex"], { tcgdex: { status: "not permitted" } }, () => index), /not permitted/);
assert.throws(() => createResolver(["scryfall"], { scryfall: { status: "not permitted", notice: "n", credit: "c" } }, () => index), /not permitted/);
assert.throws(() => createResolver(["scryfall"], { scryfall: { status: "permitted" } }, () => index), /not permitted/, "a source without its notice is refused");

const card: ScryfallCard = { id: A, name: "Fire // Ice", set: "apc", collector_number: "128", image_status: "highres_scan" };
const ours = { name: "Fire // Ice", set_code: "APC", number: "128" };
assert.ok(samePrinting(ours, card));
assert.ok(!samePrinting({ ...ours, number: "128a" }, card));
assert.ok(!samePrinting({ ...ours, set_code: "DMR" }, card));
assert.ok(!samePrinting({ ...ours, name: "Ice Storm" }, card));
assert.ok(wizardsOnly(card));
for (const other of [{ promo_types: ["universesbeyond"] }, { promo_types: ["godzillaseries"] }, { security_stamp: "triangle" }, { set: "sld" }]) assert.ok(!wizardsOnly({ ...card, ...other }));
console.log("ok  pictures: exact printing, permitted sources only, never for store items");
