import type { RequestHandler } from "express";
import { findProductById, searchProducts, type Product } from "../repositories/productRepository.js";
import { productIdSchema, productQuerySchema } from "../schemas/productQuerySchema.js";

function publicProduct({ id, name, brand, model }: Product) {
  return { id, name, brand, model };
}

export const listProducts: RequestHandler = async (req, res) => {
  const query = productQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid product query" });
    return;
  }

  const { products, pagination } = await searchProducts(query.data);
  res.json({ success: true, data: products.map(publicProduct), pagination });
};

export const getProduct: RequestHandler = async (req, res) => {
  const id = productIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid product ID" });
    return;
  }

  const product = await findProductById(id.data);
  if (!product) {
    res.status(404).json({ success: false, message: "Product not found" });
    return;
  }
  res.json({ success: true, data: publicProduct(product) });
};
