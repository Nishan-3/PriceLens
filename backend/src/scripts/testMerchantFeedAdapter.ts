import assert from "node:assert/strict";
import {
  ingestMerchantFeed,
  parseCsvRows,
  parseFeedAvailability,
  parseFeedPriceCents,
} from "../ingestion/merchantFeedAdapter.js";
import type { RetailerDirectoryEntry } from "../ingestion/retailerDirectory.js";

const sampleRetailer: RetailerDirectoryEntry = {
  slug: "full-moon-games",
  name: "Full Moon Games",
  homepageUrl: "https://fullmoongames.com",
  catalogUrl: "https://fullmoongames.com/catalog",
  exactProductUrl: null,
  feedUrl: null,
  sourceRowNumber: null,
  sourceFile: "offline-test-fixture",
  normalizedDomain: "fullmoongames.com",
  feedNote: null,
};

function testCsvParser() {
  const csv = [
    'id,title,price,url,availability,quantity,set_name,collector_number,condition,finish,brand',
    '1001,"Charizard ex, ""Special"" Art",$129.99,https://fullmoongames.com/p/1001,in_stock,3,Obsidian Flames,223/197,Near Mint,Foil,Pokemon',
    '1002,"Lightning Bolt (Common)",0.25,https://fullmoongames.com/p/1002,in stock,14,Alpha,161,Lightly Played,Normal,Magic The Gathering',
    '1003,"Micro Penny Single",$0.01,https://fullmoongames.com/p/1003,out_of_stock,0,Lorwyn,001,Near Mint,Normal,Magic The Gathering',
    '1004,"Big Sealed Box","1,249.50 USD",https://www.fullmoongames.com/p/1004,available,1,,,, ,Pokemon',
    '1002,"Duplicate Bolt",$0.30,https://fullmoongames.com/p/1002,in_stock,5,Alpha,161,Near Mint,Normal,Magic The Gathering',
    '1005,"Cross Host Spoof",$5.00,https://evil-example.com/p/1005,in_stock,1,,,, ,Pokemon',
    '1006,"Zero Placeholder",$0.00,https://fullmoongames.com/p/1006,out_of_stock,0,,,, ,Pokemon',
    '1007,"Javascript URL",$2.00,javascript:alert(1),in_stock,1,,,, ,Pokemon',
    ',Missing Id Card,$3.00,https://fullmoongames.com/p/missing,in_stock,1,,,, ,Pokemon',
  ].join("\r\n");

  const parsedRows = parseCsvRows(`\uFEFF${csv}`);
  assert.equal(parsedRows.length, 10, "CSV parser should handle BOM and CRLF");
  assert.equal(parsedRows[1]?.[1], 'Charizard ex, "Special" Art', "CSV parser should unescape quotes and preserve commas");

  const result = ingestMerchantFeed(`\uFEFF${csv}`, {
    retailer: sampleRetailer,
    extractedAt: "2026-12-20T19:00:00.000Z",
  });

  assert.equal(result.format, "csv");
  assert.equal(result.totalRows, 9);
  assert.equal(result.acceptedCount, 4, "Should accept 4 valid unique rows including sub-$1 and out-of-stock");
  assert.equal(result.subDollarCount, 2, "Must preserve legitimate sub-$1 cards ($0.25 and $0.01)");
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.rejectedCount, 5);

  const byId = new Map(result.offers.map(o => [o.externalProductId, o]));
  assert.equal(byId.get("1001")?.priceCents, 12999);
  assert.equal(byId.get("1001")?.inStock, true);
  assert.equal(byId.get("1001")?.offerKey, "merchant-feed:1001:1001");
  assert.equal(byId.get("1002")?.priceCents, 25);
  assert.equal(byId.get("1003")?.priceCents, 1);
  assert.equal(byId.get("1003")?.inStock, false, "Out-of-stock cards must be preserved");
  assert.equal(byId.get("1004")?.priceCents, 124950, "Comma-formatted prices and www subdomain must be accepted");

  const reasons = new Map(result.rejections.map(r => [r.rowNumber, r.reason]));
  assert.equal(reasons.get(5), "DUPLICATE_OFFER_KEY");
  assert.equal(reasons.get(6), "DISALLOWED_HOST");
  assert.equal(reasons.get(7), "MISSING_OR_INVALID_PRICE");
  assert.equal(reasons.get(8), "MISSING_OR_INVALID_URL");
  assert.equal(reasons.get(9), "MISSING_ID");
}

function testXmlFeedAndSecurity() {

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <item>
      <g:id>xml-1</g:id>
      <g:title><![CDATA[Pikachu VMAX &amp; Friends #044/185]]></g:title>
      <g:link>https://fullmoongames.com/items/xml-1</g:link>
      <g:price>0.99 USD</g:price>
      <g:availability>in stock</g:availability>
      <g:quantity>4</g:quantity>
      <g:brand>Pokemon</g:brand>
      <g:product_type>Trading Cards &gt; Singles</g:product_type>
    </item>
    <item>
      <g:id>xml-2</g:id>
      <g:title>One Piece Booster Box &amp; Promo</g:title>
      <g:link>https://fullmoongames.com/items/xml-2</g:link>
      <g:price>89.95 USD</g:price>
      <g:availability>out of stock</g:availability>
      <g:brand>One Piece</g:brand>
    </item>
  </channel>
</rss>`;

  const result = ingestMerchantFeed(xml, {
    retailer: sampleRetailer,
    offerKeyPrefix: "crystalcommerce-feed",
    extractedAt: "2026-12-20T19:00:00.000Z",
  });

  assert.equal(result.format, "xml");
  assert.equal(result.totalRows, 2);
  assert.equal(result.acceptedCount, 2);
  assert.equal(result.subDollarCount, 1);
  assert.equal(result.offers[0]?.offerKey, "crystalcommerce-feed:xml-1:xml-1");
  assert.equal(result.offers[0]?.priceCents, 99);
  assert.equal(result.offers[0]?.inStock, true);
  assert.equal(result.offers[1]?.priceCents, 8995);
  assert.equal(result.offers[1]?.inStock, false);
  assert.equal(result.offers[1]?.title, "One Piece Booster Box & Promo");

  const xxePayload = `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><products><product><id>1</id><title>&xxe;</title></product></products>`;
  assert.throws(() => ingestMerchantFeed(xxePayload, { retailer: sampleRetailer }), /DOCTYPE and ENTITY/);
}

function testPriceAndAvailabilityHelpers() {
  assert.deepEqual(parseFeedPriceCents("$0.29"), { priceCents: 29, currency: "USD" });
  assert.deepEqual(parseFeedPriceCents("19.99"), { priceCents: 1999, currency: null });
  assert.deepEqual(parseFeedPriceCents("1,000.05 USD"), { priceCents: 100005, currency: "USD" });
  assert.equal(parseFeedPriceCents("0.00"), null);
  assert.equal(parseFeedPriceCents("-5.00"), null);
  assert.equal(parseFeedPriceCents("TBD"), null);

  assert.equal(parseFeedAvailability("in stock"), true);
  assert.equal(parseFeedAvailability("preorder"), false);
  assert.equal(parseFeedAvailability("out_of_stock"), false);
  assert.equal(parseFeedAvailability("unknown"), null);

  assert.throws(() => parseCsvRows('id,title\n1,"unterminated'), /unterminated quoted field/);
}

function main() {
  testCsvParser();
  testXmlFeedAndSecurity();
  testPriceAndAvailabilityHelpers();

}

main();

const options = { retailer: sampleRetailer };
const header = "id,variant_id,title,price,url,availability,quantity\n";
const line = "a:b,c,Test,0.01,https://fullmoongames.com/a,pre-order,5";
const csv = header + line;
const xml = '<feed><entry><id>a:b</id><variant_id>c</variant_id><title>A &#38; B</title><price>0.01 USD</price><link href="https://fullmoongames.com/b"/></entry></feed>';
const one = ingestMerchantFeed(csv, options).offers[0]!;
assert.equal(one.inStock, false);
const other = ingestMerchantFeed(xml, options).offers[0]!;
assert.equal(other.title, "A & B");
assert.equal(other.offerKey, one.offerKey);
assert.equal(ingestMerchantFeed(csv + "\n" + line.replace("a:b,c", "a,b:c"), options).acceptedCount, 2);
assert.deepEqual(parseCsvRows('id,title\r1,"multi\nline"'), [["id","title"],["1","multi\nline"]]);
for (const bad of ['a"b', '"a"b', "id,id\n1,2", "id,title\n1", "<item>", "<item><id>&unknown;</id></item>",
  "<item><id>1</id><id>2</id></item>", "<item><id><a/></id></item>", "<a>".repeat(33), "id\n1\0"]) {
  assert.throws(() => ingestMerchantFeed(bad, options));
}
for (const price of ["1 9", "1,00", "5.555", "21474836.48", "USD 1 CAD", "1e3"]) {
  assert.equal(parseFeedPriceCents(price), null);
}
for (const bad of [csv.replace("https://", "https://user@"), csv.replace("0.01", "0.01 ZZZ"),
  csv.replace("0.01", "0.01 USD").replace("quantity", "quantity,currency") + ",CAD",
  csv.replace(",5", ",-1")]) assert.equal(ingestMerchantFeed(bad, options).acceptedCount, 0);
assert.equal(ingestMerchantFeed(csv, { retailer: { ...sampleRetailer, homepageUrl: "", catalogUrl: null } }).acceptedCount, 0);
assert.throws(() => ingestMerchantFeed(csv + "\n" + line, { ...options, maxRows: 1 }), /maxRows/);
assert.throws(() => ingestMerchantFeed("<feed><item/><item/></feed>", { ...options, maxRows: 1 }), /maxRows/);
assert.throws(() => ingestMerchantFeed("é", { ...options, maxInputBytes: 1 }), /maxInputBytes/);
assert.throws(() => ingestMerchantFeed(csv, { ...options, maxRows: NaN }), /maxRows/);
assert.equal(ingestMerchantFeed(csv, { ...options, maxRows: 1, maxInputBytes: Buffer.byteLength(csv) }).acceptedCount, 1);
console.log("PASS merchant identity, strict parsing and resource boundaries");
assert.throws(() => ingestMerchantFeed("id\n" + "x".repeat(65537), options), /field size/);
assert.throws(() => ingestMerchantFeed("<item><id>" + "x".repeat(65537) + "</id></item>", options), /field size/);
assert.throws(() => ingestMerchantFeed(csv, { ...options, offerKeyPrefix: "a:b" }), /prefix/);
assert.throws(() => ingestMerchantFeed(csv, { ...options, extractedAt: "bad" }), /extraction/);
console.log("All offline merchant feed adapter tests passed.");
