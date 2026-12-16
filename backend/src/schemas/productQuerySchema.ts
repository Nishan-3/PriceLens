import { z } from "zod";

const filter = z.string().trim().min(1).refine(value => !value.includes("\0"));
const positiveInteger = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.int().positive());

export const productQuerySchema = z.strictObject({
  search: filter.optional(),
  brand: filter.optional(),
  page: positiveInteger.default(1),
  limit: positiveInteger.pipe(z.number().max(100)).default(20),
}).refine(({ page, limit }) => Number.isSafeInteger((page - 1) * limit));

export const productIdSchema = z.string().regex(/^[1-9]\d{0,18}$/).pipe(
  z.string().refine(value => BigInt(value) <= 9223372036854775807n),
);
