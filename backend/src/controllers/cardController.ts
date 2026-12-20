import type { RequestHandler } from "express";
import {
  findCardById,
  findCardOfferCandidates,
  findCardPriceHistory,
  findCardVariants,
  getCardCatalogStats,
  getCardSearchSuggestions,
  searchCards,
} from "../repositories/cardRepository.js";
import {
  cardIdSchema,
  cardMarketQuerySchema,
  cardOffersQuerySchema,
  cardPriceHistoryQuerySchema,
  cardSearchQuerySchema,
  cardSuggestionsQuerySchema,
  cardVariantsQuerySchema,
} from "../schemas/cardQuerySchema.js";
import { buildCardOffersComparison } from "../services/cardComparisonService.js";

export const getCardStats: RequestHandler = async (req, res) => {
  const query = cardMarketQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid card stats query" });
    return;
  }

  // Temporary protection for the full-catalog query on production-sized data.
  if (query.data.market === "ALL") {
    res.set("Cache-Control", "no-store").status(503).json({
      success: false,
      message: "All-market card statistics are temporarily unavailable. Use market=US.",
    });
    return;
  }

  const stats = await getCardCatalogStats(undefined, query.data.market);
  res.json({ success: true, data: stats });
};

export const getCardSuggestions: RequestHandler = async (req, res) => {
  const parsed = cardSuggestionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid card suggestions query" });
    return;
  }

  const result = await getCardSearchSuggestions(parsed.data);
  res.json({ success: true, data: result });
};

export const listCards: RequestHandler = async (req, res) => {
  const parsed = cardSearchQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid card search query" });
    return;
  }

  const { cards, pagination } = await searchCards(parsed.data);
  res.json({ success: true, data: cards, pagination });
};

export const getCard: RequestHandler = async (req, res) => {
  const id = cardIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid card ID" });
    return;
  }

  const query = cardMarketQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid card query" });
    return;
  }

  const card = await findCardById(id.data, undefined, query.data.market);
  if (!card) {
    res.status(404).json({ success: false, message: "Card not found" });
    return;
  }

  res.json({ success: true, data: card });
};

export const getCardVariants: RequestHandler = async (req, res) => {
  const id = cardIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid card ID" });
    return;
  }

  const query = cardVariantsQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid card variants query" });
    return;
  }

  const result = await findCardVariants(id.data, query.data);
  if (!result) {
    res.status(404).json({ success: false, message: "Card not found" });
    return;
  }

  res.json({
    success: true,
    data: result.variants,
    cardId: result.cardId,
    pagination: result.pagination,
  });
};

export const getCardOffers: RequestHandler = async (req, res) => {
  const id = cardIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid card ID" });
    return;
  }

  const query = cardOffersQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid card offers query" });
    return;
  }

  const found = await findCardOfferCandidates(id.data, query.data);
  if (!found) {
    res.status(404).json({ success: false, message: "Card not found" });
    return;
  }

  const comparison = buildCardOffersComparison(found.card, found.candidates, query.data);
  res.json({ success: true, data: comparison });
};

export const getCardPriceHistory: RequestHandler = async (req, res) => {
  const id = cardIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid card ID" });
    return;
  }

  const query = cardPriceHistoryQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid price history query" });
    return;
  }

  const history = await findCardPriceHistory(id.data, query.data);
  if (!history) {
    res.status(404).json({ success: false, message: "Card not found" });
    return;
  }

  res.json({
    success: true,
    data: {
      card: history.card,
      summary: history.summary,
      observations: history.observations,
    },
    pagination: history.pagination,
  });
};
