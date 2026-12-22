import { z } from "zod";

const MAX_PG_BIGINT = 9223372036854775807n;

const nonEmptyText = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(value => !value.includes("\0"), "Null bytes are not allowed");

const optionalSearchText = z.preprocess(
  value => {
    if (typeof value !== "string") return value;
    const normalized = value.trim().replace(/\s+/g, " ");
    return normalized.length === 0 ? undefined : normalized;
  },
  z
    .string()
    .min(1)
    .max(200)
    .refine(value => !value.includes("\0"), "Null bytes are not allowed")
    .optional(),
);

const suggestionQueryText = z
  .string()
  .refine(value => !value.includes("\0"), "Null bytes are not allowed")
  .transform(value => value.trim().replace(/\s+/g, " "))
  .pipe(z.string().min(2, "Query must contain at least 2 characters").max(120));

const positiveInteger = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.int().positive());

const nonNegativeInteger = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .transform(Number)
  .pipe(z.int().nonnegative().max(Number.MAX_SAFE_INTEGER));

const booleanFlag = z
  .string()
  .trim()
  .toLowerCase()
  .refine(value => value === "true" || value === "false", "Expected boolean 'true' or 'false'")
  .transform(value => value === "true");

const upperEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .trim()
    .min(1)
    .transform(value => value.toUpperCase())
    .pipe(z.enum(values));

const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/);

const historyCurrencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^([A-Z]{3}|UNKNOWN)$/);

const gameFilter = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .transform(value => value.toUpperCase().replace(/[\s-]+/g, "_"))
  .pipe(z.string().regex(/^[A-Z0-9_]+$/))
  .refine(value => value !== "UNKNOWN", "UNKNOWN is not a canonical game");

export const cardIdSchema = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .pipe(
    z.string().refine(value => BigInt(value) <= MAX_PG_BIGINT, "ID exceeds PostgreSQL BIGINT range"),
  );

export const cardDomainEnum = upperEnum(["TCG", "SPORTS", "NON_SPORTS"] as const);
export const marketEnum = upperEnum(["US", "ALL"] as const);
export type CardMarket = z.infer<typeof marketEnum>;
export const cardCategoryEnum = upperEnum(["SINGLE", "SEALED"] as const);
export const cardConditionEnum = upperEnum(["NM", "LP", "MP", "HP", "DMG", "SEALED", "UNKNOWN"] as const);
export const comparableConditionEnum = upperEnum(["NM", "LP", "MP", "HP", "DMG", "SEALED"] as const);
export const gradingCompanyEnum = upperEnum(["PSA", "BGS", "CGC", "SGC", "TAG", "ACE", "OTHER"] as const);

export const cardSortEnum = z.enum([
  "available_first",
  "relevance",
  "name_asc",
  "name_desc",
  "price_asc",
  "price_desc",
  "offers_desc",
  "newest",
  "id_asc",
  "id_desc",
]);

export const cardSearchQuerySchema = z
  .strictObject({
    q: optionalSearchText,
    search: optionalSearchText,
    domain: cardDomainEnum.optional(),
    game: gameFilter.optional(),
    franchise: nonEmptyText.optional(),
    series: nonEmptyText.optional(),
    category: cardCategoryEnum.optional(),
    set: nonEmptyText.optional(),
    collectorNumber: nonEmptyText.optional(),
    rarity: nonEmptyText.optional(),
    edition: nonEmptyText.optional(),
    condition: cardConditionEnum.optional(),
    language: nonEmptyText.optional(),
    finish: nonEmptyText.optional(),
    isGraded: booleanFlag.optional(),
    gradingCompany: gradingCompanyEnum.optional(),
    grade: nonEmptyText.optional(),
    retailer: nonEmptyText.optional(),
    retailerId: cardIdSchema.optional(),
    inStockOnly: booleanFlag.optional(),
    inStock: booleanFlag.optional(),
    minPriceCents: nonNegativeInteger.optional(),
    maxPriceCents: nonNegativeInteger.optional(),
    currency: currencyCode.optional(),
    isPromo: booleanFlag.optional(),
    page: positiveInteger.default(1),
    limit: positiveInteger.pipe(z.int().max(100)).default(20),
    sort: cardSortEnum.optional(),
    market: marketEnum.default("US"),
  })
  .refine(
    ({ q, search }) => q === undefined || search === undefined || q === search,
    "Conflicting q and search parameters",
  )
  .refine(
    ({ inStock, inStockOnly }) => inStock === undefined || inStockOnly === undefined || inStock === inStockOnly,
    "Conflicting inStock and inStockOnly parameters",
  )
  .refine(
    ({ minPriceCents, maxPriceCents }) =>
      minPriceCents === undefined || maxPriceCents === undefined || minPriceCents <= maxPriceCents,
    "minPriceCents must be less than or equal to maxPriceCents",
  )
  .refine(
    ({ isGraded, gradingCompany, grade }) => !(isGraded === false && (gradingCompany !== undefined || grade !== undefined)),
    "gradingCompany and grade cannot be specified when isGraded=false",
  )
  .refine(
    ({ retailer, retailerId }) => retailer === undefined || retailerId === undefined || retailer === retailerId,
    "Conflicting retailer and retailerId parameters",
  )
  .refine(({ page, limit }) => Number.isSafeInteger((page - 1) * limit) && (page - 1) * limit <= 1_000_000, {
    message: "Pagination offset exceeds allowed bounds",
  });

export const cardVariantsQuerySchema = z
  .strictObject({
    language: nonEmptyText.optional(),
    finish: nonEmptyText.optional(),
    inStockOnly: booleanFlag.optional(),
    page: positiveInteger.default(1),
    limit: positiveInteger.pipe(z.int().max(100)).default(50),
    sort: z.enum(["id_asc", "language_asc", "price_asc", "offers_desc"]).default("id_asc"),
    market: marketEnum.default("US"),
  })
  .refine(({ page, limit }) => Number.isSafeInteger((page - 1) * limit), "Invalid pagination");

export const cardOffersQuerySchema = z
  .strictObject({
    variantId: cardIdSchema.optional(),
    language: nonEmptyText.optional(),
    finish: nonEmptyText.optional(),
    edition: nonEmptyText.optional(),
    condition: comparableConditionEnum.optional(),
    isGraded: booleanFlag.optional(),
    gradingCompany: gradingCompanyEnum.optional(),
    grade: nonEmptyText.optional(),
    currency: currencyCode.optional(),
    includeIneligible: booleanFlag.default(true),
    includeUnavailable: booleanFlag.default(true),
    market: marketEnum.default("US"),
  })
  .refine(
    ({ isGraded, gradingCompany, grade }) => !(isGraded === false && (gradingCompany !== undefined || grade !== undefined)),
    "gradingCompany and grade cannot be specified when isGraded=false",
  );

export const cardPriceHistoryQuerySchema = z
  .strictObject({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    variantId: cardIdSchema.optional(),
    retailerId: cardIdSchema.optional(),
    retailer: nonEmptyText.optional(),
    currency: historyCurrencyCode.optional(),
    page: positiveInteger.default(1),
    limit: positiveInteger.pipe(z.int().max(100)).default(50),
    sort: z.enum(["observed_desc", "observed_asc"]).default("observed_desc"),
    market: marketEnum.default("US"),
  })
  .refine(
    ({ retailer, retailerId }) => retailer === undefined || retailerId === undefined || retailer === retailerId,
    "Conflicting retailer and retailerId parameters",
  )
  .refine(
    ({ from, to }) => !from || !to || new Date(from) <= new Date(to),
    "from timestamp must be before or equal to to timestamp",
  )
  .refine(
    ({ page, limit }) => Number.isSafeInteger((page - 1) * limit) && (page - 1) * limit <= 100_000,
    "Pagination offset exceeds allowed bounds",
  );

export const cardSuggestionsQuerySchema = z.strictObject({
  q: suggestionQueryText,
  domain: cardDomainEnum.optional(),
  game: gameFilter.optional(),
  category: cardCategoryEnum.optional(),
  limit: positiveInteger.pipe(z.int().max(8)).default(8),
  market: marketEnum.default("US"),
});

export const cardMarketQuerySchema = z.strictObject({
  market: marketEnum.default("US"),
});

export type CardSearchQuery = z.infer<typeof cardSearchQuerySchema>;
export type CardSuggestionsQuery = z.infer<typeof cardSuggestionsQuerySchema>;
export type CardVariantsQuery = z.infer<typeof cardVariantsQuerySchema>;
export type CardOffersQuery = z.infer<typeof cardOffersQuerySchema>;
export type CardPriceHistoryQuery = z.infer<typeof cardPriceHistoryQuerySchema>;
