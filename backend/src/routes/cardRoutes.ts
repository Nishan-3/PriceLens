import { Router } from "express";
import {
  getCard,
  getCardOffers,
  getCardPriceHistory,
  getCardStats,
  getCardSuggestions,
  getCardVariants,
  listCards,
} from "../controllers/cardController.js";

export const cardRoutes = Router();

cardRoutes.get("/", listCards);
cardRoutes.get("/stats", getCardStats);
cardRoutes.get("/suggestions", getCardSuggestions);
cardRoutes.get("/:id", getCard);
cardRoutes.get("/:id/variants", getCardVariants);
cardRoutes.get("/:id/offers", getCardOffers);
cardRoutes.get("/:id/price-history", getCardPriceHistory);
