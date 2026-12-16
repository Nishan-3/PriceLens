import { productListingSchema } from "../schemas/productListingSchema.js";
import type { ProductListing } from "../types/productListing.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function parseCents(amount: unknown): number | undefined {
  if (typeof amount !== "string" && typeof amount !== "number") return undefined;
  const decimal = String(amount);
  if (!/^\d+(?:\.\d{1,2})?$/.test(decimal)) return undefined;

  // Combine decimal digits before conversion, avoiding floating-point multiplication.
  const [whole, fraction = ""] = decimal.split(".");
  const cents = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

// null means unknown shipping. undefined signals an invalid explicit rate.
function shippingCents(details: unknown): number | null | undefined {
  const options = asArray(details);
  const option = options[0];
  if (options.length !== 1 || !isRecord(option)) return null;
  const rate = option.shippingRate;
  if (rate == null) return null;
  if (isRecord(rate) && rate.currency != null && rate.currency !== "USD") return undefined;
  const amount = isRecord(rate) ? rate.value : rate;
  if (amount == null) return null;
  const cents = parseCents(amount);
  if (cents === undefined) return undefined;

  // Without a customer destination, even a zero rate may not apply.
  return option.shippingDestination != null ? null : cents;
}

function schemaTerm(value: unknown): string | undefined {
  return text(value)?.replace(/^https?:\/\/schema\.org\//, "");
}

function stock(value: unknown): ProductListing["inStock"] {
  switch (schemaTerm(value)) {
    case "InStock":
    case "LimitedAvailability":
      return true;
    case "OutOfStock":
    case "SoldOut":
    case "Discontinued":
    case "BackOrder":
    case "PreOrder":
    case "PreSale":
      return false;
    default:
      return null;
  }
}

function condition(value: unknown): ProductListing["condition"] {
  switch (schemaTerm(value)) {
    case "NewCondition": return "NEW";
    case "UsedCondition": return "USED";
    case "RefurbishedCondition": return "REFURBISHED";
    default: return "UNKNOWN";
  }
}

export function normalizeProduct(
  product: Record<string, unknown>,
  extractedAt: string,
): ProductListing[] {
  const listings: ProductListing[] = [];
  const brand = product.brand;
  const color = text(product.color);
  const imageUrl = asArray(product.image).find(
    (image) => productListingSchema.shape.imageUrl.safeParse(image).success && image !== null,
  );

  for (const offer of asArray(product.offers)) {
    if (!isRecord(offer) || offer.priceCurrency !== "USD") continue;
    if (offer["@type"] !== undefined && !asArray(offer["@type"]).includes("Offer")) continue;

    const result = productListingSchema.safeParse({
      title: product.name,
      brand: text(isRecord(brand) ? brand.name : brand),
      model: text(product.model),
      color,
      priceCents: parseCents(offer.price),
      currency: offer.priceCurrency,
      shippingCents: shippingCents(offer.shippingDetails),
      inStock: stock(offer.availability),
      retailer: isRecord(offer.seller) ? offer.seller.name : undefined,
      url: offer.url,
      condition: condition(offer.itemCondition),
      imageUrl: imageUrl ?? null,
      extractedAt,
    });
    if (result.success) listings.push(result.data);
  }

  return listings;
}
