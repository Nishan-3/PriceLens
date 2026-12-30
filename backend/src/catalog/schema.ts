import { z } from "zod";

const int = (min: number, max: number) => z.string().regex(/^\d{1,16}$/).transform(Number).pipe(z.int().min(min).max(max));
const text = z.string().max(200).refine(v => !v.includes("\0")).transform(v => v.trim().replace(/\s+/g, " "));
const flag = z.enum(["true", "false"]).transform(v => v === "true");

export const catalogSearchSchema = z
  .strictObject({
    q: text.optional(),
    domain: z.enum(["TCG", "SPORTS", "NON_SPORTS"]).optional(),
    game: z.string().regex(/^[A-Z0-9_]{2,40}$/).optional(),
    category: z.enum(["SINGLE", "SEALED"]).optional(),
    set: text.optional(),
    /** A raw condition, or a grading company for graded copies. */
    condition: z.enum(["NM", "LP", "MP", "HP", "DMG", "SEALED", "UNKNOWN", "PSA", "BGS", "CGC", "SGC", "TAG", "ACE", "OTHER"]).optional(),
    /** How this copy was printed. FOIL reads the store's own title; card lists do not say it per card. */
    printing: z.enum(["FOIL", "BORDERLESS", "EXTENDED", "SHOWCASE", "FULL_ART", "SERIALIZED", "PROMO"]).optional(),
    minStores: int(1, 1000).optional(),
    inStock: flag.optional(),
    minPriceCents: int(0, Number.MAX_SAFE_INTEGER).optional(),
    maxPriceCents: int(0, Number.MAX_SAFE_INTEGER).optional(),
    sort: z.enum(["relevance", "popular", "price_asc", "price_desc", "name_asc"]).optional(),
    page: int(1, 1_000_000).default(1),
    limit: int(1, 60).default(24),
  })
  .refine(q => q.minPriceCents === undefined || q.maxPriceCents === undefined || q.minPriceCents <= q.maxPriceCents);

export const catalogSuggestSchema = z.strictObject({ q: text.pipe(z.string().min(2)), limit: int(1, 10).default(6) });
export const catalogIdSchema = z.string().regex(/^s?[1-9]\d{0,17}$/);

export type CatalogSearchQuery = z.output<typeof catalogSearchSchema>;
export type CatalogSuggestQuery = z.output<typeof catalogSuggestSchema>;
