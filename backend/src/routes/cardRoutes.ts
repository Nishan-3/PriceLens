import { Router } from "express";
import {
  getCard,
  getCardOffers,
  getCardPriceHistory,
  getCardVariants,
  listCards,
} from "../controllers/cardController.js";

export const cardRoutes = Router();

cardRoutes.get("/", listCards);
cardRoutes.get("/:id", getCard);
cardRoutes.get("/:id/variants", getCardVariants);
cardRoutes.get("/:id/offers", getCardOffers);
cardRoutes.get("/:id/price-history", getCardPriceHistory);
