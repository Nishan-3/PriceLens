import { Router } from "express";
import { snapshotMode } from "./config.js";
import { catalogDetail, catalogSummary, searchCatalog, suggestCatalog } from "./repository.js";
import { catalogIdSchema, catalogSearchSchema, catalogSuggestSchema } from "./schema.js";

/** Read-only catalog routes. Mounted only with PRICELENS_LOCAL_CATALOG=1 or PRICELENS_PUBLIC_CATALOG=1. */
export const catalogRoutes = Router();

/**
 * A compact catalog only changes when it is republished, and its host may bill or cap every query, so
 * repeated requests are answered from memory. Short enough that a price stops being "in stock" on time.
 */
const CACHE_MS = 10 * 60_000;
const CACHE_ENTRIES = 2_000;
const cache = new Map<string, { at: number; body: unknown }>();
catalogRoutes.use((req, res, next) => {
  if (!snapshotMode() || req.method !== "GET") return next();
  const hit = cache.get(req.url);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    res.set("Cache-Control", "private, max-age=60").json(hit.body);
    return;
  }
  const json = res.json.bind(res);
  res.json = body => {
    if (res.statusCode === 200) {
      cache.delete(req.url);
      if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(req.url, { at: Date.now(), body });
    }
    return json(body);
  };
  next();
});

catalogRoutes.get("/summary", async (_req, res) => {
  res.set("Cache-Control", "private, max-age=60").json({ success: true, data: await catalogSummary() });
});

catalogRoutes.get("/search", async (req, res) => {
  const query = catalogSearchSchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid search" });
    return;
  }
  const { items, pagination } = await searchCatalog(query.data);
  res.set("Cache-Control", "private, max-age=60").json({ success: true, data: items, pagination });
});

catalogRoutes.get("/suggestions", async (req, res) => {
  const query = catalogSuggestSchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid suggestions query" });
    return;
  }
  res.set("Cache-Control", "private, max-age=300").json({ success: true, data: await suggestCatalog(query.data) });
});

catalogRoutes.get("/items/:id", async (req, res) => {
  const id = catalogIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid item ID" });
    return;
  }
  const detail = await catalogDetail(id.data);
  if (!detail) {
    res.status(404).json({ success: false, message: "Card not found" });
    return;
  }
  res.set("Cache-Control", "no-store").json({ success: true, data: detail });
});
