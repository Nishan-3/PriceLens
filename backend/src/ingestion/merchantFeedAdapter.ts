import { SaxesParser } from "saxes";
import { normalizeGenericCatalogProduct } from "../normalizers/tcgNormalizer.js";
import type { TcgOffer } from "../types/tcgListing.js";
import { buildRetailerAllowedHosts } from "./platformDetector.js";
import type { RetailerDirectoryEntry } from "./retailerDirectory.js";

export type MerchantFeedFormat = "csv" | "xml";

export type MerchantFeedRejectionReason =
  | "MISSING_ID"
  | "MISSING_TITLE"
  | "MISSING_OR_INVALID_URL"
  | "DISALLOWED_HOST"
  | "MISSING_OR_INVALID_PRICE"
  | "NORMALIZATION_REJECTED"
  | "DUPLICATE_OFFER_KEY";

export interface MerchantFeedRowRejection {
  rowNumber: number;
  externalId: string | null;
  reason: MerchantFeedRejectionReason;
  detail: string;
}

export interface MerchantFeedIngestOptions {
  retailer: RetailerDirectoryEntry;
  format?: MerchantFeedFormat;
  fallbackCurrency?: string | null;
  offerKeyPrefix?: string;
  extractedAt?: string;
  maxRows?: number;
  maxInputBytes?: number;
}

export interface MerchantFeedIngestResult {
  format: MerchantFeedFormat;
  totalRows: number;
  acceptedCount: number;
  rejectedCount: number;
  duplicateCount: number;
  subDollarCount: number;
  offers: TcgOffer[];
  rejections: MerchantFeedRowRejection[];
}

const escapeId = (id: string) => id.replaceAll("%", "%25").replaceAll(":", "%3A");
const currencies = new Set<string>(Intl.supportedValuesOf("currency"));
const DEFAULT_MAX_ROWS = 250_000;
const DEFAULT_MAX_INPUT_BYTES = 50 * 1024 * 1024;

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^g:/, "")
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
}

function pickField(record: Record<string, string>, aliases: readonly string[]): string | undefined {
  for (const key of aliases) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * RFC-4180 CSV parser handling quoted fields, escaped quotes, embedded newlines,
 * and CRLF/LF/CR line endings without external dependencies.
 */
export function parseCsvRows(input: string, maxRows = DEFAULT_MAX_ROWS): string[][] {
  const text = stripBom(input);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let cellCount = 0;
  const finishRow = () => {
    if (field.length > 65536) throw new Error("Excessive CSV field size");
    row.push(field);
    cellCount += row.length;
    if (cellCount > 4_000_000) throw new Error("Excessive CSV cell count");
    if (row.some(cell => cell.length > 0)) {
      if (rows.length > maxRows) throw new Error("Merchant feed exceeds maxRows");
      rows.push(row);
    }
    row = [];
    field = "";
  };

  for (let i = 0; i < text.length; i++) {
    if (field.length > 65536) throw new Error("Excessive CSV field size");
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          if (i + 1 < text.length && !/[,\r\n]/.test(text[i + 1]!)) throw new Error("Malformed CSV quote");
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
      } else {
        throw new Error("Malformed CSV quote");
      }
      continue;
    }

    if (ch === ",") {
      if (row.length >= 255) throw new Error("Too many CSV columns");
      row.push(field);
      field = "";
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i++;
      }
      finishRow();
      continue;
    }

    field += ch;
  }

  if (inQuotes) {
    throw new Error("Malformed CSV feed: unterminated quoted field");
  }

  if (field.length > 0 || row.length > 0) {
    finishRow();
  }

  return rows;
}

// Accept flat merchant records only. Saxes checks nesting and decodes text without resolving external resources.
export function parseXmlFeedRecords(input: string, maxRows = DEFAULT_MAX_ROWS): Array<Record<string, string>> {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(input)) {
    throw new Error("Rejected XML feed: DOCTYPE and ENTITY declarations are not permitted");
  }
  const parser = new SaxesParser();
  const records: Array<Record<string, string>> = [];
  let depth = 0;
  let recordDepth = 0;
  let record: Record<string, string> | undefined;
  let fields = 0;
  let key = "";
  let field = "";
  parser.on("opentag", tag => {
    if (++depth > 32) throw new Error("Excessive XML depth");
    if (!record) {
      if (!/^(?:[\w-]+:)?(?:item|entry|product|offer)$/i.test(tag.name)) return;
      if (records.length >= maxRows) throw new Error("Merchant feed exceeds maxRows");
      record = Object.create(null) as Record<string, string>;
      recordDepth = depth;
      fields = 0;
      return;
    }
    if (depth !== recordDepth + 1) throw new Error("Nested XML fields are unsupported");
    if (++fields > 256) throw new Error("Too many XML fields");
    key = normalizeHeaderKey(tag.name);
    if (!key || Object.hasOwn(record, key)) throw new Error("Invalid or duplicate XML field");
    field = key === "link" ? tag.attributes.href ?? "" : "";
  });
  const append = (value: string) => {
    if (record && depth > recordDepth) field += value;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    if (record && depth === recordDepth) {
      records.push(record);
      record = undefined;
    } else if (record) {
      if (field.length > 65536) throw new Error("Excessive XML field size");
      record[key] = field.trim();
    }
    depth--;
  });
  parser.write(stripBom(input)).close();
  return records;
}

export function detectMerchantFeedFormat(content: string): MerchantFeedFormat {
  const trimmed = stripBom(content).trimStart();
  return trimmed.startsWith("<") ? "xml" : "csv";
}

/**
 * Parses feed price strings like "$0.25", "1,234.56 USD", or "USD 19.99"
 * using string digit parsing so sub-$1 amounts never suffer float drift.
 */
export function parseFeedPriceCents(
  raw: string | undefined,
): { priceCents: number; currency: string | null } | null {
  if (!raw) return null;
  const match = /^(?:([A-Z]{3})\s+)?(\$)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(?:\s+([A-Z]{3}))?$/.exec(raw.trim());
  if (!match || (match[1] && match[5])) return null;
  const currency = match[1] ?? match[5] ?? (match[2] ? "USD" : null);
  const cleaned = match[3]!.replaceAll(",", "") + (match[4] ?? "");
  const [wholePart = "0", fracPart = ""] = cleaned.split(".");
  const paddedFrac = fracPart.padEnd(2, "0");
  const whole = Number.parseInt(wholePart, 10);
  const cents = Number.parseInt(paddedFrac, 10);
  const priceCents = whole * 100 + cents;

  if (!Number.isSafeInteger(priceCents) || priceCents <= 0 || priceCents > 2147483647) {
    return null;
  }

  return { priceCents, currency };
}

export function parseFeedAvailability(raw: string | undefined): boolean | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (["in_stock", "instock", "available", "true", "yes", "1"].includes(normalized)) {
    return true;
  }
  if (["preorder", "pre_order", "backorder", "back_order", "out_of_stock", "outofstock", "sold_out", "soldout", "unavailable", "false", "no", "0"].includes(normalized)) {
    return false;
  }
  return null;
}

export function parseFeedQuantity(raw: string | undefined): number | null {
  if (!raw) return null;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw.trim())) return null;
  const cleaned = raw.trim().replace(/,/g, "");
  const qty = Number.parseInt(cleaned, 10);
  return Number.isSafeInteger(qty) && qty >= 0 && qty <= 2147483647 ? qty : null;
}

function validateProductUrl(
  rawUrl: string | undefined,
  allowedHosts: Set<string>,
): { ok: true; url: string } | { ok: false; reason: "MISSING_OR_INVALID_URL" | "DISALLOWED_HOST"; detail: string } {
  if (!rawUrl) {
    return { ok: false, reason: "MISSING_OR_INVALID_URL", detail: "Missing product URL" };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "MISSING_OR_INVALID_URL", detail: "Invalid product URL" };
  }

  if (parsed.username || parsed.password || parsed.port || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return { ok: false, reason: "MISSING_OR_INVALID_URL", detail: `Unsupported URL scheme: ${parsed.protocol}` };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!allowedHosts.has(host)) {
    return { ok: false, reason: "DISALLOWED_HOST", detail: `Host '${host}' is not registered for this retailer` };
  }

  return { ok: true, url: parsed.href };
}

function csvRowsToRecords(rows: string[][]): Array<Record<string, string>> {
  if (!rows.length) throw new Error("Missing CSV header");
  const header = rows[0]!.map(normalizeHeaderKey);
  if (header.includes("") || new Set(header).size !== header.length) throw new Error("Invalid or duplicate CSV header");
  const records: Array<Record<string, string>> = [];

  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i]!;
    if (cells.length !== header.length) throw new Error("Malformed CSV row width");
    const record: Record<string, string> = Object.create(null);
    for (let c = 0; c < header.length; c++) {
      const key = header[c];
      if (!key) continue;
      const value = (cells[c] ?? "").trim();
      if (value.length > 0 && !(key in record)) {
        record[key] = value;
      }
    }
    records.push(record);
  }

  return records;
}

/**
 * Offline, zero-network importer for authorized merchant-provided CSV or XML feeds
 * (Batch D: Lightspeed, CrystalCommerce, BigCommerce exports, custom POS feeds).
 * Preserves all legitimate cards, including sub-$1 listings and single-retailer items.
 */
export function ingestMerchantFeed(
  content: string,
  options: MerchantFeedIngestOptions,
): MerchantFeedIngestResult {
  const maxBytes = options.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
  const maxRows = options.maxRows ?? DEFAULT_MAX_ROWS;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DEFAULT_MAX_INPUT_BYTES) throw new Error("Invalid maxInputBytes");
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > DEFAULT_MAX_ROWS) throw new Error("Invalid maxRows");
  if (Buffer.byteLength(content, "utf8") > maxBytes) throw new Error("Merchant feed exceeds maxInputBytes");
  if (content.includes("\0")) throw new Error("Invalid NUL in feed");
  const format = options.format ?? detectMerchantFeedFormat(content);
  if (format !== "csv" && format !== "xml") throw new Error("Invalid feed format");
  const records = format === "xml" ? parseXmlFeedRecords(content, maxRows) : csvRowsToRecords(parseCsvRows(content, maxRows));
  const allowedHosts = buildRetailerAllowedHosts({ ...options.retailer, feedUrl: null });
  const extractedAt = options.extractedAt ?? new Date().toISOString();
  const offerKeyPrefix = options.offerKeyPrefix ?? "merchant-feed";
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(offerKeyPrefix)) throw new Error("Invalid offer key prefix");
  if (!Number.isFinite(Date.parse(extractedAt))) throw new Error("Invalid extraction time");
  const fallbackCurrency = options.fallbackCurrency ?? "USD";

  const offersByKey = new Map<string, TcgOffer>();
  const rejections: MerchantFeedRowRejection[] = [];
  let duplicateCount = 0;

  for (let idx = 0; idx < records.length; idx++) {
    const rowNumber = idx + 1;
    const record = records[idx]!;

    const externalId = pickField(record, ["id", "offer_id", "item_id", "product_id", "sku", "mpn"]);
    if (!externalId) {
      rejections.push({ rowNumber, externalId: null, reason: "MISSING_ID", detail: "Missing id/sku/offer_id" });
      continue;
    }

    const title = pickField(record, ["title", "name", "product_name"]);
    if (!title) {
      rejections.push({ rowNumber, externalId, reason: "MISSING_TITLE", detail: "Missing title/name" });
      continue;
    }

    const rawUrl = pickField(record, ["link", "url", "product_url", "permalink"]);
    const urlCheck = validateProductUrl(rawUrl, allowedHosts);
    if (!urlCheck.ok) {
      rejections.push({ rowNumber, externalId, reason: urlCheck.reason, detail: urlCheck.detail });
      continue;
    }

    const rawPrice = pickField(record, ["price", "sale_price", "unit_price", "amount"]);
    const parsedPrice = parseFeedPriceCents(rawPrice);
    if (!parsedPrice) {
      rejections.push({
        rowNumber,
        externalId,
        reason: "MISSING_OR_INVALID_PRICE",
        detail: `Invalid or non-positive price: ${rawPrice ?? "<missing>"}`,
      });
      continue;
    }

    const explicitCurrency = pickField(record, ["currency", "currency_code", "price_currency"]);
    const currency = (explicitCurrency ?? parsedPrice.currency ?? fallbackCurrency ?? "UNKNOWN").toUpperCase();
    if (!currencies.has(currency) || (parsedPrice.currency && currency !== parsedPrice.currency)) {
      rejections.push({ rowNumber, externalId, reason: "MISSING_OR_INVALID_PRICE", detail: "Invalid or conflicting currency" });
      continue;
    }
    const sku = pickField(record, ["sku", "mpn", "part_number"]) ?? null;
    const barcode = pickField(record, ["gtin", "upc", "ean", "barcode"]) ?? null;
    const imageUrl = pickField(record, ["image_link", "image_url", "image"]) ?? null;
    const description = pickField(record, ["description", "body_html", "short_description"]) ?? null;
    const productType = pickField(record, ["product_type", "category", "google_product_category"]) ?? null;
    const vendor = pickField(record, ["brand", "vendor", "game", "publisher"]) ?? null;
    const condition = pickField(record, ["condition", "card_condition"]);
    const finish = pickField(record, ["finish", "foil", "printing"]);
    const language = pickField(record, ["language", "lang"]);
    const setName = pickField(record, ["set_name", "set", "expansion"]);
    const collectorNumber = pickField(record, ["collector_number", "card_number", "number"]);
    const optionText = [condition, finish, language, setName, collectorNumber ? `#${collectorNumber}` : undefined]
      .filter((v): v is string => Boolean(v))
      .join(" ");

    const rawQuantity = pickField(record, ["quantity", "qty", "inventory_quantity", "stock_quantity"]);
    const availableQuantity = parseFeedQuantity(rawQuantity);
    const rawAvailability = pickField(record, ["availability", "in_stock", "stock_status", "available"]);
    let inStock = parseFeedAvailability(rawAvailability);
    if (inStock === null && availableQuantity !== null) {
      inStock = rawAvailability ? null : availableQuantity > 0;
    }

    if (availableQuantity === 0) inStock = false;
    const variantId = pickField(record, ["variant_id"]) ?? externalId;
    if (externalId.length > 256 || variantId.length > 256 || (rawQuantity && availableQuantity === null)) {
      rejections.push({ rowNumber, externalId, reason: "NORMALIZATION_REJECTED", detail: "Invalid identity length or quantity" });
      continue;
    }
    const tags = [productType, vendor, setName].filter((v): v is string => Boolean(v));

    const normalized = normalizeGenericCatalogProduct({
      retailerSlug: options.retailer.slug,
      retailerName: options.retailer.name,
      offerKeyPrefix,
      externalProductId: externalId,
      title,
      productUrl: urlCheck.url,
      bodyHtml: description,
      vendor,
      productType,
      tags,
      collectionHint: productType ?? vendor ?? null,
      fallbackCurrency: currency,
      extractedAt,
      variants: [
        {
          externalVariantId: variantId,
          title: null,
          optionText: optionText || null,
          sku,
          barcode,
          priceCents: parsedPrice.priceCents,
          currency,
          inStock,
          availableQuantity,
          variantUrl: urlCheck.url,
          imageUrl: imageUrl && /^https?:\/\//i.test(imageUrl) ? imageUrl : null,
        },
      ],
    });

    if (normalized.length === 0) {
      rejections.push({
        rowNumber,
        externalId,
        reason: "NORMALIZATION_REJECTED",
        detail: "Normalized offer failed schema validation",
      });
      continue;
    }

    const offer = normalized[0]!;
    // Escape the tuple delimiter without changing the raw merchant IDs.
    offer.offerKey = [offerKeyPrefix, escapeId(externalId), escapeId(variantId)].join(":");
    if (offersByKey.has(offer.offerKey)) {
      duplicateCount++;
      rejections.push({
        rowNumber,
        externalId,
        reason: "DUPLICATE_OFFER_KEY",
        detail: `Duplicate offerKey '${offer.offerKey}'`,
      });
      continue;
    }

    offersByKey.set(offer.offerKey, offer);
  }

  const offers = [...offersByKey.values()];
  const subDollarCount = offers.filter(offer => offer.priceCents < 100).length;

  return {
    format,
    totalRows: records.length,
    acceptedCount: offers.length,
    rejectedCount: rejections.length,
    duplicateCount,
    subDollarCount,
    offers,
    rejections,
  };
}
