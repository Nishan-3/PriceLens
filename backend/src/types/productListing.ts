import type { z } from "zod";
import type { productListingSchema } from "../schemas/productListingSchema.js";

export type ProductListing = z.infer<typeof productListingSchema>;
