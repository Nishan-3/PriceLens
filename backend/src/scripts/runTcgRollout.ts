import "dotenv/config";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { isIndexableDiscoveryStatus, type PlatformVerificationResult } from "../ingestion/platformDetector.js";
import {
  importRetailerDirectoryToDb,
  loadRetailerDirectory,
  writeRetailerRegistrySnapshot,
  type RetailerDirectoryEntry,
} from "../ingestion/retailerDirectory.js";
import { ShopifyAdapter, type PageEtagEntry, type PaginationStatus } from "../ingestion/shopifyAdapter.js";
import { runRetailerCatalogIngestion, type CatalogRunOutcome } from "../ingestion/tcgCatalogRunner.js";
import { PoliteHttpClient, runWithBoundedConcurrency } from "../ingestion/tcgHttpClient.js";
import {
  loadAllCatalogCheckpoints,
  loadRetailerDiscoveryCache,
  type CachedRetailerDiscovery,
  type CatalogScanCheckpoint,
} from "../services/tcgPersistenceService.js";
import type { TcgOffer } from "../types/tcgListing.js";

export interface RolloutStoreState {
  sourceRowNumber: number | null;
  name: string;
  slug: string;
  normalizedDomain: string;
  platform: PlatformVerificationResult["platform"];
  status: PlatformVerificationResult["status"];
  detectedFramework?: string | undefined;
  sitemaps?: string[] | undefined;
  discoveryEndpoint: string | null;
  currency: string | null;
  paginationStatus: PaginationStatus | null;
  effectivePageSize: number | null;
  pagesFetched: number;
  notModifiedPages: number;
  rawProductsCount: number;
  offersCount: number;
  nextPage: number;
  nextCursor: string | null;
  pageEtags?: Record<string, PageEtagEntry> | undefined;
  reason: string;
  checkedAt: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, "../..");
const defaultSourceFile = path.join(backendRoot, "docs", "retailer_source.md");
const registrySnapshotPath = path.join(backendRoot, "data", "retailer_registry.json");
const disposableStatePath = path.join(backendRoot, "data", "rollout_state.json");
const persistentStatePath = path.join(backendRoot, "data", "persistent_rollout_state.json");

const args = process.argv.slice(2);
const persistMode = args.includes("--persist");
const withTestDb = args.includes("--with-test-db");
const retryUnresolved = args.includes("--retry-unresolved");
const retryFailed = args.includes("--retry-failed");
const resumeMode = args.includes("--resume");
const refreshMode = args.includes("--refresh");
const forceRestart = args.includes("--force-restart");

if (persistMode && withTestDb) {
  throw new Error("Cannot combine --persist and --with-test-db in the same run.");
}

const rolloutStatePath = persistMode ? persistentStatePath : disposableStatePath;

function intFlag(name: string, fallback: number): number {
  const idx = args.indexOf(name);
  const raw = idx !== -1 ? args[idx + 1] : undefined;
  const parsed = raw ? Number(raw) : fallback;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function optionalIntFlag(name: string): number | null {
  const idx = args.indexOf(name);
  const raw = idx !== -1 ? args[idx + 1] : undefined;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function stringFlag(name: string): string | null {
  const idx = args.indexOf(name);
  const raw = idx !== -1 ? args[idx + 1] : undefined;
  return raw ? raw.trim() : null;
}

function assertSafePersistentTarget(rawDbUrl: string | undefined): { hostLabel: string; dbName: string } {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing --persist while NODE_ENV=production.");
  }
  if (!rawDbUrl?.trim()) {
    throw new Error("DATABASE_URL is required for --persist mode.");
  }
  const parsed = new URL(rawDbUrl);
  const host = parsed.hostname.toLowerCase();
  const isLocalHost = host === "" || host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!isLocalHost) {
    throw new Error(`Refusing --persist on non-local PostgreSQL host "${host}".`);
  }
  const dbName = parsed.pathname.replace(/^\/+/, "");
  if (!dbName || /prod|live|staging/i.test(dbName)) {
    throw new Error(`Refusing --persist on non-development database "${dbName || "<empty>"}".`);
  }
  return { hostLabel: host || "local-socket", dbName };
}

const explicitFiles: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--file" && args[i + 1]) {
    explicitFiles.push(path.resolve(args[++i]!));
  }
}
const files = explicitFiles.length > 0 ? explicitFiles : [defaultSourceFile];
const batchSize = intFlag("--batch-size", 12);
const concurrency = persistMode ? Math.min(6, intFlag("--concurrency", 6)) : intFlag("--concurrency", 6);
const maxPages = intFlag("--max-pages", 10);
const pageSize = Math.min(250, intFlag("--page-size", 250));
const maxRequestsBudget = optionalIntFlag("--max-requests");
const maxStoresLimit = optionalIntFlag("--max-stores");
const storeFilterRaw = stringFlag("--stores");
const selectiveEnrichLimit = args.includes("--enrich-limit") ? intFlag("--enrich-limit", 2) : 0;

function findPsql(): string {
  for (const candidate of [
    "/Applications/Postgres.app/Contents/Versions/18/bin/psql",
    "psql",
  ]) {
    const check = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (check.status === 0) return candidate;
  }
  throw new Error("psql binary not found");
}

function applyMigration(psql: string, base: URL, dbName: string, relPath: string): void {
  const res = spawnSync(psql, ["-X", "-v", "ON_ERROR_STOP=1", "-f", path.join(backendRoot, relPath)], {
    encoding: "utf8",
    env: {
      ...process.env,
      PGHOST: base.hostname || "localhost",
      PGPORT: base.port || "5432",
      PGUSER: decodeURIComponent(base.username),
      PGPASSWORD: decodeURIComponent(base.password),
      PGDATABASE: dbName,
    },
  });
  if (res.status !== 0) {
    throw new Error(`Failed applying ${relPath}: ${res.stderr}`);
  }
}

function countBy<T>(items: readonly T[], keyFn: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const key = keyFn(item);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function classifyAdapterGroup(state: RolloutStoreState): string {
  if (state.status === "BLOCKED") {
    if (state.reason.includes("ROBOTS_DISALLOWED")) return "BLOCKED: robots.txt Disallow";
    if (state.reason.includes("anti-bot") || state.reason.includes("FORBIDDEN")) return "BLOCKED: Anti-bot / HTTP 403";
    return "BLOCKED: Other Rate/Access Limit";
  }
  if (state.status === "UNREACHABLE_OR_ERROR") {
    if (state.reason.includes("Cross-host redirect")) return "ERROR: Cross-host Redirect";
    if (state.reason.includes("404")) return "ERROR: HTTP 404";
    return "ERROR: Network / Timeout";
  }
  if (state.detectedFramework && state.detectedFramework !== "UNKNOWN") {
    return `ADAPTER: ${state.detectedFramework}`;
  }
  if (state.platform !== "UNKNOWN") {
    return `ADAPTER: ${state.platform}`;
  }
  return "ADAPTER: Custom / Unknown HTML";
}

const parsedDirectory = loadRetailerDirectory(files);
assert.ok(parsedDirectory.deduplicatedCount > 0, "Expected at least one unique retailer in supplied file(s)");
writeRetailerRegistrySnapshot(registrySnapshotPath, parsedDirectory);

console.log("=== DIRECTORY IMPORT (EXPLICIT FILE SCOPE) ===");
console.log("Target mode:", persistMode ? "PERSISTENT (--persist)" : withTestDb ? "DISPOSABLE_TEST_DB (--with-test-db)" : "DRY_RUN");
console.log("Source files:", files);
console.log(
  `Header claimed: ${parsedDirectory.claimedTotal ?? "N/A"} | Actual rows parsed: ${parsedDirectory.rawRowCount} | Unique deduplicated stores: ${parsedDirectory.deduplicatedCount} | Duplicates merged: ${parsedDirectory.duplicateCount}`,
);
console.log("UNKNOWN links preserved:", parsedDirectory.unknownCounts);

let previousStores: RolloutStoreState[] = [];
if (existsSync(rolloutStatePath)) {
  const previousState = JSON.parse(readFileSync(rolloutStatePath, "utf8")) as { stores?: RolloutStoreState[] };
  previousStores = previousState.stores ?? [];
}
const previousByDomain = new Map(previousStores.map(s => [s.normalizedDomain, s]));

let activeDbPool: pg.Pool | null = null;
let testDbAdmin: pg.Client | null = null;
let testDbName: string | null = null;
const retailerIdBySlug = new Map<string, string>();
let importedRetailerCount = 0;
let dbDiscoveryCache = new Map<string, CachedRetailerDiscovery>();
let dbCheckpointsByRetailerId = new Map<string, CatalogScanCheckpoint>();

if (persistMode) {
  const target = assertSafePersistentTarget(process.env.DATABASE_URL);
  console.log(`\n=== CONNECTING TO PERSISTENT POSTGRESQL (${target.hostLabel}/${target.dbName}) ===`);
  activeDbPool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: Math.max(4, concurrency + 2),
  });

  const schemaCheck = await activeDbPool.query<{ ok: boolean }>(
    `SELECT (to_regclass('public.tcg_items') IS NOT NULL
        AND to_regclass('public.catalog_scan_checkpoints') IS NOT NULL
        AND EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public'
          AND table_name='listings' AND column_name='collectible_domain')
        AND EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.retailers'::regclass
          AND conname='retailers_discovery_status_check' AND pg_get_constraintdef(oid) LIKE '%ADAPTER_INDEXABLE%')) AS ok`,
  );
  if (!schemaCheck.rows[0]?.ok) {
    throw new Error("Persistent database is missing required migrations 003–006 (tcg_items / catalog_scan_checkpoints).");
  }

  const imported = await importRetailerDirectoryToDb(files, activeDbPool);
  importedRetailerCount = imported.persistedCount;
  for (const r of imported.retailers) {
    retailerIdBySlug.set(r.slug, r.id);
  }
  for (const entry of parsedDirectory.entries) {
    const id = retailerIdBySlug.get(entry.slug);
    if (!id) continue;
    await activeDbPool.query(
      `UPDATE retailers SET catalog_url = COALESCE($2, catalog_url), exact_product_url = COALESCE($3, exact_product_url), feed_url = COALESCE($4, feed_url) WHERE id = $1::bigint`,
      [id, entry.catalogUrl, entry.exactProductUrl, entry.feedUrl],
    );
  }
  dbDiscoveryCache = await loadRetailerDiscoveryCache(activeDbPool);
  dbCheckpointsByRetailerId = await loadAllCatalogCheckpoints(activeDbPool);
} else if (withTestDb) {
  console.log("\n=== SETTING UP DISPOSABLE POSTGRESQL DATABASE (001–006) ===");
  const baseUrl = new URL(process.env.DATABASE_URL!);
  testDbName = `pricelens_rollout_${Date.now()}`;
  const adminUrl = new URL(baseUrl);
  adminUrl.pathname = "/postgres";
  testDbAdmin = new pg.Client({ connectionString: adminUrl.href });
  await testDbAdmin.connect();
  await testDbAdmin.query(`CREATE DATABASE ${testDbName}`);

  const testUrl = new URL(baseUrl);
  testUrl.pathname = `/${testDbName}`;
  activeDbPool = new pg.Pool({ connectionString: testUrl.href, max: Math.max(4, concurrency + 2) });

  const psql = findPsql();
  applyMigration(psql, baseUrl, testDbName, "migrations/001_initial_schema.sql");
  applyMigration(psql, baseUrl, testDbName, "migrations/002_pokemon_cards.sql");
  applyMigration(psql, baseUrl, testDbName, "migrations/003_multi_tcg_catalog.sql");
  applyMigration(psql, baseUrl, testDbName, "migrations/004_ingestion_optimization.sql");
  applyMigration(psql, baseUrl, testDbName, "migrations/005_universal_catalog.sql");
  applyMigration(psql, baseUrl, testDbName, "migrations/006_discovery_status_generic.sql");

  const imported = await importRetailerDirectoryToDb(files, activeDbPool);
  assert.equal(imported.persistedCount, parsedDirectory.deduplicatedCount);
  importedRetailerCount = imported.persistedCount;

  const { rows: allDbRetailers } = await activeDbPool.query<{ id: string; slug: string }>(
    "SELECT id::text AS id, slug FROM retailers ORDER BY id",
  );
  assert.equal(allDbRetailers.length, parsedDirectory.deduplicatedCount);
  for (const r of allDbRetailers) {
    retailerIdBySlug.set(r.slug, r.id);
  }
  for (const entry of parsedDirectory.entries) {
    const id = retailerIdBySlug.get(entry.slug);
    if (!id) continue;
    await activeDbPool.query(
      `UPDATE retailers SET catalog_url = $2, exact_product_url = $3, feed_url = $4 WHERE id = $1::bigint`,
      [id, entry.catalogUrl, entry.exactProductUrl, entry.feedUrl],
    );
  }
}

let targetEntries = parsedDirectory.entries;

if (storeFilterRaw) {
  const wanted = storeFilterRaw
    .split(",")
    .map(v => v.trim().toLowerCase())
    .filter(Boolean);
  targetEntries = targetEntries.filter(
    e => wanted.includes(e.slug.toLowerCase()) || wanted.includes(e.normalizedDomain.toLowerCase()),
  );
  console.log(`Store filter (--stores): selected ${targetEntries.length} matching retailer(s).`);
} else if (persistMode && (resumeMode || refreshMode || retryFailed || retryUnresolved)) {
  // In persistent mode, DB discovery state & DB checkpoints are strictly the source of truth.
  // Never rely on disposable rollout_state.json to skip unpersisted stores!
  targetEntries = targetEntries.filter(entry => {
    const rid = retailerIdBySlug.get(entry.slug);
    const disc = dbDiscoveryCache.get(entry.slug);
    const cp = rid ? dbCheckpointsByRetailerId.get(rid) : undefined;
    if (retryFailed) {
      return disc?.discoveryStatus === "UNREACHABLE_OR_ERROR" || cp?.scanStatus === "INTERRUPTED";
    }
    if (refreshMode) {
      return Boolean(disc && isIndexableDiscoveryStatus(disc.discoveryStatus) && disc.discoveryEndpoint);
    }
    if (resumeMode) {
      if (disc && disc.discoveryStatus !== "UNVERIFIED" && !isIndexableDiscoveryStatus(disc.discoveryStatus)) {
        return false;
      }
      if (!cp) return true; // Not yet scanned in persistent DB
      return cp.scanStatus === "CAPPED" || cp.scanStatus === "INTERRUPTED" || cp.scanStatus === "IN_PROGRESS";
    }
    return !cp || cp.scanStatus !== "EXHAUSTED";
  });
  // Prioritize never-ingested retailers first (Stage B), then resume unfinished checkpoints (Stage C).
  targetEntries.sort((a, b) => {
    const aHasCp = dbCheckpointsByRetailerId.has(retailerIdBySlug.get(a.slug) ?? "");
    const bHasCp = dbCheckpointsByRetailerId.has(retailerIdBySlug.get(b.slug) ?? "");
    if (aHasCp !== bHasCp) return aHasCp ? 1 : -1;
    return (a.sourceRowNumber ?? Number.MAX_SAFE_INTEGER) - (b.sourceRowNumber ?? Number.MAX_SAFE_INTEGER);
  });
  console.log(`Persistent DB target selection: selected ${targetEntries.length} store(s) from pricelens_db checkpoints.`);
} else if (retryUnresolved || retryFailed || resumeMode || refreshMode) {
  if (previousStores.length === 0) {
    throw new Error(`Cannot resume/retry/refresh: ${rolloutStatePath} does not exist yet.`);
  }
  const selectedDomains = new Set(
    previousStores
      .filter(s => {
        if (retryFailed) {
          return s.status === "UNREACHABLE_OR_ERROR" || s.paginationStatus === "INTERRUPTED";
        }
        if (resumeMode) {
          return (
            isIndexableDiscoveryStatus(s.status) &&
            (s.paginationStatus === "CAPPED" || s.paginationStatus === "INTERRUPTED" || s.offersCount === 0)
          );
        }
        if (refreshMode) {
          return isIndexableDiscoveryStatus(s.status) && Boolean(s.discoveryEndpoint);
        }
        return (
          !isIndexableDiscoveryStatus(s.status) ||
          s.paginationStatus === "INTERRUPTED" ||
          s.paginationStatus === "CAPPED" ||
          s.paginationStatus === "EMPTY"
        );
      })
      .map(s => s.normalizedDomain),
  );
  targetEntries = targetEntries.filter(e => selectedDomains.has(e.normalizedDomain));
  console.log(`Target selection: selected ${targetEntries.length} store(s) from ${rolloutStatePath}.`);
}

if (maxStoresLimit !== null && targetEntries.length > maxStoresLimit) {
  targetEntries = targetEntries.slice(0, maxStoresLimit);
  console.log(`Applied --max-stores ${maxStoresLimit}: capped selection to ${targetEntries.length} store(s).`);
}

const http = new PoliteHttpClient({
  timeoutMs: 10_000,
  minHostDelayMs: 1_000,
  maxConcurrentPerHost: 1,
  maxRetries: 2,
  retryBaseDelayMs: 500,
  maxRetryWaitMs: 5_000,
  maxRequests: maxRequestsBudget,
  maxBytes: 5 * 1024 * 1024,
});
const shopify = new ShopifyAdapter(http);

const runStartedAt = Date.now();
const storeStates: RolloutStoreState[] = [];
const aggCategoryCounts: Record<string, number> = {};
const aggGameCounts: Record<string, number> = {};
let totalOffersProcessed = 0;
let peakRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
const outcomesByDomain = new Map<string, CatalogRunOutcome>();

try {
  console.log(
    `\n=== BOUNDED INGESTION (${targetEntries.length} stores, batchSize=${batchSize}, concurrency=${concurrency}, maxPages=${maxPages}, pageSize=${pageSize}, maxRequests=${maxRequestsBudget ?? "unlimited"}) ===`,
  );

  for (let start = 0; start < targetEntries.length; start += batchSize) {
    const budgetBeforeBatch = maxRequestsBudget !== null && http.getMetrics().requestsSent >= maxRequestsBudget;
    if (budgetBeforeBatch) {
      console.log(`Stopping before batch: HTTP request budget (${maxRequestsBudget}) reached.`);
      break;
    }

    const batch = targetEntries.slice(start, start + batchSize);
    const batchNum = Math.floor(start / batchSize) + 1;
    const totalBatches = Math.ceil(targetEntries.length / batchSize);
    console.log(`Running batch ${batchNum}/${totalBatches} (${batch.map(b => b.name).join(", ")})...`);

    await runWithBoundedConcurrency(batch, concurrency, async (entry: RetailerDirectoryEntry) => {
      const checkedAt = new Date().toISOString();
      const dbRetailerId = retailerIdBySlug.get(entry.slug);
      const cachedDbDiscovery = persistMode ? dbDiscoveryCache.get(entry.slug) : undefined;
      const prev = persistMode ? undefined : previousByDomain.get(entry.normalizedDomain);

      const useCachedDb = Boolean(
        cachedDbDiscovery &&
          isIndexableDiscoveryStatus(cachedDbDiscovery.discoveryStatus) &&
          cachedDbDiscovery.discoveryEndpoint,
      );
      const usePrevDisposable = Boolean(
        !persistMode && (resumeMode || refreshMode) && prev && isIndexableDiscoveryStatus(prev.status) && prev.discoveryEndpoint,
      );

      try {
        const outcome = await runRetailerCatalogIngestion(entry, http, shopify, {
          ...(dbRetailerId ? { retailerId: dbRetailerId } : {}),
          ...(useCachedDb && cachedDbDiscovery ? { cachedDiscovery: cachedDbDiscovery } : {}),
          preferredEndpointUrl: useCachedDb
            ? cachedDbDiscovery!.discoveryEndpoint
            : usePrevDisposable
              ? prev!.discoveryEndpoint
              : null,
          preferredCurrency: useCachedDb
            ? cachedDbDiscovery!.discoveryCurrency
            : usePrevDisposable
              ? prev!.currency
              : null,
          skipDiscoveryIfCached: useCachedDb || usePrevDisposable,
          forceRestart,
          maxPages,
          pageSize,
          selectiveEnrichLimit,
          collectOffers: activeDbPool === null,
          extractedAt: checkedAt,
          pool: activeDbPool,
          workerId: persistMode ? "persistent-worker" : "rollout-worker",
        });

        outcomesByDomain.set(entry.normalizedDomain, outcome);
        totalOffersProcessed += outcome.offersProcessedCount;
        for (const [k, v] of Object.entries(outcome.categoryCounts)) {
          aggCategoryCounts[k] = (aggCategoryCounts[k] ?? 0) + v;
        }
        for (const [k, v] of Object.entries(outcome.gameCounts)) {
          aggGameCounts[k] = (aggGameCounts[k] ?? 0) + v;
        }
        const currentRss = Math.round(process.memoryUsage().rss / (1024 * 1024));
        if (currentRss > peakRssMb) peakRssMb = currentRss;

        storeStates.push({
          sourceRowNumber: entry.sourceRowNumber,
          name: entry.name,
          slug: entry.slug,
          normalizedDomain: entry.normalizedDomain,
          platform: outcome.verification.platform,
          status: outcome.verification.status,
          detectedFramework: outcome.verification.detectedFramework,
          sitemaps: outcome.verification.sitemaps,
          discoveryEndpoint: outcome.verification.discoveryEndpoint,
          currency: outcome.verification.currency,
          paginationStatus: outcome.paginationStatus,
          effectivePageSize: outcome.effectivePageSize,
          pagesFetched: outcome.pagesFetched,
          notModifiedPages: outcome.notModifiedPages,
          rawProductsCount: outcome.rawProductsCount,
          offersCount: outcome.offersProcessedCount,
          nextPage: outcome.nextPage,
          nextCursor: outcome.nextCursor,
          ...(persistMode ? {} : { pageEtags: outcome.pageEtags }),
          reason: outcome.errorMessage ?? outcome.verification.reason,
          checkedAt,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes("budget exhausted")) {
          return; // Budget-stopped before finishing verification; preserve existing DB state for clean --resume.
        }
        storeStates.push({
          sourceRowNumber: entry.sourceRowNumber,
          name: entry.name,
          slug: entry.slug,
          normalizedDomain: entry.normalizedDomain,
          platform: prev?.platform ?? "UNKNOWN",
          status: "UNREACHABLE_OR_ERROR",
          detectedFramework: prev?.detectedFramework,
          sitemaps: prev?.sitemaps,
          discoveryEndpoint: cachedDbDiscovery?.discoveryEndpoint ?? prev?.discoveryEndpoint ?? null,
          currency: cachedDbDiscovery?.discoveryCurrency ?? prev?.currency ?? null,
          paginationStatus: "INTERRUPTED",
          effectivePageSize: pageSize,
          pagesFetched: 0,
          notModifiedPages: 0,
          rawProductsCount: 0,
          offersCount: 0,
          nextPage: prev?.nextPage ?? 1,
          nextCursor: prev?.nextCursor ?? null,
          reason: msg,
          checkedAt,
        });
      }
    });
  }

  const shouldMergePrevious =
    previousStores.length > 0 &&
    (Boolean(storeFilterRaw) || retryUnresolved || retryFailed || resumeMode || refreshMode);

  const persistedStores = shouldMergePrevious
    ? (() => {
        const merged = new Map<string, RolloutStoreState>(
          previousStores.map(store => [store.normalizedDomain, store]),
        );
        for (const store of storeStates) {
          merged.set(store.normalizedDomain, store);
        }
        return [...merged.values()].sort(
          (a, b) => (a.sourceRowNumber ?? Number.MAX_SAFE_INTEGER) - (b.sourceRowNumber ?? Number.MAX_SAFE_INTEGER),
        );
      })()
    : storeStates;

  mkdirSync(path.dirname(rolloutStatePath), { recursive: true });
  writeFileSync(
    rolloutStatePath,
    JSON.stringify({ updatedAt: new Date().toISOString(), sourceFiles: files, stores: persistedStores }, null, 2) + "\n",
    "utf8",
  );

  let dbSummary: Record<string, unknown> | null = null;
  if (activeDbPool) {
    const { rows: counts } = await activeDbPool.query<{
      retailersCount: string;
      productsTcgCount: string;
      variantsTcgCount: string;
      listingsTotal: string;
      listingsActive: string;
      listingsMatch: string;
      listingsPending: string;
      listingsExcluded: string;
      priceHistoryCount: string;
      exhaustedCheckpoints: string;
      cappedCheckpoints: string;
      interruptedCheckpoints: string;
    }>(`
      SELECT
        (SELECT count(*)::text FROM retailers) AS "retailersCount",
        (SELECT count(*)::text FROM products WHERE product_type = 'TCG') AS "productsTcgCount",
        (SELECT count(*)::text FROM product_variants WHERE product_type = 'TCG') AS "variantsTcgCount",
        (SELECT count(*)::text FROM listings WHERE listing_domain = 'TCG') AS "listingsTotal",
        (SELECT count(*)::text FROM listings WHERE listing_domain = 'TCG' AND is_active = TRUE) AS "listingsActive",
        (SELECT count(*)::text FROM listings WHERE listing_domain = 'TCG' AND match_status = 'MATCH' AND is_active = TRUE) AS "listingsMatch",
        (SELECT count(*)::text FROM listings WHERE listing_domain = 'TCG' AND is_active = TRUE AND match_status = 'PENDING') AS "listingsPending",
        (SELECT count(*)::text FROM listings WHERE listing_domain = 'TCG' AND is_active = FALSE) AS "listingsExcluded",
        (SELECT count(*)::text FROM price_history) AS "priceHistoryCount",
        (SELECT count(*)::text FROM catalog_scan_checkpoints WHERE scan_status = 'EXHAUSTED') AS "exhaustedCheckpoints",
        (SELECT count(*)::text FROM catalog_scan_checkpoints WHERE scan_status = 'CAPPED') AS "cappedCheckpoints",
        (SELECT count(*)::text FROM catalog_scan_checkpoints WHERE scan_status IN ('INTERRUPTED', 'IN_PROGRESS', 'BLOCKED')) AS "interruptedCheckpoints"
    `);

    const outcomeValues = [...outcomesByDomain.values()];
    const aggSaved = outcomeValues.reduce((sum, o) => sum + o.persistence.saved, 0);
    const aggPending = outcomeValues.reduce((sum, o) => sum + o.persistence.pending, 0);
    const aggExcluded = outcomeValues.reduce((sum, o) => sum + o.persistence.excluded, 0);
    const aggDbStatements = outcomeValues.reduce((sum, o) => sum + o.persistence.dbStatements, 0);
    const aggPriceWritten = outcomeValues.reduce((sum, o) => sum + o.persistence.priceHistoryWritten, 0);
    const aggUnchangedSkipped = outcomeValues.reduce((sum, o) => sum + o.persistence.unchangedSnapshotsSkipped, 0);
    const aggDelisted = outcomeValues.reduce((sum, o) => sum + o.persistence.delistedCount, 0);
    const pendingReasonsOverlapping: Record<string, number> = {};
    for (const o of outcomeValues) {
      for (const [k, v] of Object.entries(o.persistence.pendingReasons)) {
        pendingReasonsOverlapping[k] = (pendingReasonsOverlapping[k] ?? 0) + v;
      }
    }

    const row = counts[0]!;
    dbSummary = {
      retailersImported: importedRetailerCount,
      retailersInDb: Number(row.retailersCount),
      productsTcgInDb: Number(row.productsTcgCount),
      variantsTcgInDb: Number(row.variantsTcgCount),
      dbStatements: aggDbStatements,
      listingsUpsertedActiveMatch: Number(row.listingsMatch),
      listingsPending: Number(row.listingsPending),
      listingsExcluded: Number(row.listingsExcluded),
      listingsTotal: Number(row.listingsTotal),
      priceHistoryCount: Number(row.priceHistoryCount),
      priceHistoryWritten: aggPriceWritten,
      unchangedSnapshotsSkipped: aggUnchangedSkipped,
      delistedCount: aggDelisted,
      runClassified: { saved: aggSaved, pending: aggPending, excluded: aggExcluded, failed: 0 },
      pendingReasonsOverlapping,
      checkpoints: {
        exhausted: Number(row.exhaustedCheckpoints),
        capped: Number(row.cappedCheckpoints),
        interruptedOrBlocked: Number(row.interruptedCheckpoints),
      },
    };
  }

  const elapsedMs = Date.now() - runStartedAt;
  const httpMetrics = http.getMetrics();
  const statusCounts = countBy(storeStates, s => s.status);
  const paginationCounts = countBy(
    storeStates.filter(s => s.paginationStatus !== null),
    s => s.paginationStatus!,
  );
  const offersPer100Req =
    httpMetrics.requestsSent > 0
      ? Number(((totalOffersProcessed / httpMetrics.requestsSent) * 100).toFixed(1))
      : 0;

  console.log("\n=== ROLLOUT BENCHMARK & SUMMARY ===");
  console.log({
    mode: persistMode ? "PERSISTENT" : withTestDb ? "DISPOSABLE_TEST_DB" : "DRY_RUN",
    elapsedMs,
    peakRssMb,
    uniqueStoresInFile: parsedDirectory.deduplicatedCount,
    storesAttempted: storeStates.length,
    storesYieldedOffers: storeStates.filter(s => s.offersCount > 0).length,
    storesZeroItems: storeStates.filter(s => isIndexableDiscoveryStatus(s.status) && s.offersCount === 0).length,
    storesBlocked: statusCounts.BLOCKED ?? 0,
    storesNeedingNewAdapter: statusCounts.NEEDS_NEW_ADAPTER ?? 0,
    storesFailed: statusCounts.UNREACHABLE_OR_ERROR ?? 0,
    paginationStatus: paginationCounts,
    httpMetrics,
    uniqueOffersExtracted: totalOffersProcessed,
    offersPerSecond: Number((totalOffersProcessed / Math.max(0.001, elapsedMs / 1000)).toFixed(1)),
    uniqueOffersPer100Requests: offersPer100Req,
    offersByCategory: aggCategoryCounts,
    offersByGame: aggGameCounts,
    dbSummary,
  });

  const nonIndexed = persistedStores.filter(s => !isIndexableDiscoveryStatus(s.status));
  if (nonIndexed.length > 0) {
    const grouped = new Map<string, RolloutStoreState[]>();
    for (const s of nonIndexed) {
      const key = classifyAdapterGroup(s);
      const list = grouped.get(key) ?? [];
      list.push(s);
      grouped.set(key, list);
    }
    const rankedGroups = [...grouped.entries()].sort((a, b) => b[1].length - a[1].length);
    console.log(`\nUnsupported / restricted backlog (${nonIndexed.length} stores):`);
    for (const [groupName, stores] of rankedGroups) {
      const withSitemap = stores.filter(s => (s.sitemaps?.length ?? 0) > 0).length;
      console.log(
        `  ${groupName}: ${stores.length} store(s) | sitemapsDetected=${withSitemap} | sample=${stores.slice(0, 3).map(s => s.name).join(", ")}`,
      );
    }
  }
} finally {
  if (activeDbPool) await activeDbPool.end();
  if (testDbAdmin && testDbName) {
    await testDbAdmin.query(`DROP DATABASE IF EXISTS ${testDbName}`);
    await testDbAdmin.end();
  }
}
