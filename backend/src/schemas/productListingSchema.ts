import { z } from "zod";

const nonEmptyString = z.string().trim().min(1);
const cents = z.int().nonnegative();
const httpUrl = z.url({ protocol: /^https?$/ });

export const productListingSchema = z.object({
  title: nonEmptyString,
  brand: z.string().nullable(),
  model: z.string().nullable(),
  color: nonEmptyString.nullable(),
  priceCents: cents,
  currency: z.string().regex(/^[A-Z]{3}$/),
  shippingCents: cents.nullable(),
  inStock: z.boolean().nullable(),
  retailer: nonEmptyString,
  url: httpUrl,
  condition: z.enum(["NEW", "USED", "REFURBISHED", "UNKNOWN"]),
  imageUrl: httpUrl.nullable(),
  extractedAt: z.iso.datetime({ offset: true }),
});
