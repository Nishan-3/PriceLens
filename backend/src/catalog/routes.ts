import { Router, type Response } from "express";
import { AnswerStore, type Answer } from "./answers.js";
import { snapshotMode } from "./config.js";
import { catalogDetail, catalogSummary, noticeRepublish, searchCatalog, suggestCatalog } from "./repository.js";
import { catalogIdSchema, catalogSearchSchema, catalogSuggestSchema } from "./schema.js";

/** Read-only catalog routes. Mounted only with PRICELENS_LOCAL_CATALOG=1 or PRICELENS_PUBLIC_CATALOG=1. */
export const catalogRoutes = Router();

/**
 * A compact catalog only changes when it is republished, and its host may bill or cap every query, so its answers
 * are kept longer. The local catalog keeps an answer only as long as browsers are told to reuse it anyway.
 * Both are short enough that a price stops being "in stock" on time.
 */
const answers = new AnswerStore(() => (snapshotMode() ? 10 * 60_000 : 60_000));
/** Browsers may reuse an answer for a minute, and show it once more while fetching a newer one. */
const CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";

function reply(res: Response, started: number, { status, text }: Answer): void {
  // Time spent in this process and its database, to tell it apart from the network.
  res.set("Server-Timing", `app;dur=${(performance.now() - started).toFixed(1)}`);
  if (status === 200) res.set("Cache-Control", CACHE_CONTROL);
  res.status(status).type("json").send(text);
}

catalogRoutes.use((_req, _res, next) => {
  void noticeRepublish(() => answers.clear()).catch(() => undefined);
  next();
});

catalogRoutes.get("/summary", async (_req, res) => {
  const started = performance.now();
  reply(res, started, await answers.get("summary", snapshotMode(), async () => ({ status: 200, body: { success: true, data: await catalogSummary() } })));
});

catalogRoutes.get("/search", async (req, res) => {
  const started = performance.now();
  const query = catalogSearchSchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid search" });
    return;
  }
  reply(res, started, await answers.get(`search ${JSON.stringify(query.data)}`, true, async () => {
    const { items, pagination, corrected } = await searchCatalog(query.data);
    return { status: 200, body: { success: true, data: items, pagination, corrected } };
  }));
});

catalogRoutes.get("/suggestions", async (req, res) => {
  const started = performance.now();
  const query = catalogSuggestSchema.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid suggestions query" });
    return;
  }
  reply(res, started, await answers.get(`suggest ${JSON.stringify(query.data)}`, true, async () => ({ status: 200, body: { success: true, data: await suggestCatalog(query.data) } })));
});

// The local catalog reads offers live, so its product pages are never remembered, only shared while they load.
catalogRoutes.get("/items/:id", async (req, res) => {
  const started = performance.now();
  const id = catalogIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid item ID" });
    return;
  }
  reply(res, started, await answers.get(`item ${id.data}`, snapshotMode(), async () => {
    const detail = await catalogDetail(id.data);
    return detail ? { status: 200, body: { success: true, data: detail } } : { status: 404, body: { success: false, message: "Card not found" } };
  }));
});
