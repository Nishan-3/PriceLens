import "dotenv/config";
import express, { type ErrorRequestHandler } from "express";

const app = express();
const PORT = Number(process.env.PORT || 4000);

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ success: true, message: "PriceLens API is running" });
});

const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof SyntaxError && "type" in error && error.type === "entity.parse.failed") {
    res.status(400).json({ success: false, message: "Invalid JSON" });
    return;
  }

  console.error(error);
  res.status(500).json({ success: false, message: "Internal server error" });
};

app.use(handleError);

app.listen(PORT, () => {
  console.log(`PriceLens API listening on port ${PORT}`);
});
