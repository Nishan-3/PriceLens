import type { z } from "zod";
import type {
  collectibleDomainSchema,
  productCategorySchema,
  tcgGameSchema,
  tcgOfferSchema,
} from "../schemas/tcgListingSchema.js";

export type CollectibleDomain = z.infer<typeof collectibleDomainSchema>;
export type TcgGame = z.infer<typeof tcgGameSchema>;
export type ProductCategory = z.infer<typeof productCategorySchema>;
export type TcgOffer = z.infer<typeof tcgOfferSchema>;
