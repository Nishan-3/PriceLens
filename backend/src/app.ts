import express, { type ErrorRequestHandler } from "express";
import { cardRoutes } from "./routes/cardRoutes.js";
import { productRoutes } from "./routes/productRoutes.js";

export const app = express();

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ success: true, message: "PriceLens API is running" });
});

app.use("/api/products", productRoutes);
app.use("/api/cards", cardRoutes);

const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof SyntaxError && "type" in error && error.type === "entity.parse.failed") {
    res.status(400).json({ success: false, message: "Invalid JSON" });
    return;
  }

  if (error instanceof URIError) {
    res.status(400).json({ success: false, message: "Invalid request URI" });
    return;
  }

  console.error("Unhandled request error");
  res.status(500).json({ success: false, message: "Internal server error" });
};

app.use(handleError);
