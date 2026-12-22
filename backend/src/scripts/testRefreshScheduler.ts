import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const schema = "pricelens_scheduler_test_" + randomUUID().replaceAll("-", "");
const dbUrl = new URL(process.env.DATABASE_URL!);
dbUrl.searchParams.set("options", "-c search_path=" + schema);
process.env.DATABASE_URL = dbUrl.href;

const { pool, shutdownPool } = await import("../config/database.js");
const { PoliteHttpClient } = await import("../ingestion/tcgHttpClient.js");
const {
  claimNextScrapeJob,
  createScrapeJob,
  DuplicateScrapeJobError,
  recoverExpiredScrapeJobs,
} = await import("../repositories/scrapeJobRepository.js");
const {
  collectSchedulerMonitoringSnapshot,
  computeJitteredBackoffSeconds,
  configureRetailerRefreshPolicy,
  effectiveRefreshPageSize,
  loadRetailerRefreshCandidates,
  loadRetailerDemandSummary,
  responseTooLargePauseHours,
  runAutomatedRefreshScheduler,
  runPriceRefreshCycle,
  SUBFEED_DUE_SQL,
  maybeStartPlatformCooldown,
  classifyRequestRoute,
  RECOVERY_PROBE_REQUEST_BUDGET,
} = await import("../services/priceRefreshScheduler.js");
const { ShopifyAdapter } = await import("../ingestion/shopifyAdapter.js");
const { runShopifyCollectionSubfeedsIngestion, subfeedDeadlineMs, DEPTH_LIMIT_REACHED } = await import("../ingestion/tcgCatalogRunner.js");
const { loadCatalogSubfeeds } = await import("../services/tcgPersistenceService.js");

async function setupIsolatedSchema(): Promise<void> {
  await pool.query(`CREATE SCHEMA ${schema}`);
  await pool.query(`
    CREATE TABLE ${schema}.products (
      LIKE public.products INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_products_id_type UNIQUE (id, product_type)
    );
    CREATE TABLE ${schema}.tcg_items (
      LIKE public.tcg_items INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (product_id),
      CONSTRAINT fk_tcg_items_product FOREIGN KEY (product_id, product_type)
        REFERENCES ${schema}.products(id, product_type) ON DELETE RESTRICT
    );
    CREATE UNIQUE INDEX uq_tcg_items_single_identity
      ON ${schema}.tcg_items (game, COALESCE(normalized_set_code, normalized_set_name), normalized_collector_number, normalized_name)
      WHERE product_category = 'SINGLE';
    CREATE UNIQUE INDEX uq_tcg_items_sealed_identity
      ON ${schema}.tcg_items (game, normalized_name)
      WHERE product_category = 'SEALED';

    CREATE TABLE ${schema}.product_variants (
      LIKE public.product_variants INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT fk_pv_product_type FOREIGN KEY (product_id, product_type)
        REFERENCES ${schema}.products(id, product_type) ON DELETE RESTRICT,
      CONSTRAINT uq_pv_id_type UNIQUE (id, product_type),
      CONSTRAINT uq_pv_id_product_type UNIQUE (id, product_id, product_type)
    );
    CREATE TABLE ${schema}.tcg_item_variants (
      LIKE public.tcg_item_variants INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (variant_id),
      CONSTRAINT fk_tcg_variants_pv FOREIGN KEY (variant_id, product_id, product_type)
        REFERENCES ${schema}.product_variants(id, product_id, product_type) ON DELETE RESTRICT,
      CONSTRAINT uq_tcg_item_variants_identity UNIQUE (product_id, normalized_language, normalized_finish)
    );
    CREATE TABLE ${schema}.retailers (
      LIKE public.retailers INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_retailers_slug UNIQUE (slug)
    );
    CREATE TABLE ${schema}.listings (
      LIKE public.listings INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_listings_retailer_offer UNIQUE (retailer_id, offer_key),
      CONSTRAINT uq_listings_id_retailer UNIQUE (id, retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT,
      FOREIGN KEY (variant_id, listing_domain) REFERENCES ${schema}.product_variants(id, product_type) ON DELETE RESTRICT
    );
    CREATE TABLE ${schema}.scrape_jobs (
      LIKE public.scrape_jobs INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_scrape_jobs_schedule UNIQUE (retailer_id, target_url, scheduled_at),
      CONSTRAINT uq_scrape_jobs_id_retailer UNIQUE (id, retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT
    );
    CREATE UNIQUE INDEX uq_scrape_jobs_active_retailer_target
      ON ${schema}.scrape_jobs (retailer_id, target_url)
      WHERE status IN ('PENDING', 'RUNNING');

    CREATE TABLE ${schema}.price_history (
      LIKE public.price_history INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT fk_ph_listing_retailer FOREIGN KEY (listing_id, retailer_id)
        REFERENCES ${schema}.listings(id, retailer_id) ON DELETE RESTRICT,
      CONSTRAINT fk_ph_job_retailer FOREIGN KEY (scrape_job_id, retailer_id)
        REFERENCES ${schema}.scrape_jobs(id, retailer_id) ON DELETE RESTRICT,
      CONSTRAINT uq_price_history_listing_job UNIQUE (listing_id, scrape_job_id)
    );
    CREATE TABLE ${schema}.catalog_scan_checkpoints (
      LIKE public.catalog_scan_checkpoints INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_catalog_scan_retailer UNIQUE (retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT
    );
    CREATE TABLE ${schema}.catalog_checkpoint_pages (
      LIKE public.catalog_checkpoint_pages INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (retailer_id, catalog_url, page_key),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE CASCADE
    );
    CREATE TABLE ${schema}.catalog_subfeed_checkpoints (
      LIKE public.catalog_subfeed_checkpoints INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_catalog_subfeed_retailer_endpoint UNIQUE (retailer_id, endpoint_url),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE CASCADE
    );
    CREATE TABLE ${schema}.platform_rate_limit_cooldowns (
      LIKE public.platform_rate_limit_cooldowns INCLUDING ALL
    );
    CREATE TABLE ${schema}.rate_limit_events (
      LIKE public.rate_limit_events INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE CASCADE
    );
    CREATE INDEX ON ${schema}.rate_limit_events (platform, observed_at DESC);
  `);
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

async function seedRetailer(name: string, slug: string, intervalHours = 24): Promise<string> {
  const endpoint = `https://${slug}.invalid/products.json`;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO retailers (
       name, slug, base_url, is_active, platform, discovery_status,
       discovery_endpoint, discovery_currency, retailer_lifecycle_status, refresh_interval_hours
     ) VALUES ($1, $2, $3, TRUE, 'SHOPIFY', 'SHOPIFY_INDEXABLE', $4, 'USD', 'DISCOVERED', $5)
     RETURNING id::text AS id`,
    [name, slug, `https://${slug}.invalid`, endpoint, intervalHours],
  );
  return rows[0]!.id;
}

async function runTests(): Promise<void> {
  // Only the adapter's step-down size is a learned retailer limit; operator/sitemap values are ignored.
  assert.equal(effectiveRefreshPageSize(null, 250), 250);
  assert.equal(effectiveRefreshPageSize(100, 250), 100);
  assert.equal(effectiveRefreshPageSize(20, 250), 250);
  assert.equal(effectiveRefreshPageSize(5, 250), 250);
  assert.equal(effectiveRefreshPageSize(100, 50), 50);
  console.log("PASS refresh page size ignores stale operator/sitemap values and keeps adaptive step-down");

  await setupIsolatedSchema();

  // 1. Verify jittered exponential backoff math
  const lowJitter = computeJitteredBackoffSeconds(2, 30, 3600, 0.25, () => 0);
  const highJitter = computeJitteredBackoffSeconds(2, 30, 3600, 0.25, () => 1);
  assert.equal(lowJitter, 45); // 60 * 0.75
  assert.equal(highJitter, 75); // 60 * 1.25
  console.log("PASS jittered exponential backoff calculation");

  const r1 = await seedRetailer("Mock Store One", "mock-one", 12);
  const r2 = await seedRetailer("Mock Store Two", "mock-two", 24);
  const r3 = await seedRetailer("Mock Store Three", "mock-three", 24);
  await configureRetailerRefreshPolicy(r1, { refreshIntervalHours: 12, refreshMaxRequests: 10 }, pool);

  // Set up mocked fetch
  let mode: "initial" | "not_modified" | "price_drop" | "rate_limit" | "access_denied" | "server_error" = "initial";
  let currentPrice = "10.00";
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/robots.txt")) {
      return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (url.includes("mock-two.invalid") && mode === "rate_limit") {
      return new Response("Too Many Requests", {
        status: 429,
        headers: { "retry-after": "7200", "content-type": "text/plain" },
      });
    }
    if (url.includes("mock-three.invalid") && mode === "access_denied") {
      return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain" } });
    }
    if (mode === "server_error") {
      return new Response("Server Error", { status: 502, headers: { "content-type": "text/plain" } });
    }

    const reqHeaders = new Headers(init?.headers);
    if (mode === "not_modified" && reqHeaders.get("if-none-match") === '"etag-v1"') {
      return new Response(null, {
        status: 304,
        headers: { etag: '"etag-v1"', "last-modified": "Wed, 16 Dec 2026 12:00:00 GMT" },
      });
    }

    const page = new URL(url).searchParams.get("page");
    if (page === "1") {
      return jsonResponse(
        {
          products: [
            {
              id: 1001,
              title: "Pikachu [SVI-025] - Near Mint - Holofoil",
              handle: "pikachu-svi-025",
              product_type: "Pokemon Single",
              tags: ["Pokemon", "Single", "Scarlet & Violet", "Holofoil"],
              variants: [
                {
                  id: 2001,
                  title: "Near Mint",
                  price: currentPrice,
                  available: true,
                  sku: "PIKA-025-NM",
                },
              ],
            },
          ],
        },
        200,
        { etag: '"etag-v1"', "last-modified": "Wed, 16 Dec 2026 12:00:00 GMT" },
      );
    }
    return jsonResponse({ products: [] }, 200);
  };

  const httpClient = new PoliteHttpClient({
    minHostDelayMs: 0,
    maxRetries: 0,
    retryBaseDelayMs: 1,
    retryJitterRatio: 0.2,
    fetcher: mockFetch,
  });

  // 2. Dry-run mode writes zero rows
  const drySummary = await runPriceRefreshCycle({
    pool,
    httpClient,
    dryRun: true,
    retailerSlug: "mock-one",
  });
  assert.equal(drySummary.dryRun, true);
  assert.equal(drySummary.plannedCount, 1);
  assert.equal(drySummary.enqueuedJobs, 0);
  assert.equal(drySummary.results[0]?.status, "DRY_RUN");
  const jobsAfterDry = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM scrape_jobs`);
  assert.equal(jobsAfterDry.rows[0]?.count, "0");
  console.log("PASS dry-run mode writes zero DB rows");

  // 3. Initial refresh cycle persists listing + 1 price_history row and sets next_refresh_at
  const t0 = new Date(Date.now() - 48 * 3600_000);
  const firstRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    now: () => t0,
  });
  assert.equal(firstRun.succeededJobs, 1);
  assert.equal(firstRun.results[0]?.priceHistoryWritten, 1);

  const checkAfterFirst = await pool.query<{
    count: string;
    latest_price_cents: string;
    last_checked_at: Date;
  }>(`SELECT count(*) OVER ()::text AS count, latest_price_cents::text, last_checked_at FROM listings WHERE retailer_id = $1::bigint`, [r1]);
  assert.equal(checkAfterFirst.rows[0]?.count, "1");
  assert.equal(checkAfterFirst.rows[0]?.latest_price_cents, "1000");
  const firstCheckedAt = checkAfterFirst.rows[0]!.last_checked_at;

  // Verify mock-one is now NOT due before 12h interval elapses
  const notDue = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    now: () => new Date(t0.getTime() + 6 * 3600_000),
  });
  assert.equal(notDue.plannedCount, 0);
  assert.equal(notDue.plan[0]?.action, "SKIP_NOT_DUE");
  console.log("PASS initial refresh and configurable 12h interval enforcement");

  // 4. Conditional HTTP 304 refresh (after 12h) updates last_checked_at WITHOUT writing duplicate price_history
  mode = "not_modified";
  const t1 = new Date(t0.getTime() + 13 * 3600_000);
  const notModRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    now: () => t1,
  });
  assert.equal(notModRun.succeededJobs, 1);
  assert.equal(notModRun.results[0]?.notModifiedPages, 1);
  assert.equal(notModRun.results[0]?.priceHistoryWritten, 0);
  assert.ok(notModRun.results[0]!.unchangedSnapshotsSkipped >= 1);

  const histCountAfter304 = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM price_history WHERE retailer_id = $1::bigint`,
    [r1],
  );
  assert.equal(histCountAfter304.rows[0]?.count, "1");
  const listingAfter304 = await pool.query<{ last_checked_at: Date }>(
    `SELECT last_checked_at FROM listings WHERE retailer_id = $1::bigint`,
    [r1],
  );
  assert.ok(listingAfter304.rows[0]!.last_checked_at > firstCheckedAt);
  console.log("PASS 304 Not Modified updates last_checked_at without duplicating price_history");

  // 5. Price change preserves old price_history and writes 1 new row
  mode = "price_drop";
  currentPrice = "8.50";
  const t2 = new Date(t1.getTime() + 13 * 3600_000);
  const priceDropRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    now: () => t2,
  });
  assert.equal(priceDropRun.succeededJobs, 1);
  assert.equal(priceDropRun.results[0]?.priceHistoryWritten, 1);
  const histRows = await pool.query<{ price_cents: string }>(
    `SELECT price_cents::text FROM price_history WHERE retailer_id = $1::bigint ORDER BY observed_at ASC, id ASC`,
    [r1],
  );
  assert.deepEqual(histRows.rows.map(r => r.price_cents), ["1000", "850"]);
  console.log("PASS price change preserves history and appends new observation");

  // 6. Failed request NEVER marks last_checked_at as fresh
  const beforeFailChecked = (
    await pool.query<{ last_checked_at: Date }>(`SELECT last_checked_at FROM listings WHERE retailer_id = $1::bigint`, [r1])
  ).rows[0]!.last_checked_at;
  mode = "server_error";
  const t3 = new Date(t2.getTime() + 13 * 3600_000);
  const failRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    force: true,
    now: () => t3,
    random: () => 0.5,
  });
  assert.equal(failRun.retriedJobs, 1);
  assert.equal(failRun.results[0]?.status, "RETRY_SCHEDULED");
  const afterFailChecked = (
    await pool.query<{ last_checked_at: Date }>(`SELECT last_checked_at FROM listings WHERE retailer_id = $1::bigint`, [r1])
  ).rows[0]!.last_checked_at;
  assert.equal(afterFailChecked.getTime(), beforeFailChecked.getTime());
  // Cancel pending retry job for clean next tests
  await pool.query(`UPDATE scrape_jobs SET status = 'CANCELLED', finished_at = clock_timestamp() WHERE retailer_id = $1::bigint AND status = 'PENDING'`, [r1]);
  console.log("PASS failed request schedules retry with jitter and never marks listings fresh");

  // 7. HTTP 429 Retry-After handling
  mode = "rate_limit";
  const rlRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-two",
    force: true,
    now: () => t3,
  });
  assert.equal(rlRun.rateLimitedJobs, 1);
  assert.equal(rlRun.results[0]?.status, "RATE_LIMITED");
  assert.ok((rlRun.results[0]?.retryDelaySeconds ?? 0) >= 7200);
  const r2State = await pool.query<{ retailer_lifecycle_status: string }>(
    `SELECT retailer_lifecycle_status FROM retailers WHERE id = $1::bigint`,
    [r2],
  );
  assert.equal(r2State.rows[0]?.retailer_lifecycle_status, "RATE_LIMITED");
  await pool.query(`UPDATE scrape_jobs SET status = 'CANCELLED', finished_at = clock_timestamp() WHERE retailer_id = $1::bigint AND status = 'PENDING'`, [r2]);
  console.log("PASS HTTP 429 Retry-After honored");

  // 8. Access denial (403) pauses automated requests
  mode = "access_denied";
  const deniedRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-three",
    force: true,
    now: () => t3,
    accessDenialPauseHours: 24,
  });
  assert.equal(deniedRun.pausedRetailers, 1);
  assert.equal(deniedRun.results[0]?.status, "PAUSED_ACCESS_DENIED");
  const skippedPaused = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-three",
    now: () => new Date(t3.getTime() + 1 * 3600_000),
  });
  assert.equal(skippedPaused.plannedCount, 0);
  assert.equal(skippedPaused.plan[0]?.action, "SKIP_PAUSED");
  console.log("PASS access denial pauses automated requests");

  // 9. Duplicate active job prevention + pending retry reclamation + concurrent claiming + expired lease recovery
  const t4 = new Date(t3.getTime() + 60_000);
  const targetUrl = "https://mock-one.invalid/products.json";
  const j1 = await createScrapeJob(
    { retailerId: r1, targetUrl, scheduledAt: t4, nextAttemptAt: new Date(t4.getTime() + 600_000) },
    pool,
  );
  await assert.rejects(
    createScrapeJob({ retailerId: r1, targetUrl, scheduledAt: new Date(t4.getTime() + 1000) }, pool),
    DuplicateScrapeJobError,
  );
  // Delayed pending retry must be skipped until nextAttemptAt elapses.
  const delayedSkipped = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    force: true,
    now: () => t4,
  });
  assert.equal(delayedSkipped.plan[0]?.action, "SKIP_ACTIVE_JOB");

  // Once nextAttemptAt is due, the pending retry job is reclaimed and completed without duplicating scrape_jobs.
  mode = "not_modified";
  await pool.query(`UPDATE scrape_jobs SET next_attempt_at = $2 WHERE id = $1::bigint`, [j1.id, t4.toISOString()]);
  const reclaimedRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    force: true,
    now: () => new Date(t4.getTime() + 1000),
  });
  assert.equal(reclaimedRun.reclaimedPendingJobs, 1);
  assert.equal(reclaimedRun.enqueuedJobs, 0);
  assert.equal(reclaimedRun.succeededJobs, 1);
  assert.equal(reclaimedRun.results[0]?.jobId, j1.id);

  // Concurrent claiming across two jobs + RUNNING job skip
  const j1b = await createScrapeJob({ retailerId: r1, targetUrl, scheduledAt: new Date(t4.getTime() + 2000) }, pool);
  const j2 = await createScrapeJob({ retailerId: r2, targetUrl: "https://mock-two.invalid/products.json", scheduledAt: t4 }, pool);
  const [c1, c2] = await Promise.all([
    claimNextScrapeJob({ workerId: "w-1", leaseSeconds: 60 }, pool),
    claimNextScrapeJob({ workerId: "w-2", leaseSeconds: 60 }, pool),
  ]);
  assert.ok(c1 && c2);
  assert.notEqual(c1.id, c2.id);

  const runningSkipped = await runPriceRefreshCycle({ pool, httpClient, retailerSlug: "mock-one", force: true });
  assert.equal(runningSkipped.plan[0]?.action, "SKIP_ACTIVE_JOB");

  // Expire j1b's lease and verify recoverExpiredScrapeJobs recovers it safely, then scheduler reclaims it
  await pool.query(
    `UPDATE scrape_jobs SET started_at = now() - interval '2 hours', lease_expires_at = now() - interval '1 hour' WHERE id = $1::bigint`,
    [j1b.id],
  );
  assert.deepEqual(await recoverExpiredScrapeJobs(pool, { retailerId: r2 }), []);
  const recovered = await recoverExpiredScrapeJobs(pool, { retailerId: r1 });
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0]?.id, j1b.id);
  assert.equal(recovered[0]?.status, "PENDING");

  // Cap verification: retailer refreshMaxRequests (50) must NOT exceed cycle's defaultMaxRequestsPerRetailer (1)
  await configureRetailerRefreshPolicy(r1, { refreshMaxRequests: 50, refreshMaxConcurrency: 4 }, pool);
  await pool.query(`UPDATE scrape_jobs SET next_attempt_at = scheduled_at WHERE id = $1::bigint`, [j1b.id]);
  const cappedBudgetRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    force: true,
    concurrency: 1,
    defaultMaxRequestsPerRetailer: 1,
    maxPagesPerRetailer: 3,
  });
  assert.equal(cappedBudgetRun.results[0]?.requestsSent, 1);
  assert.equal(cappedBudgetRun.results[0]?.jobId, j1b.id);
  console.log("PASS pending retry reclamation, running job skip, lease recovery, and budget cap enforcement");

  // A bounded page is progress. Retain the last complete check and resume the next page.
  const previousComplete = (await pool.query("SELECT last_refreshed_at FROM retailers WHERE id=$1", [r1])).rows[0].last_refreshed_at;
  mode = "initial";
  const partial = await runPriceRefreshCycle({
    pool, httpClient, retailerSlug: "mock-one", force: true, defaultPageSize: 1, maxPagesPerRetailer: 1,
  });
  assert.equal(partial.results[0]?.status, "PARTIAL");
  assert.equal(partial.succeededJobs, 0);
  assert.equal(partial.partialJobs, 1);
  const progress = (await pool.query(
    `SELECT last_refreshed_at, next_refresh_at, next_page FROM retailers r
     JOIN catalog_scan_checkpoints c ON c.retailer_id=r.id WHERE r.id=$1`, [r1],
  )).rows[0];
  assert.deepEqual(progress.last_refreshed_at, previousComplete);
  assert.equal(progress.next_page, 2);
  assert.ok(progress.next_refresh_at.getTime() < Date.now()+3600_000);
  const resumed = await runPriceRefreshCycle({
    pool, httpClient, retailerSlug: "mock-one", force: true, defaultPageSize: 1, maxPagesPerRetailer: 1,
  });
  assert.equal(resumed.results[0]?.status, "SUCCEEDED");
  assert.equal(resumed.results[0]?.delistedCount, 0);
  console.log("PASS partial refresh retains completion time and resumes next page");

  await pool.query(
    `UPDATE catalog_scan_checkpoints SET scan_status='INTERRUPTED', next_page=1251, page_size=20,
     last_error='HTTP 400: HTTP' WHERE retailer_id=$1`, [r1],
  );
  const limitedPaused = await runPriceRefreshCycle({
    pool,
    retailerSlug: "mock-one",
    dryRun: true,
    force: true,
    enableShopifySubfeeds: false,
  });
  assert.equal(limitedPaused.plan[0]?.action, "SKIP_PAUSED");
  assert.equal(limitedPaused.plannedCount, 0);

  const limitedSubfeeds = await runPriceRefreshCycle({
    pool,
    retailerSlug: "mock-one",
    dryRun: true,
    force: true,
    enableShopifySubfeeds: true,
  });
  assert.equal(limitedSubfeeds.plan[0]?.action, "ENQUEUE");
  assert.equal(limitedSubfeeds.plannedCount, 1);

  // Transaction rollback test
  await pool.query("BEGIN");
  await pool.query(`UPDATE retailers SET refresh_interval_hours = 99 WHERE id = $1::bigint`, [r1]);
  await pool.query("ROLLBACK");
  const intervalAfterRb = await pool.query<{ refresh_interval_hours: number }>(
    `SELECT refresh_interval_hours FROM retailers WHERE id = $1::bigint`,
    [r1],
  );
  assert.equal(intervalAfterRb.rows[0]?.refresh_interval_hours, 12);

  // Graceful shutdown (AbortSignal)
  const abortCtrl = new AbortController();
  abortCtrl.abort(new Error("SIGTERM"));
  const abortedRun = await runPriceRefreshCycle({
    pool,
    httpClient,
    retailerSlug: "mock-one",
    force: true,
    signal: abortCtrl.signal,
  });
  assert.equal(abortedRun.aborted, true);
  assert.equal(abortedRun.processedJobs, 0);

  // Overdue anti-starvation fairness & bounded automated scheduler loop monitoring.
  const rSmallOverdue = await seedRetailer("Small Overdue Shop", "small-overdue", 24);
  await pool.query(
    `UPDATE retailers
     SET country_code = 'US',
         next_refresh_at = now() - interval '36 hours',
         last_refreshed_at = now() - interval '72 hours'
     WHERE id = $1::bigint`,
    [rSmallOverdue],
  );
  const candidates = await loadRetailerRefreshCandidates(pool);
  assert.equal(candidates[0]?.retailerId, rSmallOverdue);

  const autoReport = await runAutomatedRefreshScheduler({
    pool,
    httpClient,
    retailerSlug: "small-overdue",
    dryRun: true,
    force: false,
    cycles: 2,
    intervalSeconds: 0,
    sleep: async () => {},
  });
  assert.equal(autoReport.cyclesExecuted, 2);
  const stop = new AbortController();
  const cycles: number[] = [];
  const daemon = await runAutomatedRefreshScheduler({
    pool, httpClient, dryRun: true, retailerSlug: "small-overdue",
    intervalSeconds: 0, signal: stop.signal,
    onCycleComplete: ({ cycle }) => {
      cycles.push(cycle);
      if (cycle === 2) stop.abort();
    },
  });
  assert.deepEqual(cycles, [1, 2]);
  assert.equal(daemon.aborted, true);
  assert.equal(daemon.cycles.length, 0);

  // Backlog-aware pacing: with due retailers left unselected, the shorter backlog pause applies;
  // with no backlog the configured interval is kept.
  await seedRetailer("Backlog Shop A", "backlog-a", 24);
  await seedRetailer("Backlog Shop B", "backlog-b", 24);
  const pauses: number[] = [];
  const dueSeen: { due: number; planned: number }[] = [];
  await runAutomatedRefreshScheduler({
    pool, httpClient, dryRun: true, cycles: 2, maxRetailers: 1, intervalSeconds: 300, backlogIntervalSeconds: 7,
    retailerSlugs: ["backlog-a", "backlog-b"],
    onCycleComplete: ({ summary }) => dueSeen.push({ due: summary.dueRetailersTotal, planned: summary.plannedCount }),
    sleep: async ms => { pauses.push(ms); },
  });
  assert.ok(dueSeen[0]!.due > dueSeen[0]!.planned, `fixture must have a backlog: ${JSON.stringify(dueSeen)}`);
  assert.deepEqual(pauses, [7000]);
  const noBacklogPauses: number[] = [];
  await runAutomatedRefreshScheduler({
    pool, httpClient, dryRun: true, cycles: 2, retailerSlug: "small-overdue", intervalSeconds: 300, backlogIntervalSeconds: 7,
    sleep: async ms => { noBacklogPauses.push(ms); },
  });
  assert.deepEqual(noBacklogPauses, [300000]);
  console.log("PASS backlog-aware pacing shortens the pause only while due retailers remain queued");

  // Daemon failure tolerance: a transient DB failure is reported and retried; a persistent one
  // is rethrown at the cap so the supervisor restarts the process.
  let poolFailuresLeft = 0;
  const flakyPool = new Proxy(pool, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if ((prop === "query" || prop === "connect") && typeof value === "function") {
        return (...callArgs: unknown[]) => {
          if (poolFailuresLeft > 0) {
            poolFailuresLeft--;
            return Promise.reject(new Error("simulated connection loss"));
          }
          return value.apply(target, callArgs);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const cycleErrors: { cycle: number; consecutiveFailures: number; backoffMs: number }[] = [];
  const backoffs: number[] = [];
  poolFailuresLeft = 1;
  const recoveredRun = await runAutomatedRefreshScheduler({
    pool: flakyPool, httpClient, dryRun: true, retailerSlug: "small-overdue", cycles: 3, intervalSeconds: 0,
    maxConsecutiveCycleFailures: 3,
    onCycleError: ({ cycle, consecutiveFailures, backoffMs }) => cycleErrors.push({ cycle, consecutiveFailures, backoffMs }),
    sleep: async ms => { backoffs.push(ms); },
  });
  assert.deepEqual(cycleErrors, [{ cycle: 1, consecutiveFailures: 1, backoffMs: 1000 }]);
  assert.equal(recoveredRun.cyclesExecuted, 2);
  assert.equal(backoffs[0], 1000);
  poolFailuresLeft = Number.POSITIVE_INFINITY;
  await assert.rejects(
    runAutomatedRefreshScheduler({
      pool: flakyPool, httpClient, dryRun: true, retailerSlug: "small-overdue", intervalSeconds: 0,
      maxConsecutiveCycleFailures: 2, sleep: async () => {},
    }),
    /simulated connection loss/,
  );
  poolFailuresLeft = 0;
  assert.ok(autoReport.lastSnapshot !== null);
  assert.equal((await collectSchedulerMonitoringSnapshot(pool)).expiredRunningLeases, 0);
  console.log("PASS duplicate job prevention, concurrent claiming, rollback, fairness, and graceful shutdown");

  void j2;
}

// ---- Independent sub-feed deadlines, response-size adaptation and unsupported backoff ----
interface FetchLog { url: string }
function cardProduct(id: number, pad = "") {
  return {
    id,
    title: `Mock Card ${id} [SVI-${String(id).padStart(3, "0")}] - Near Mint`,
    handle: `mock-card-${id}`,
    product_type: "Pokemon Single",
    tags: ["Pokemon", "Single"],
    body_html: pad,
    variants: [{ id: id * 10, title: "Near Mint", price: "2.00", available: true, sku: `MC-${id}` }],
  };
}
function catalogFetch(log: FetchLog[], catalog: (url: URL) => Response | null): typeof fetch {
  return async input => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/robots.txt")) {
      return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } });
    }
    log.push({ url });
    return catalog(new URL(url)) ?? jsonResponse({ products: [] });
  };
}
const minutesFromNow = (d: Date | null) => (d ? (d.getTime() - Date.now()) / 60_000 : Number.NaN);

async function runDeadlineTests(): Promise<void> {
  // A. Stomping Grounds: root feed beyond Shopify's 25k depth limit, refreshed by sub-feeds.
  const stompId = await seedRetailer("Stomp Store", "stomp", 24);
  const stompLog: FetchLog[] = [];
  const stompHttp = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1,
    fetcher: catalogFetch(stompLog, url =>
      url.searchParams.get("page") === "1" || url.pathname.includes("/collections/")
        ? jsonResponse({ products: [cardProduct(url.pathname.includes("/collections/") ? 7 : 5)] })
        : null),
  });
  await runPriceRefreshCycle({ pool, httpClient: stompHttp, retailerSlug: "stomp", force: true });
  await pool.query(
    `UPDATE catalog_scan_checkpoints SET scan_status='INTERRUPTED', next_page=101, page_size=250, next_cursor=NULL,
       last_error='HTTP 400: HTTP' WHERE retailer_id=$1`, [stompId],
  );
  const rootEndpoint = "https://stomp.invalid/products.json";
  const collectionEndpoint = "https://stomp.invalid/collections/pokemon-singles/products.json";
  await pool.query(
    `INSERT INTO catalog_subfeed_checkpoints
       (retailer_id, endpoint_url, collection_handle, collection_title, reported_products_count, scan_status, page_size,
        scan_started_at, last_synced_at)
     VALUES ($1, $2, '__root_head__', 'Primary catalog head pages', 25000, 'EXHAUSTED', 250,
             now() - interval '25 hours', now() - interval '24 hours 30 minutes'),
            ($1, $3, 'pokemon-singles', 'Pokemon Singles', 300, 'EXHAUSTED', 250,
             now() - interval '20 hours', now() - interval '19 hours 55 minutes')`,
    [stompId, rootEndpoint, collectionEndpoint],
  );
  // The bug: the retailer was parked until "last sub-feed completion + 24 h" while the root head was overdue.
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id=$1`, [stompId]);
  stompLog.length = 0;
  const due = await runPriceRefreshCycle({ pool, httpClient: stompHttp, retailerSlug: "stomp", enableShopifySubfeeds: true });
  assert.equal(due.results[0]?.status, "SUCCEEDED");
  assert.ok(stompLog.some(l => l.url.startsWith(rootEndpoint)), "the overdue root head is refreshed");
  assert.ok(!stompLog.some(l => l.url.startsWith(collectionEndpoint)), "a completed sub-feed that is not due is not refetched");
  const afterA = (await pool.query(
    `SELECT r.next_refresh_at, r.retailer_lifecycle_status,
            (SELECT scan_started_at FROM catalog_subfeed_checkpoints WHERE retailer_id=r.id AND collection_handle='__root_head__') AS head_started
     FROM retailers r WHERE r.id=$1`, [stompId],
  )).rows[0];
  assert.ok(Math.abs(minutesFromNow(afterA.head_started)) < 2, "a new pass records its start");
  // Next due when the collection is (started 20 h ago, 24 h interval), not 24 h after this completion.
  assert.ok(Math.abs(minutesFromNow(afterA.next_refresh_at) - 240) < 3, `next_refresh_at in ~4 h, got ${minutesFromNow(afterA.next_refresh_at)} min`);
  assert.equal(afterA.retailer_lifecycle_status, "COMPLETED");
  const idle = await runPriceRefreshCycle({ pool, retailerSlug: "stomp", dryRun: true, enableShopifySubfeeds: true });
  assert.equal(idle.plannedCount, 0, "nothing due: no empty job");

  // Time passes: the collection becomes due while the freshly refreshed root head is not.
  await pool.query(
    `UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '24 hours 1 minute'
     WHERE retailer_id=$1 AND collection_handle='pokemon-singles'`, [stompId],
  );
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 second' WHERE id=$1`, [stompId]);
  stompLog.length = 0;
  const second = await runPriceRefreshCycle({ pool, httpClient: stompHttp, retailerSlug: "stomp", enableShopifySubfeeds: true });
  assert.equal(second.results[0]?.status, "SUCCEEDED");
  assert.ok(stompLog.some(l => l.url.startsWith(collectionEndpoint)), "the due collection is refreshed");
  assert.ok(!stompLog.some(l => l.url.startsWith(rootEndpoint)), "the root head is not refetched before its deadline");
  const afterB = (await pool.query(`SELECT next_refresh_at FROM retailers WHERE id=$1`, [stompId])).rows[0];
  assert.ok(Math.abs(minutesFromNow(afterB.next_refresh_at) - 24 * 60) < 5, "next due with the root head's own deadline");
  console.log("PASS sub-feeds keep independent deadlines: completed feeds neither delay nor repeat due ones");

  // B. Mid-scan response-size step-down through the scheduler, then exact resume at the learned size.
  const mediumId = await seedRetailer("Medium Store", "medium", 24);
  const pad = "y".repeat(900);
  const productBytes = JSON.stringify(cardProduct(1, pad)).length;
  const mediumLog: FetchLog[] = [];
  const mediumHttp = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1, maxBytes: productBytes * 27,
    fetcher: catalogFetch(mediumLog, url => {
      const limit = Number(url.searchParams.get("limit") ?? "250");
      const page = Number(url.searchParams.get("page") ?? "1");
      const ids = Array.from({ length: 30 }, (_, i) => 100 + i).slice((page - 1) * limit, page * limit);
      return jsonResponse({ products: ids.map(id => cardProduct(id, pad)) });
    }),
  });
  const firstMedium = await runPriceRefreshCycle({
    pool, httpClient: mediumHttp, retailerSlug: "medium", force: true, defaultPageSize: 250, maxPagesPerRetailer: 1,
  });
  assert.equal(firstMedium.results[0]?.status, "PARTIAL");
  const mediumCheckpoint = (await pool.query(
    `SELECT c.page_size, c.next_page, c.started_at, r.max_response_page_size
     FROM catalog_scan_checkpoints c JOIN retailers r ON r.id=c.retailer_id WHERE r.id=$1`, [mediumId],
  )).rows[0];
  assert.equal(mediumCheckpoint.page_size, 25, "the checkpoint records the size its page numbers are in");
  assert.equal(mediumCheckpoint.next_page, 2);
  assert.equal(mediumCheckpoint.max_response_page_size, 25, "the supported size is learned");
  mediumLog.length = 0;
  const secondMedium = await runPriceRefreshCycle({
    pool, httpClient: mediumHttp, retailerSlug: "medium", force: true, defaultPageSize: 250, maxPagesPerRetailer: 5,
  });
  assert.equal(secondMedium.results[0]?.status, "SUCCEEDED");
  const resumeUrl = new URL(mediumLog[0]!.url);
  assert.equal(resumeUrl.searchParams.get("page"), "2", "resumes without restarting the pass");
  assert.equal(resumeUrl.searchParams.get("limit"), "25");
  const mediumListings = (await pool.query(
    `SELECT count(*)::int AS n, count(DISTINCT offer_key)::int AS distinct_n FROM listings WHERE retailer_id=$1`, [mediumId],
  )).rows[0];
  assert.equal(mediumListings.n, 30, "every product persisted");
  assert.equal(mediumListings.distinct_n, 30, "no duplicates");
  const mediumAfter = (await pool.query(
    `SELECT r.next_refresh_at, c.started_at FROM retailers r JOIN catalog_scan_checkpoints c ON c.retailer_id=r.id WHERE r.id=$1`,
    [mediumId],
  )).rows[0];
  assert.equal(mediumAfter.started_at.getTime(), mediumCheckpoint.started_at.getTime(), "the same pass continued");
  assert.equal(mediumAfter.next_refresh_at.getTime(), mediumCheckpoint.started_at.getTime() + 24 * 3_600_000,
    "a completed pass is next due one interval after it started");
  console.log("PASS oversized responses step down mid-scan, resume at the learned size and anchor the next deadline");

  // C. Too large even at the minimum page size: terminal job, retailer paused with backoff.
  const hugeId = await seedRetailer("Huge Store", "huge", 24);
  const hugeLog: FetchLog[] = [];
  const hugeHttp = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1, maxBytes: 4_000,
    fetcher: catalogFetch(hugeLog, () => jsonResponse({ products: [cardProduct(900, "z".repeat(5_000))] })),
  });
  const huge = await runPriceRefreshCycle({ pool, httpClient: hugeHttp, retailerSlug: "huge", force: true });
  assert.equal(huge.results[0]?.status, "FAILED");
  assert.equal(hugeLog.length, 4, "one bounded attempt per ladder size");
  const hugeRow = (await pool.query(
    `SELECT r.retailer_lifecycle_status, r.refresh_paused_until, r.response_size_unsupported_at, r.consecutive_failures,
            c.scan_status, c.last_error, j.status AS job_status
     FROM retailers r JOIN catalog_scan_checkpoints c ON c.retailer_id=r.id
     JOIN scrape_jobs j ON j.retailer_id=r.id WHERE r.id=$1 ORDER BY j.id DESC LIMIT 1`, [hugeId],
  )).rows[0];
  assert.equal(hugeRow.retailer_lifecycle_status, "UNSUPPORTED");
  assert.ok(Math.abs(minutesFromNow(hugeRow.refresh_paused_until) - 24 * 60) < 5);
  assert.ok(hugeRow.response_size_unsupported_at);
  assert.equal(hugeRow.consecutive_failures, 1);
  assert.equal(hugeRow.job_status, "FAILED");
  assert.equal(hugeRow.scan_status, "INTERRUPTED");
  assert.ok(String(hugeRow.last_error).startsWith("RESPONSE_TOO_LARGE_AT_MINIMUM_PAGE_SIZE"));
  const paused = await runPriceRefreshCycle({ pool, retailerSlug: "huge", dryRun: true });
  assert.equal(paused.plan[0]?.action, "SKIP_PAUSED", "no retry storm while paused");
  assert.equal(responseTooLargePauseHours(0), 24);
  assert.equal(responseTooLargePauseHours(1), 48);
  assert.equal(responseTooLargePauseHours(9), 168);
  console.log("PASS response too large at the minimum size fails the job and pauses the retailer with backoff");

  // D. Learned page size is honoured; unrelated stale checkpoint sizes are not.
  assert.equal(effectiveRefreshPageSize(25, 250, 25), 25);
  assert.equal(effectiveRefreshPageSize(250, 250, 25), 25);
  assert.equal(effectiveRefreshPageSize(5, 250, 125), 5);
  assert.equal(effectiveRefreshPageSize(20, 250, 125), 125, "a non-ladder stored size is not a learned limit");
  assert.equal(effectiveRefreshPageSize(null, 250, null), 250);
  console.log("PASS learned response page size drives the next refresh");
}


// ---- Capped collections, fair ordering, duplicate collections and HTTP 429 policy ----
function fillerProduct(id: number) {
  return { id, title: `Filler ${id}`, handle: `filler-${id}`, product_type: "Accessory", tags: [], variants: [] };
}
/** A Shopify collection of `total` products that rejects page-number requests past product 25,000. */
function deepCollection(total: number, cards: ReadonlySet<number>, price: () => string, opts: { failAtPage?: () => number | null } = {}) {
  return (url: URL): Response => {
    const limit = Number(url.searchParams.get("limit") ?? "250");
    const page = Number(url.searchParams.get("page") ?? "1");
    if ((page - 1) * limit >= 25_000) return new Response("Bad Request", { status: 400, headers: { "content-type": "text/plain" } });
    if (opts.failAtPage?.() === page) return new Response("Bad Gateway", { status: 503, headers: { "content-type": "text/plain" } });
    const ids = Array.from({ length: Math.max(0, Math.min(limit, total - (page - 1) * limit)) }, (_, i) => (page - 1) * limit + i + 1);
    return jsonResponse({
      products: ids.map(id => cards.has(id)
        ? { ...cardProduct(id), variants: [{ id: id * 10, title: "Near Mint", price: price(), available: true, sku: `MC-${id}` }] }
        : fillerProduct(id)),
    });
  };
}
const pagesRequested = (log: FetchLog[], endpoint: string) =>
  log.filter(l => l.url.startsWith(endpoint)).map(l => ({ page: Number(new URL(l.url).searchParams.get("page")), limit: Number(new URL(l.url).searchParams.get("limit")) }));

async function seedSubfeedRetailer(slug: string, rows: Array<Record<string, unknown>>): Promise<string> {
  const id = await seedRetailer(`${slug} store`, slug, 24);
  await pool.query(
    `INSERT INTO catalog_scan_checkpoints (retailer_id, catalog_url, scan_status, next_page, page_size, last_error)
     VALUES ($1, $2, 'INTERRUPTED', 101, 250, 'HTTP 400: HTTP')`,
    [id, `https://${slug}.invalid/products.json`],
  );
  await pool.query(
    `INSERT INTO catalog_subfeed_checkpoints (retailer_id, endpoint_url, collection_handle, collection_title, reported_products_count,
       scan_status, page_size, scan_started_at, last_synced_at)
     VALUES ($1, $2, '__root_head__', 'Primary catalog head pages', NULL, 'EXHAUSTED', 250, now() - interval '1 hour', now() - interval '50 minutes')`,
    [id, `https://${slug}.invalid/products.json`],
  );
  for (const row of rows) {
    const cols = Object.keys(row);
    await pool.query(
      `INSERT INTO catalog_subfeed_checkpoints (retailer_id, ${cols.join(", ")}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")})`,
      [id, ...cols.map(c => row[c])],
    );
  }
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [id]);
  return id;
}

async function runCappedCollectionTests(): Promise<void> {
  // E. The production shape: an over-25k collection stored as INTERRUPTED 'HTTP 400: HTTP' at page 101.
  const endpoint = "https://deep.invalid/collections/mtg-singles-all-products/products.json";
  const cards = new Set([1, 2, 24_999, 25_000]);
  let price = "3.00";
  const log: FetchLog[] = [];
  let failAt: number | null = null;
  const http = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1,
    fetcher: catalogFetch(log, url => url.pathname.includes("/collections/") ? deepCollection(26_000, cards, () => price, { failAtPage: () => failAt })(url) : null) });
  const deepId = await seedSubfeedRetailer("deep", [{
    endpoint_url: endpoint, collection_handle: "mtg-singles-all-products", collection_title: "MTG Singles - All Products",
    reported_products_count: 26_000, fits_under_25k_limit: false, scan_status: "INTERRUPTED", next_page: 101, page_size: 250,
    last_error: "HTTP 400: HTTP", scan_started_at: null, last_synced_at: null,
  }]);
  const before = (await loadCatalogSubfeeds(deepId, pool)).find(sf => sf.endpointUrl === endpoint)!;
  assert.equal(subfeedDeadlineMs(before, 24 * 3_600_000, Date.now()), Number.NEGATIVE_INFINITY, "the stored row is eligible as it is");
  const planned = await runPriceRefreshCycle({ pool, retailerSlug: "deep", dryRun: true });
  assert.equal(planned.plan[0]?.action, "ENQUEUE", "the planner schedules the retailer without any checkpoint edit");

  const cycle = { pool, httpClient: http, retailerSlug: "deep", maxPagesPerRetailer: 300, defaultMaxRequestsPerRetailer: 300, enableShopifySubfeeds: true };
  const first = await runPriceRefreshCycle(cycle);
  assert.equal(first.results[0]?.status, "SUCCEEDED");
  const pages250 = pagesRequested(log, endpoint);
  assert.deepEqual(pages250.map(p => p.page), Array.from({ length: 100 }, (_, i) => i + 1), "pages 1-100 once each, restarted at page 1");
  assert.ok(pages250.every(p => p.limit === 250));
  assert.ok(!log.some(l => l.url.startsWith(endpoint) && new URL(l.url).searchParams.get("page") === "101"), "page 101 is never requested");
  let sf = (await pool.query(`SELECT * FROM catalog_subfeed_checkpoints WHERE endpoint_url = $1`, [endpoint])).rows[0];
  assert.equal(sf.scan_status, "EXHAUSTED");
  assert.equal(sf.next_page, 1);
  assert.ok(String(sf.last_error).startsWith(`${DEPTH_LIMIT_REACHED}: pass covered pages 1-100 at 250 per page (25000 products)`));
  assert.ok(Math.abs(minutesFromNow(sf.scan_started_at)) < 3 && Math.abs(minutesFromNow(sf.last_synced_at)) < 3);
  const listings = await pool.query(`SELECT offer_key, is_active, last_checked_at FROM listings WHERE retailer_id = $1 ORDER BY offer_key`, [deepId]);
  assert.equal(listings.rowCount, 4, "every accessible card persisted, including products 24,999 and 25,000");
  let retailer = (await pool.query(`SELECT next_refresh_at, retailer_lifecycle_status FROM retailers WHERE id = $1`, [deepId])).rows[0];
  assert.equal(retailer.retailer_lifecycle_status, "COMPLETED");
  assert.ok(Math.abs(minutesFromNow(retailer.next_refresh_at) - 23 * 60) < 5, "next due with the root head (23 h), not every 5 minutes");
  console.log("PASS an over-25k collection stored as HTTP 400 at page 101 is refreshed from page 1 to the depth limit and completes");

  // Inventory beyond the accessible range: an existing listing the platform no longer lets us read.
  const keep = (await pool.query(`SELECT id FROM listings WHERE retailer_id = $1 ORDER BY id DESC LIMIT 1`, [deepId])).rows[0].id;
  await pool.query(`CREATE TEMP TABLE beyond AS SELECT * FROM listings WHERE id = $1`, [keep]);
  await pool.query(`UPDATE beyond SET id = (SELECT max(id) + 1000 FROM listings), offer_key = 'shopify:beyond-25k:1',
                      last_checked_at = now() - interval '30 hours', url = url || '?beyond'`);
  await pool.query(`INSERT INTO listings OVERRIDING SYSTEM VALUE SELECT * FROM beyond`);
  await pool.query(`CREATE TEMP TABLE beyond_ph AS SELECT * FROM price_history WHERE listing_id = $1`, [keep]);
  await pool.query(`UPDATE beyond_ph SET id = (SELECT max(id) + 1000 FROM price_history), listing_id = (SELECT id FROM beyond)`);
  await pool.query(`INSERT INTO price_history OVERRIDING SYSTEM VALUE SELECT * FROM beyond_ph`);
  const beyondBefore = (await pool.query(`SELECT l.*, (SELECT count(*)::int FROM price_history WHERE listing_id = l.id) AS ph FROM listings l WHERE offer_key = 'shopify:beyond-25k:1'`)).rows[0];
  const historyBefore = (await pool.query(`SELECT count(*)::int AS n FROM price_history WHERE retailer_id = $1`, [deepId])).rows[0].n;

  // Second pass at a learned page size of 125: boundary at page 200. A server error at page 40 interrupts it.
  await pool.query(`UPDATE retailers SET max_response_page_size = 125, next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [deepId]);
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '24 hours 1 minute' WHERE endpoint_url = $1`, [endpoint]);
  price = "4.00";
  failAt = 40;
  log.length = 0;
  const interrupted = await runPriceRefreshCycle(cycle);
  assert.notEqual(interrupted.results[0]?.status, "SUCCEEDED");
  sf = (await pool.query(`SELECT * FROM catalog_subfeed_checkpoints WHERE endpoint_url = $1`, [endpoint])).rows[0];
  assert.equal(sf.scan_status, "INTERRUPTED");
  assert.equal(sf.next_page, 40);
  assert.equal(sf.page_size, 125);
  const passStart = sf.scan_started_at as Date;
  failAt = null;
  log.length = 0;
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [deepId]);
  const resumed = await runPriceRefreshCycle(cycle);
  assert.equal(resumed.results[0]?.status, "SUCCEEDED");
  const pages125 = pagesRequested(log, endpoint);
  assert.equal(pages125[0]?.page, 40, "recovery resumes at the interrupted page, not page 1");
  assert.equal(Math.max(...pages125.map(p => p.page)), 200, "the boundary follows the effective page size");
  assert.ok(pages125.every(p => p.limit === 125 && p.page <= 200));
  sf = (await pool.query(`SELECT * FROM catalog_subfeed_checkpoints WHERE endpoint_url = $1`, [endpoint])).rows[0];
  assert.equal(sf.scan_status, "EXHAUSTED");
  assert.equal(sf.scan_started_at.getTime(), passStart.getTime(), "the resumed pass keeps its start");
  assert.ok(String(sf.last_error).includes("pages 1-200 at 125 per page (25000 products)"));
  const beyondAfter = (await pool.query(`SELECT l.*, (SELECT count(*)::int FROM price_history WHERE listing_id = l.id) AS ph FROM listings l WHERE offer_key = 'shopify:beyond-25k:1'`)).rows[0];
  assert.equal(beyondAfter.is_active, true, "inventory beyond the accessible range is never deactivated");
  assert.equal(beyondAfter.last_checked_at.getTime(), beyondBefore.last_checked_at.getTime(), "and is not falsely marked fresh");
  assert.equal(beyondAfter.latest_price_cents, beyondBefore.latest_price_cents);
  assert.equal(beyondAfter.ph, beyondBefore.ph, "its price history is untouched");
  const historyAfter = (await pool.query(`SELECT count(*)::int AS n FROM price_history WHERE retailer_id = $1`, [deepId])).rows[0].n;
  assert.equal(historyAfter, historyBefore + 4, "each accessible card appends exactly one new observation; old history is kept");
  const prices = await pool.query(`SELECT count(*)::int AS n FROM listings WHERE retailer_id = $1 AND offer_key <> 'shopify:beyond-25k:1' AND latest_price_cents = 400 AND is_active`, [deepId]);
  assert.equal(prices.rows[0].n, 4);
  console.log("PASS capped pass at page size 125 stops at page 200, recovers from interruption and preserves out-of-range inventory and history");

  // F. Unrelated HTTP 400 inside the accessible range: retried once per interval from page 1, never a hot loop.
  const badEndpoint = "https://badreq.invalid/collections/pokemon-singles/products.json";
  const badLog: FetchLog[] = [];
  let reject400 = true;
  const badHttp = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1,
    fetcher: catalogFetch(badLog, url => {
      if (!url.pathname.includes("/collections/")) return null;
      const page = Number(url.searchParams.get("page") ?? "1");
      if (reject400 && page === 3) return new Response("Bad Request", { status: 400, headers: { "content-type": "text/plain" } });
      return deepCollection(1_000, new Set([1]), () => "1.00")(url);
    }) });
  const badId = await seedSubfeedRetailer("badreq", [{
    endpoint_url: badEndpoint, collection_handle: "pokemon-singles", collection_title: "Pokemon Singles", reported_products_count: 1_000,
    fits_under_25k_limit: true, scan_status: "PENDING", next_page: 1, page_size: 250,
  }]);
  const badCycle = { pool, httpClient: badHttp, retailerSlug: "badreq", maxPagesPerRetailer: 10, defaultMaxRequestsPerRetailer: 20, enableShopifySubfeeds: true };
  await runPriceRefreshCycle(badCycle);
  sf = (await pool.query(`SELECT * FROM catalog_subfeed_checkpoints WHERE endpoint_url = $1`, [badEndpoint])).rows[0];
  assert.equal(sf.scan_status, "INTERRUPTED");
  assert.equal(sf.next_page, 3);
  retailer = (await pool.query(`SELECT next_refresh_at FROM retailers WHERE id = $1`, [badId])).rows[0];
  assert.ok(minutesFromNow(retailer.next_refresh_at) > 22 * 60, "not retried every five minutes");
  reject400 = false;
  badLog.length = 0;
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET updated_at = now() - interval '24 hours 1 minute' WHERE endpoint_url = $1`, [badEndpoint]);
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [badId]);
  await runPriceRefreshCycle(badCycle);
  assert.equal(pagesRequested(badLog, badEndpoint)[0]?.page, 1, "the retry one interval later restarts the pass");
  sf = (await pool.query(`SELECT * FROM catalog_subfeed_checkpoints WHERE endpoint_url = $1`, [badEndpoint])).rows[0];
  assert.equal(sf.scan_status, "EXHAUSTED");
  assert.equal(sf.last_error, null);
  console.log("PASS an unrelated HTTP 400 is retried once per interval from page 1, not excluded and not hot-looped");

  // G. Fair ordering and duplicate collections (Dragon Egg and Gamers Grove shapes).
  const fairLog: FetchLog[] = [];
  const fairHttp = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1,
    fetcher: catalogFetch(fairLog, url => {
      const handle = url.pathname.startsWith("/collections/") ? url.pathname.split("/")[2]! : "root";
      // Exact duplicates share products; every other collection has its own.
      const offset = handle === "twin-a" || handle === "twin-b" ? 0 : handle === "root" ? 900_000 : 10_000 * (Number(handle.replace("new-", "")) + 1);
      const page = Number(url.searchParams.get("page") ?? "1");
      const count = page === 1 ? 250 : page === 2 ? 50 : 0;
      return jsonResponse({ products: Array.from({ length: count }, (_, i) => cardProduct(offset + (page - 1) * 250 + i + 1)) });
    }) });
  const fairId = await seedSubfeedRetailer("fair", [
    ...Array.from({ length: 6 }, (_, i) => ({ endpoint_url: `https://fair.invalid/collections/new-${i}/products.json`, collection_handle: `new-${i}`,
      collection_title: `Pokemon New ${i}`, reported_products_count: 300, scan_status: "PENDING", next_page: 1, page_size: 250 })),
    { endpoint_url: "https://fair.invalid/collections/twin-a/products.json", collection_handle: "twin-a", collection_title: "MTG Singles",
      reported_products_count: 300, scan_status: "PENDING", next_page: 1, page_size: 250 },
    { endpoint_url: "https://fair.invalid/collections/twin-b/products.json", collection_handle: "twin-b", collection_title: "MTG Singles Copy",
      reported_products_count: 300, scan_status: "PENDING", next_page: 1, page_size: 250 },
  ]);
  // Root head overdue since yesterday: the large overdue catalog.
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '30 hours', reported_products_count = 25000
                    WHERE retailer_id = $1 AND collection_handle = '__root_head__'`, [fairId]);
  const fairCycle = { pool, httpClient: fairHttp, retailerSlug: "fair", maxPagesPerRetailer: 2, defaultMaxRequestsPerRetailer: 2, enableShopifySubfeeds: true };
  await runPriceRefreshCycle(fairCycle);
  assert.ok(fairLog[0]!.url.startsWith("https://fair.invalid/products.json"), "the overdue root head is refreshed before six new small collections");
  // Drain everything once, then make all passes due again.
  for (let i = 0; i < 15; i++) {
    await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [fairId]);
    await runPriceRefreshCycle({ ...fairCycle, defaultMaxRequestsPerRetailer: 20, maxPagesPerRetailer: 5 });
  }
  const statuses = await pool.query(`SELECT collection_handle, scan_status FROM catalog_subfeed_checkpoints WHERE retailer_id = $1`, [fairId]);
  assert.ok(statuses.rows.every(r => r.scan_status === "EXHAUSTED"), JSON.stringify(statuses.rows));
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '25 hours' WHERE retailer_id = $1`, [fairId]);
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [fairId]);
  fairLog.length = 0;
  const dedupRun = await runPriceRefreshCycle({ ...fairCycle, defaultMaxRequestsPerRetailer: 40, maxPagesPerRetailer: 5 });
  assert.equal(dedupRun.results[0]?.status, "SUCCEEDED");
  assert.ok(fairLog.some(l => l.url.includes("/collections/twin-a/")), "the leader of a duplicate pair is refreshed");
  assert.ok(!fairLog.some(l => l.url.includes("/collections/twin-b/")), "its exact duplicate is not fetched again");
  retailer = (await pool.query(`SELECT next_refresh_at FROM retailers WHERE id = $1`, [fairId])).rows[0];
  assert.ok(minutesFromNow(retailer.next_refresh_at) > 23 * 60, "a skipped duplicate does not keep the retailer due");
  const twinB = (await pool.query(`SELECT * FROM catalog_subfeed_checkpoints WHERE collection_handle = 'twin-b' AND retailer_id = $1`, [fairId])).rows[0];
  assert.equal(twinB.scan_status, "EXHAUSTED", "the duplicate's checkpoint is unchanged");
  console.log("PASS overdue catalogs outrank new small collections; exact duplicate collections are refreshed once");

  // H. Concurrent workers on the same retailer: every due collection is fetched by exactly one worker.
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '25 hours' WHERE retailer_id = $1`, [fairId]);
  fairLog.length = 0;
  const entry = { sourceRowNumber: null, sourceFile: "test", name: "fair store", slug: "fair", normalizedDomain: "fair.invalid",
    homepageUrl: "https://fair.invalid", catalogUrl: null, exactProductUrl: null, feedUrl: null, feedNote: null };
  const runOnce = (worker: string) => runShopifyCollectionSubfeedsIngestion(entry, fairHttp, new ShopifyAdapter(fairHttp), {
    retailerId: fairId, originUrl: "https://fair.invalid", primaryEndpointUrl: "https://fair.invalid/products.json", currency: "USD",
    pool, workerId: worker, pageSize: 250, maxPagesPerSubfeed: 5, refreshIntervalHours: 24,
  });
  await Promise.all([runOnce("w1"), runOnce("w2")]);
  const firstPages = fairLog.filter(l => new URL(l.url).searchParams.get("page") === "1").map(l => new URL(l.url).pathname);
  assert.equal(firstPages.length, new Set(firstPages).size, `no collection is fetched twice: ${firstPages.join(", ")}`);
  console.log("PASS concurrent workers never refresh the same collection pass twice");

  // I. Planner SQL and runner agree on every checkpoint state.
  const parityId = await seedSubfeedRetailer("parity", [
    { endpoint_url: "https://parity.invalid/c/1", collection_handle: "p1", scan_status: "INTERRUPTED", next_page: 101, page_size: 250, last_error: "HTTP 400: HTTP", fits_under_25k_limit: false },
    { endpoint_url: "https://parity.invalid/c/2", collection_handle: "p2", scan_status: "INTERRUPTED", next_page: 101, page_size: 250, last_error: "HTTP 400: HTTP", scan_started_at: new Date(Date.now() - 3_600_000) },
    { endpoint_url: "https://parity.invalid/c/3", collection_handle: "p3", scan_status: "INTERRUPTED", next_page: 201, page_size: 125, last_error: "HTTP 400: HTTP", scan_started_at: new Date(Date.now() - 25 * 3_600_000) },
    { endpoint_url: "https://parity.invalid/c/4", collection_handle: "p4", scan_status: "INTERRUPTED", next_page: 200, page_size: 125, last_error: "HTTP 400: HTTP" },
    { endpoint_url: "https://parity.invalid/c/5", collection_handle: "p5", scan_status: "INTERRUPTED", next_page: 5, page_size: 250, last_error: "HTTP 429: RATE_LIMITED" },
    { endpoint_url: "https://parity.invalid/c/6", collection_handle: "p6", scan_status: "INTERRUPTED", next_page: 5, page_size: 250, last_error: "RESPONSE_TOO_LARGE_AT_MINIMUM_PAGE_SIZE: x" },
    { endpoint_url: "https://parity.invalid/c/7", collection_handle: "p7", scan_status: "INTERRUPTED", next_page: 1001, page_size: 25, last_error: "HTTP 400: HTTP", next_cursor: "https://parity.invalid/c/7?page_info=x" },
    { endpoint_url: "https://parity.invalid/c/8", collection_handle: "p8", scan_status: "EXHAUSTED", next_page: 1, page_size: 250, scan_started_at: new Date(Date.now() - 23 * 3_600_000) },
    { endpoint_url: "https://parity.invalid/c/9", collection_handle: "p9", scan_status: "EMPTY", next_page: 1, page_size: 250, last_synced_at: new Date(Date.now() - 25 * 3_600_000) },
    { endpoint_url: "https://parity.invalid/c/10", collection_handle: "p10", scan_status: "BLOCKED", next_page: 1, page_size: 250 },
    { endpoint_url: "https://parity.invalid/c/11", collection_handle: "p11", scan_status: "CAPPED", next_page: 9, page_size: 250 },
    { endpoint_url: "https://parity.invalid/c/12", collection_handle: "p12", scan_status: "PENDING", next_page: 1, page_size: 250 },
  ]);
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET updated_at = now() - interval '2 hours' WHERE retailer_id = $1 AND collection_handle IN ('p4','p6')`, [parityId]);
  const sqlDue = new Map((await pool.query<{ id: string; due: boolean }>(
    `SELECT sf.id::text AS id, ${SUBFEED_DUE_SQL} AS due FROM catalog_subfeed_checkpoints sf JOIN retailers r ON r.id = sf.retailer_id WHERE r.id = $1`,
    [parityId],
  )).rows.map(r => [r.id, r.due]));
  const nowMs = Date.now();
  for (const row of await loadCatalogSubfeeds(parityId, pool)) {
    const deadline = subfeedDeadlineMs(row, 24 * 3_600_000, nowMs);
    assert.equal(sqlDue.get(row.id), deadline !== null && deadline <= nowMs, `parity for ${row.collectionHandle}`);
  }
  console.log("PASS planner SQL and runner deadlines agree on every sub-feed state");
}

async function runRateLimitTests(): Promise<void> {
  await pool.query(`DELETE FROM rate_limit_events; DELETE FROM platform_rate_limit_cooldowns`);
  const hosts = ["rl-a", "rl-b", "rl-c", "rl-d"];
  const ids = new Map<string, string>();
  for (const slug of hosts) ids.set(slug, await seedRetailer(`${slug} store`, slug, 24));
  const log: FetchLog[] = [];
  let throttled = new Set(hosts);
  const fetcher = catalogFetch(log, url => {
    const slug = url.hostname.replace(".invalid", "");
    if (throttled.has(slug)) {
      return new Response("Too Many Requests", { status: 429, headers: { "content-type": "text/plain", "x-request-id": `req-${slug}`, "set-cookie": "s=1" } });
    }
    return jsonResponse({ products: [cardProduct(500)] });
  });
  const http = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 2, retryBaseDelayMs: 1, fetcher });
  const cycle = { pool, httpClient: http, retailerSlugs: hosts, concurrency: 1, maxRetailers: 4, force: true, random: () => 0.5 };

  // Widespread simultaneous throttling: three retailers answer 429 and the fourth is never contacted.
  const first = await runPriceRefreshCycle(cycle);
  assert.equal(first.rateLimitedJobs, 3);
  assert.equal(first.deferredByCooldown, 1);
  const contacted = new Set(log.map(l => new URL(l.url).hostname));
  assert.equal(contacted.size, 3, "the fourth retailer is deferred, not requested");
  assert.equal(log.length, 3, "one request per throttled retailer: no blind in-client retries");
  const cooldown = (await pool.query(`SELECT * FROM platform_rate_limit_cooldowns WHERE platform = 'SHOPIFY'`)).rows[0];
  assert.equal(cooldown.strikes, 1);
  assert.equal(cooldown.distinct_retailers, 3);
  assert.ok(Math.abs(minutesFromNow(cooldown.cooldown_until) - 15) < 2, "15-minute first platform cooldown (±10% jitter)");
  const events = (await pool.query(`SELECT * FROM rate_limit_events ORDER BY id`)).rows;
  assert.equal(events.length, 3);
  assert.ok(events.every(e => e.http_status === 429 && e.response_headers["x-request-id"]?.startsWith("req-") && !("set-cookie" in e.response_headers)));
  assert.equal(events.filter(e => e.platform_cooldown_triggered).length, 1);
  const states = (await pool.query(`SELECT slug, rate_limit_strikes, rate_limited_until, next_refresh_at, retailer_lifecycle_status FROM retailers WHERE slug = ANY($1) ORDER BY slug`, [hosts])).rows;
  const limited = states.filter(r => r.rate_limit_strikes === 1);
  assert.equal(limited.length, 3);
  for (const r of limited) {
    assert.ok(Math.abs(minutesFromNow(r.rate_limited_until) - 10) < 1, "first per-retailer pause: 10 min (jitter midpoint)");
    assert.equal(r.next_refresh_at.getTime(), r.rate_limited_until.getTime());
    assert.equal(r.retailer_lifecycle_status, "RATE_LIMITED");
  }
  const deferredId = ids.get(states.find(r => r.rate_limit_strikes === 0)!.slug)!;
  const deferredJob = (await pool.query(`SELECT status, next_attempt_at, attempt_count FROM scrape_jobs WHERE retailer_id = $1`, [deferredId])).rows[0];
  assert.equal(deferredJob.status, "PENDING");
  assert.equal(deferredJob.attempt_count, 0, "a deferred job does not consume an attempt");
  assert.ok(deferredJob.next_attempt_at.getTime() >= cooldown.cooldown_until.getTime() - 1);
  console.log("PASS widespread 429s start a persisted platform cooldown; remaining work is deferred untouched");

  // Cooldown state survives a worker restart: a brand-new client and cycle send nothing.
  log.length = 0;
  const restarted = await runPriceRefreshCycle({ ...cycle, httpClient: new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, fetcher }) });
  assert.equal(log.length, 0);
  assert.equal(restarted.plannedCount, 0);
  assert.ok(restarted.plan.every(p => p.action === "SKIP_PAUSED"));
  assert.ok(restarted.plan.some(p => /Platform-wide rate-limit cooldown for SHOPIFY/.test(p.reason)));
  console.log("PASS cooldown and per-retailer pauses persist across worker restarts");

  // Concurrent triggers never extend or restart an active cooldown.
  const args = { platform: "SHOPIFY", atIso: new Date().toISOString(), windowSeconds: 600, minRetailers: 3, baseSeconds: 900, maxSeconds: 7200, jitterFactor: 1, retryAfterSeconds: null, reason: "test" };
  const concurrent = await Promise.all([maybeStartPlatformCooldown(pool, args), maybeStartPlatformCooldown(pool, args)]);
  assert.deepEqual(concurrent, [null, null]);
  // When the cooldown ends, a single recovery probe goes first instead of every due retailer at once.
  // The probe is the retailer without strikes of its own; when it is throttled again the platform
  // cooldown restarts with escalation (strike 2, 30 min) from that one observation, and the probe
  // retailer's own strike count is not raised. The cooldown has just ended: throttling seen before
  // it ended is not counted again.
  await pool.query(`UPDATE platform_rate_limit_cooldowns SET cooldown_until = clock_timestamp()`);
  await pool.query(`UPDATE retailers SET rate_limited_until = now() - interval '1 minute', next_refresh_at = now() - interval '1 minute' WHERE slug = ANY($1)`, [hosts]);
  await pool.query(`UPDATE scrape_jobs SET next_attempt_at = scheduled_at WHERE status = 'PENDING' AND retailer_id = ANY($1::bigint[])`, [[...ids.values()]]);
  log.length = 0;
  const second = await runPriceRefreshCycle({ ...cycle, maxRateLimitedRetailersPerCycle: 4 });
  assert.equal(second.processedJobs, 1, "only the recovery probe runs");
  assert.equal(second.rateLimitedJobs, 1);
  assert.equal(second.deferredForRecoveryProbe, 3);
  assert.equal(log.length, 1, "a throttled probe costs one request");
  const probeSlug = second.results[0]!.slug;
  assert.equal(probeSlug, states.find(r => r.rate_limit_strikes === 0)!.slug, "the probe is the retailer without strikes");
  assert.deepEqual(second.recoveryProbes, [{ platform: "SHOPIFY", slug: probeSlug, outcome: "STILL_THROTTLED" }]);
  const escalated = (await pool.query(`SELECT * FROM platform_rate_limit_cooldowns`)).rows[0];
  assert.equal(escalated.strikes, 2);
  assert.equal(escalated.distinct_retailers, 1);
  assert.ok(Math.abs(minutesFromNow(escalated.cooldown_until) - 30) < 2);
  const probeState = (await pool.query(`SELECT rate_limit_strikes, rate_limited_until FROM retailers WHERE slug = $1`, [probeSlug])).rows[0];
  assert.equal(probeState.rate_limit_strikes, 0, "a throttled probe does not add a retailer strike");
  assert.ok(Math.abs(minutesFromNow(probeState.rate_limited_until) - 10) < 1);
  const probeEvent = (await pool.query(`SELECT platform_cooldown_triggered FROM rate_limit_events ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.equal(probeEvent.platform_cooldown_triggered, true);
  console.log("PASS after a cooldown a single probe goes first; a throttled probe escalates the platform cooldown only");

  // Fairness: retailers still recovering from 429 cannot take every slot (the platform itself has recovered).
  await pool.query(`UPDATE platform_rate_limit_cooldowns SET cooldown_until = now() - interval '3 hours'`);
  await pool.query(`UPDATE retailers SET rate_limited_until = NULL, rate_limit_strikes = 2, next_refresh_at = now() - interval '1 minute' WHERE slug = ANY($1)`, [hosts]);
  await pool.query(`UPDATE scrape_jobs SET next_attempt_at = scheduled_at WHERE status = 'PENDING' AND retailer_id = ANY($1::bigint[])`, [[...ids.values()]]);
  const healthy = await seedRetailer("Healthy", "rl-healthy", 24);
  const fairPlan = await runPriceRefreshCycle({ pool, retailerSlugs: [...hosts, "rl-healthy"], maxRetailers: 4, dryRun: true });
  const selectedIds = fairPlan.results.map(r => r.retailerId);
  assert.ok(selectedIds.includes(healthy), "a healthy retailer is selected");
  assert.equal(selectedIds.filter(id => id !== healthy).length, 1, "only one recovering retailer per cycle");
  assert.equal(fairPlan.rateLimitedRetailersHeldBack, 3);
  console.log("PASS retailers recovering from 429 are limited per cycle so they cannot monopolize capacity");

  // Retry-After is honoured, and success resets the strike count.
  await pool.query(`DELETE FROM rate_limit_events`);
  throttled = new Set();
  const raLog: FetchLog[] = [];
  const raHttp = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, fetcher: catalogFetch(raLog, url =>
    url.hostname === "rl-a.invalid"
      ? new Response("Too Many Requests", { status: 429, headers: { "content-type": "text/plain", "retry-after": "5400" } })
      : jsonResponse({ products: [cardProduct(501)] })) });
  await pool.query(`UPDATE scrape_jobs SET status = 'CANCELLED', finished_at = clock_timestamp() WHERE status = 'PENDING' AND retailer_id = ANY($1::bigint[])`, [[...ids.values()]]);
  await runPriceRefreshCycle({ pool, httpClient: raHttp, retailerSlugs: ["rl-a", "rl-b"], force: true, maxRetailers: 2, maxRateLimitedRetailersPerCycle: 2, random: () => 0.5 });
  const after = new Map((await pool.query(`SELECT slug, rate_limit_strikes, rate_limited_until, retailer_lifecycle_status FROM retailers WHERE slug IN ('rl-a','rl-b')`)).rows.map(r => [r.slug, r]));
  assert.ok(minutesFromNow(after.get("rl-a").rate_limited_until) >= 89, "Retry-After 5400 s outlasts the computed 40-minute pause");
  assert.equal((await pool.query(`SELECT retry_after_seconds FROM rate_limit_events`)).rows[0].retry_after_seconds, 5400);
  assert.equal(after.get("rl-b").rate_limit_strikes, 0, "a successful refresh resets strikes");
  assert.equal(after.get("rl-b").rate_limited_until, null);
  console.log("PASS Retry-After is honoured and a successful refresh clears the rate-limit state");
  await pool.query(`DELETE FROM platform_rate_limit_cooldowns`);
}

// ---- Recovery probe, mid-cycle cooldown stop, US scope, request accounting and deadline metrics ----
async function runP0SchedulingTests(): Promise<void> {
  await pool.query(`DELETE FROM rate_limit_events; DELETE FROM platform_rate_limit_cooldowns`);

  // Request routes are classified from the URL path only.
  assert.equal(classifyRequestRoute("https://a.example/robots.txt"), "robots");
  assert.equal(classifyRequestRoute("https://a.example/products.json?limit=250&page=3"), "catalog_page");
  assert.equal(classifyRequestRoute("https://a.example/collections/pokemon/products.json?page=2"), "catalog_page");
  assert.equal(classifyRequestRoute("https://a.example/collections.json?page=1"), "collection_discovery");
  assert.equal(classifyRequestRoute("https://a.example/meta.json"), "shop_metadata");
  assert.equal(classifyRequestRoute("https://a.example/products/charizard.json"), "product_page");
  assert.equal(classifyRequestRoute("https://a.example/sitemap_products_1.xml?from=1"), "sitemap");
  assert.equal(classifyRequestRoute("https://a.example/cart"), "other");
  assert.equal(classifyRequestRoute("not a url"), "other");
  console.log("PASS request routes are classified for accounting");

  // A. Successful recovery probe: one small job, strikes reset, then normal scheduling resumes.
  const probeHosts = ["pr-a", "pr-b", "pr-c"];
  for (const slug of probeHosts) await seedRetailer(`${slug} store`, slug, 24);
  await pool.query(`UPDATE retailers SET rate_limit_strikes = 3 WHERE slug IN ('pr-a', 'pr-b')`);
  await pool.query(
    `INSERT INTO platform_rate_limit_cooldowns (platform, cooldown_until, strikes, triggered_at, distinct_retailers, reason, updated_at)
     VALUES ('SHOPIFY', now() - interval '1 minute', 4, now() - interval '2 hours', 4, 'test', now() - interval '2 hours')`,
  );
  const probeLog: FetchLog[] = [];
  const events: Array<{ route: string; recoveryProbe: boolean; retailerSlug: string }> = [];
  const probeHttp = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 0,
    fetcher: catalogFetch(probeLog, url => jsonResponse({ products: [cardProduct(Number(url.searchParams.get("page") ?? 1) + 700)] })),
  });
  const probeCycle = {
    pool, httpClient: probeHttp, retailerSlugs: probeHosts, concurrency: 3, maxRetailers: 3, force: true,
    maxRateLimitedRetailersPerCycle: 3, defaultPageSize: 1, maxPagesPerRetailer: 10, random: () => 0.5,
    onRequest: (e: { route: string; recoveryProbe: boolean; retailerSlug: string }) => events.push(e),
  };
  const probed = await runPriceRefreshCycle(probeCycle);
  assert.equal(probed.processedJobs, 1);
  assert.equal(probed.results[0]!.slug, "pr-c", "the probe prefers a retailer without strikes");
  assert.equal(probed.deferredForRecoveryProbe, 2);
  assert.deepEqual(probed.recoveryProbes, [{ platform: "SHOPIFY", slug: "pr-c", outcome: "RECOVERED" }]);
  assert.ok(probed.results[0]!.requestsSent <= RECOVERY_PROBE_REQUEST_BUDGET, "the probe stays within its small budget");
  assert.equal(probeLog.filter(l => l.url.includes("pr-c.invalid")).length, 1, "exactly one catalog request although the store has more pages");
  assert.equal(probed.results[0]!.status, "PARTIAL", "a probe cut short by its budget saves progress for later");
  const recovered = (await pool.query(`SELECT strikes, updated_at > cooldown_until AS confirmed FROM platform_rate_limit_cooldowns WHERE platform = 'SHOPIFY'`)).rows[0];
  assert.equal(recovered.strikes, 1, "strikes return to the minimum");
  assert.equal(recovered.confirmed, true, "recovery is recorded after the cooldown's end");
  // A later cooldown on a recovered platform starts again at the base duration (15 min), not strike 5.
  const savedRow = (await pool.query(`SELECT * FROM platform_rate_limit_cooldowns WHERE platform = 'SHOPIFY'`)).rows[0];
  await pool.query(
    `INSERT INTO rate_limit_events (retailer_id, platform, host, observed_at, http_status, response_headers, rate_limit_strike, applied_pause_seconds)
     SELECT id, 'SHOPIFY', 'pr-a.invalid', clock_timestamp(), 429, '{}'::jsonb, 1, 600 FROM retailers WHERE slug = 'pr-a'`,
  );
  const restarted = await maybeStartPlatformCooldown(pool, {
    // One second later: the event's microsecond timestamp must not fall after a millisecond-rounded "now".
    platform: "SHOPIFY", atIso: new Date(Date.now() + 1000).toISOString(), windowSeconds: 600, minRetailers: 1, baseSeconds: 900,
    maxSeconds: 7200, jitterFactor: 1, retryAfterSeconds: null, reason: "test",
  });
  assert.ok(restarted && Math.abs(minutesFromNow(restarted) - 15) < 1, "base duration after a confirmed recovery");
  assert.equal((await pool.query(`SELECT strikes FROM platform_rate_limit_cooldowns`)).rows[0].strikes, 1);
  await pool.query(`DELETE FROM rate_limit_events`);
  await pool.query(
    `UPDATE platform_rate_limit_cooldowns SET cooldown_until = $1, strikes = $2, triggered_at = $3, updated_at = $4, reason = $5`,
    [savedRow.cooldown_until, savedRow.strikes, savedRow.triggered_at, savedRow.updated_at, savedRow.reason],
  );
  assert.ok(events.length > 0 && events.every(e => e.recoveryProbe && e.retailerSlug === "pr-c"));
  assert.ok(probed.requestStats["SHOPIFY:catalog_page"]!.requests >= 1);
  assert.equal(probed.requestStats["SHOPIFY:catalog_page"]!.ok, probed.requestStats["SHOPIFY:catalog_page"]!.requests);
  events.length = 0;
  const resumed = await runPriceRefreshCycle(probeCycle);
  assert.equal(resumed.deferredForRecoveryProbe, 0);
  assert.deepEqual(resumed.recoveryProbes, []);
  assert.ok(new Set(resumed.results.map(r => r.slug)).has("pr-a"), "after recovery every due retailer is scheduled again");
  assert.ok(events.every(e => !e.recoveryProbe));
  console.log("PASS a successful recovery probe resets platform strikes; normal scheduling resumes next cycle");

  // B. A cooldown that starts mid-cycle stops jobs already running on that platform at their next request.
  await pool.query(`DELETE FROM rate_limit_events; DELETE FROM platform_rate_limit_cooldowns`);
  const stopHosts = ["st-a", "st-b", "st-c", "st-slow"];
  for (const slug of stopHosts) await seedRetailer(`${slug} store`, slug, 24);
  const stopLog: FetchLog[] = [];
  const waitForCooldown = async () => {
    for (let i = 0; i < 500; i++) {
      if ((await pool.query(`SELECT 1 FROM platform_rate_limit_cooldowns WHERE cooldown_until > now()`)).rowCount) return;
      await new Promise(r => setTimeout(r, 20));
    }
    throw new Error("cooldown never started");
  };
  // Deterministic ordering (FRESH-FIX-1221): the 429s that start the cooldown are answered only once
  // st-slow has sent its first request, so st-slow is provably running when the cooldown begins.
  // Before, whether st-slow had registered as running depended on connection-pool timing.
  let markSlowStarted!: () => void;
  const slowStarted = new Promise<void>(resolve => { markSlowStarted = resolve; });
  const stopHttp = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 0,
    fetcher: async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.hostname === "st-slow.invalid") markSlowStarted();
      else await Promise.race([slowStarted, new Promise(r => setTimeout(r, 5_000))]);
      if (url.hostname === "st-slow.invalid" && url.pathname === "/products.json") await waitForCooldown();
      return catalogFetch(stopLog, u =>
        u.hostname === "st-slow.invalid"
          ? jsonResponse({ products: [cardProduct(Number(u.searchParams.get("page") ?? 1) + 800)] })
          : new Response("Too Many Requests", { status: 429, headers: { "content-type": "text/plain" } }))(input, init);
    },
  });
  const stopped = await runPriceRefreshCycle({
    pool, httpClient: stopHttp, retailerSlugs: stopHosts, concurrency: 4, maxRetailers: 4, force: true,
    defaultPageSize: 1, maxPagesPerRetailer: 10, random: () => 0.5,
  });
  assert.equal(stopped.rateLimitedJobs, 3);
  assert.equal(stopped.stoppedByCooldown, 1);
  const slow = stopped.results.find(r => r.slug === "st-slow")!;
  assert.equal(slow.status, "PARTIAL", "the running job ends as a partial refresh with progress kept");
  // Depending on timing the cooldown starts before or during the first catalog request; either way
  // nothing after it is sent.
  assert.equal(stopLog.filter(l => l.url.includes("st-slow") && !l.url.endsWith("page=1")).length, 0, "no request after the cooldown started");
  assert.ok(stopped.requestStats["SHOPIFY:catalog_page"]!.rateLimited === 3);
  console.log("PASS a cooldown starting mid-cycle stops in-flight jobs on that platform at their next request");
  await pool.query(`DELETE FROM rate_limit_events; DELETE FROM platform_rate_limit_cooldowns`);

  // C. Unfiltered cycles schedule only US retailers; explicit targets and the opt-in still work.
  const usId = await seedRetailer("US Store", "mk-us", 24);
  const caId = await seedRetailer("CA Store", "mk-ca", 24);
  await seedRetailer("Unknown Store", "mk-unknown", 24);
  await pool.query(`UPDATE retailers SET country_code = 'US' WHERE id = $1`, [usId]);
  await pool.query(`UPDATE retailers SET country_code = 'CA' WHERE id = $1`, [caId]);
  const unfiltered = await runPriceRefreshCycle({ pool, dryRun: true, maxRetailers: 500 });
  const runnable = (plan: typeof unfiltered.plan) => new Set(plan.filter(p => p.action === "ENQUEUE" || p.action === "RECLAIM_PENDING").map(p => p.slug));
  const planned = runnable(unfiltered.plan);
  assert.ok(planned.has("mk-us"));
  // FRESH-FIX-1221: default TARGET_FIRST shares one slot among non-target retailers (P0 excluded them).
  assert.ok(Number(planned.has("mk-ca")) + Number(planned.has("mk-unknown")) <= 1,
    "non-US and unverified retailers share at most one slot per cycle by default");
  assert.equal(unfiltered.marketPolicyMode, "TARGET_FIRST");
  const targetOnly = runnable((await runPriceRefreshCycle({ pool, dryRun: true, maxRetailers: 500, marketPolicy: { mode: "TARGET_ONLY" } })).plan);
  assert.ok(targetOnly.has("mk-us") && !targetOnly.has("mk-ca") && !targetOnly.has("mk-unknown"),
    "TARGET_ONLY keeps the P0 rule: other markets are never scheduled");
  const optIn = new Set((await runPriceRefreshCycle({ pool, dryRun: true, maxRetailers: 500, includeNonUsRetailers: true })).plan.map(p => p.slug));
  assert.ok(optIn.has("mk-ca") && optIn.has("mk-unknown"));
  const explicit = await runPriceRefreshCycle({ pool, dryRun: true, retailerSlug: "mk-ca" });
  assert.deepEqual(explicit.plan.map(p => p.slug), ["mk-ca"], "an explicit retailer target is always honoured");
  console.log("PASS unfiltered cycles: target-first shares one non-target slot, target-only excludes, explicit targets and opt-in apply");

  // D. Newly-fresh accounting and refresh-deadline metrics (mk-us is the only US retailer in this schema).
  const usHttp = new PoliteHttpClient({
    minHostDelayMs: 0, maxRetries: 0,
    fetcher: catalogFetch([], url => url.searchParams.get("page") === "1" || !url.searchParams.has("page")
      ? jsonResponse({ products: [cardProduct(901), cardProduct(902), cardProduct(903)] })
      : jsonResponse({ products: [] })),
  });
  const firstFill = await runPriceRefreshCycle({ pool, httpClient: usHttp, retailerSlug: "mk-us", force: true });
  assert.equal(firstFill.results[0]!.listingsNewlyFresh, 3, "new listings count as newly fresh");
  const again = await runPriceRefreshCycle({ pool, httpClient: usHttp, retailerSlug: "mk-us", force: true });
  assert.equal(again.results[0]!.listingsNewlyFresh, 0, "re-checking fresh listings is not freshness progress");
  await pool.query(`UPDATE listings SET first_seen_at = now() - interval '30 hours', last_checked_at = now() - interval '30 hours', last_seen_at = now() - interval '30 hours' WHERE retailer_id = $1`, [usId]);
  const revived = await runPriceRefreshCycle({ pool, httpClient: usHttp, retailerSlug: "mk-us", force: true });
  assert.equal(revived.results[0]!.listingsNewlyFresh, 3, "stale listings made fresh again are counted");

  const ids3 = (await pool.query<{ id: string }>(`SELECT id::text AS id FROM listings WHERE retailer_id = $1 ORDER BY id`, [usId])).rows.map(r => r.id);
  await pool.query(`UPDATE listings SET last_checked_at = now() - interval '23 hours 30 minutes' WHERE id = $1`, [ids3[0]]);
  await pool.query(`UPDATE listings SET last_checked_at = now() - interval '20 hours' WHERE id = $1`, [ids3[1]]);
  await pool.query(`UPDATE listings SET last_checked_at = now() - interval '30 hours' WHERE id = $1`, [ids3[2]]);
  const snap = await collectSchedulerMonitoringSnapshot(pool);
  assert.equal(snap.activeUsUsdListings, 3);
  assert.equal(snap.fresh24hListings, 2);
  assert.equal(snap.staleListings, 1);
  assert.equal(snap.expiringWithin1h, 1);
  assert.equal(snap.expiringWithin6h, 2);
  console.log("PASS newly-fresh listings are counted once and deadline metrics report the expiry queue");

  // The official freshness definition is unchanged: the one-pass snapshot equals the pre-P0 queries.
  await pool.query(`UPDATE listings SET last_checked_at = NULL WHERE id = (SELECT min(id) FROM listings WHERE retailer_id <> $1)`, [usId]);
  await pool.query(`UPDATE retailers SET country_code = 'US' WHERE slug IN ('pr-a', 'st-slow')`);
  const legacy = (await pool.query<{ a: number; f: number }>(`
    SELECT
      (SELECT count(*)::int FROM listings l JOIN retailers r ON r.id = l.retailer_id
        WHERE l.is_active = TRUE AND r.is_active = TRUE AND r.country_code = 'US' AND l.latest_currency = 'USD') AS a,
      (SELECT count(*)::int FROM listings l JOIN retailers r ON r.id = l.retailer_id
        WHERE l.is_active = TRUE AND r.is_active = TRUE AND r.country_code = 'US' AND l.latest_currency = 'USD'
          AND l.last_checked_at IS NOT NULL AND l.last_checked_at BETWEEN now() - interval '24 hours' AND now()) AS f`)).rows[0]!;
  const current = await collectSchedulerMonitoringSnapshot(pool);
  assert.ok(legacy.a > 3, "the comparison covers more than one retailer");
  assert.equal(current.activeUsUsdListings, legacy.a);
  assert.equal(current.fresh24hListings, legacy.f);
  assert.equal(current.staleListings, legacy.a - legacy.f);
  console.log("PASS the snapshot's denominator and fresh count equal the pre-P0 definition");
}

// ---- Release review: probe exclusivity across processes, probe request limit, restarts, explicit targets ----
async function runReleaseReviewTests(): Promise<void> {
  await pool.query(`DELETE FROM rate_limit_events; DELETE FROM platform_rate_limit_cooldowns`);
  const awaitRecovery = () => pool.query(
    `INSERT INTO platform_rate_limit_cooldowns (platform, cooldown_until, strikes, triggered_at, distinct_retailers, reason, updated_at)
     VALUES ('SHOPIFY', now() - interval '1 minute', 4, now() - interval '2 hours', 3, 'test', now() - interval '2 hours')
     ON CONFLICT (platform) DO UPDATE SET cooldown_until = EXCLUDED.cooldown_until, strikes = 4,
       triggered_at = EXCLUDED.triggered_at, updated_at = EXCLUDED.updated_at, reason = 'test'`,
  );
  type Seen = { url: string; slug: string };
  const routeOf = (u: string) => (new URL(u).pathname === "/robots.txt" ? "robots" : "catalog");

  // R1. The probe sends exactly one catalog request, with robots.txt uncached and cached.
  for (const slug of ["rv-a", "rv-b", "rv-c", "rv-d"]) await seedRetailer(`${slug} store`, slug, 24);
  await awaitRecovery();
  const r1: Seen[] = [];
  const pagingFetch: typeof fetch = async input => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    r1.push({ url, slug: new URL(url).hostname.replace(".invalid", "") });
    if (routeOf(url) === "robots") return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } });
    return jsonResponse({ products: [cardProduct(Number(new URL(url).searchParams.get("page") ?? 1) + 950)] });
  };
  const sharedHttp = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 2, retryBaseDelayMs: 1, fetcher: pagingFetch });
  const rvCycle = { pool, httpClient: sharedHttp, retailerSlugs: ["rv-a"], force: true, defaultPageSize: 1, maxPagesPerRetailer: 10, random: () => 0.5 };
  const uncached = await runPriceRefreshCycle(rvCycle);
  assert.equal(uncached.recoveryProbes[0]!.outcome, "RECOVERED");
  assert.deepEqual(r1.map(r => routeOf(r.url)), ["robots", "catalog"], "uncached: one policy check and one catalog request");
  await awaitRecovery();
  r1.length = 0;
  sharedHttp.seedRobotsRules("https://rv-b.invalid", "User-agent: *\nAllow: /\n");
  const cachedRun = await runPriceRefreshCycle({ ...rvCycle, retailerSlugs: ["rv-b"] });
  assert.equal(cachedRun.recoveryProbes[0]!.outcome, "RECOVERED");
  assert.deepEqual(r1.map(r => routeOf(r.url)), ["catalog"], "cached robots.txt: the spare slot is not used for a second page");
  console.log("PASS a recovery probe sends exactly one catalog request with or without a cached robots.txt");

  // R2. Two worker processes (separate connection pools) never hold the same probe slot.
  await awaitRecovery();
  const otherProcess = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
  try {
    let entered!: () => void;
    const probeEntered = new Promise<void>(r => { entered = r; });
    let release!: () => void;
    const releaseProbe = new Promise<void>(r => { release = r; });
    const r2: Seen[] = [];
    const blockingFetch: typeof fetch = async input => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const slug = new URL(url).hostname.replace(".invalid", "");
      r2.push({ url, slug });
      if (routeOf(url) === "robots") return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } });
      if (slug === "rv-c") {
        entered();
        await releaseProbe;
      }
      return new Response("Too Many Requests", { status: 429, headers: { "content-type": "text/plain" } });
    };
    const mk = () => new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, fetcher: blockingFetch });
    const first = runPriceRefreshCycle({ pool, httpClient: mk(), retailerSlugs: ["rv-c"], force: true, random: () => 0.5 });
    await probeEntered;
    const second = await runPriceRefreshCycle({ pool: otherProcess, httpClient: mk(), retailerSlugs: ["rv-d"], force: true, random: () => 0.5 });
    assert.deepEqual(second.recoveryProbes, [{ platform: "SHOPIFY", slug: "rv-d", outcome: "SLOT_TAKEN" }]);
    assert.equal(r2.filter(r => r.slug === "rv-d").length, 0, "the second process sends nothing while the slot is held");
    release();
    const firstDone = await first;
    assert.deepEqual(firstDone.recoveryProbes, [{ platform: "SHOPIFY", slug: "rv-c", outcome: "STILL_THROTTLED" }]);
    assert.equal(r2.filter(r => r.slug === "rv-c" && routeOf(r.url) === "catalog").length, 1);
    // A restarted process (new pool and client) sees the restarted cooldown and sends nothing.
    r2.length = 0;
    const afterRestart = await runPriceRefreshCycle({ pool: otherProcess, httpClient: mk(), retailerSlugs: ["rv-c", "rv-d"], force: true });
    assert.equal(r2.length, 0);
    assert.ok(afterRestart.plan.every(p => p.action === "SKIP_PAUSED"));
    const lockFree = (await pool.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'`)).rows[0].n;
    assert.equal(lockFree, 0, "no advisory lock is left behind");
  } finally {
    await otherProcess.end();
  }
  console.log("PASS two worker processes never probe the same platform at once; cooldowns survive restarts");

  // R3. A probe slot taken after another process already resolved recovery sends nothing (re-check under the lock).
  await awaitRecovery();
  await pool.query(`UPDATE retailers SET rate_limited_until = NULL, next_refresh_at = now() - interval '1 minute' WHERE slug = 'rv-d'`);
  await pool.query(`UPDATE scrape_jobs SET status = 'CANCELLED', finished_at = clock_timestamp() WHERE status = 'PENDING' AND retailer_id IN (SELECT id FROM retailers WHERE slug LIKE 'rv-%')`);
  const hookedPool = new Proxy(pool, {
    get(target, prop) {
      if (prop === "connect") {
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(c, cp) {
              if (cp === "query") {
                return async (...args: unknown[]) => {
                  if (String(args[0]).includes("pg_try_advisory_lock")) {
                    // Another process finished a successful probe between this cycle's plan and its lock.
                    await target.query(`UPDATE platform_rate_limit_cooldowns SET strikes = 1, updated_at = clock_timestamp()`);
                  }
                  return (c.query as (...a: unknown[]) => unknown)(...args);
                };
              }
              const v = Reflect.get(c, cp);
              return typeof v === "function" ? v.bind(c) : v;
            },
          });
        };
      }
      const v = Reflect.get(target, prop);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const r3: Seen[] = [];
  const resolved = await runPriceRefreshCycle({
    pool: hookedPool, retailerSlugs: ["rv-d"], force: true,
    httpClient: new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, fetcher: async input => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      r3.push({ url, slug: "rv-d" });
      return jsonResponse({ products: [] });
    } }),
  });
  assert.deepEqual(resolved.recoveryProbes, [{ platform: "SHOPIFY", slug: "rv-d", outcome: "ALREADY_RESOLVED" }]);
  assert.equal(r3.length, 0);
  console.log("PASS a probe whose platform was resolved meanwhile is not sent");

  // R4. Explicit targets and --force never bypass access restrictions, retailer pauses or a platform cooldown.
  await pool.query(`DELETE FROM platform_rate_limit_cooldowns`);
  const authId = await seedRetailer("Auth Store", "ex-auth", 24);
  const pausedId = await seedRetailer("Paused Store", "ex-paused", 24);
  const caAuthId = await seedRetailer("CA Auth Store", "ex-ca-auth", 24);
  await pool.query(`UPDATE retailers SET retailer_lifecycle_status = 'REQUIRES_AUTHORIZED_ACCESS' WHERE id IN ($1, $2)`, [authId, caAuthId]);
  await pool.query(`UPDATE retailers SET country_code = 'CA' WHERE id = $1`, [caAuthId]);
  await pool.query(`UPDATE retailers SET rate_limited_until = now() + interval '1 hour', rate_limit_strikes = 2 WHERE id = $1`, [pausedId]);
  const r4: string[] = [];
  const r4Http = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, fetcher: async input => {
    r4.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return jsonResponse({ products: [] });
  } });
  for (const slug of ["ex-auth", "ex-paused", "ex-ca-auth"]) {
    const res = await runPriceRefreshCycle({ pool, httpClient: r4Http, retailerSlug: slug, force: true, includeNonUsRetailers: true });
    assert.equal(res.processedJobs, 0, `${slug} is not refreshed`);
    assert.equal(res.plan[0]!.action, "SKIP_PAUSED");
  }
  await pool.query(
    `INSERT INTO platform_rate_limit_cooldowns (platform, cooldown_until, strikes, triggered_at, distinct_retailers, reason, updated_at)
     VALUES ('SHOPIFY', now() + interval '30 minutes', 2, now(), 3, 'test', now())`,
  );
  const underCooldown = await runPriceRefreshCycle({ pool, httpClient: r4Http, retailerSlugs: ["rv-a", "rv-b"], force: true, includeNonUsRetailers: true });
  assert.equal(underCooldown.processedJobs, 0);
  assert.ok(underCooldown.plan.every(p => /Platform-wide rate-limit cooldown/.test(p.reason)));
  assert.equal(r4.length, 0, "no request reaches a restricted or cooling-down retailer");
  await pool.query(`DELETE FROM platform_rate_limit_cooldowns`);
  console.log("PASS explicit targets and --force cannot bypass access restrictions, pauses or platform cooldowns");

  // R5. An inconclusive probe (5xx, network error) holds the platform; no immediate re-probe with another store.
  for (const slug of ["in-a", "in-b", "in-c"]) await seedRetailer(`${slug} store`, slug, 24);
  await awaitRecovery();
  const r5: Seen[] = [];
  let mode: "500" | "network" | "ok" = "500";
  const r5Fetch: typeof fetch = async input => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    r5.push({ url, slug: new URL(url).hostname.replace(".invalid", "") });
    if (routeOf(url) === "robots") return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "content-type": "text/plain" } });
    if (mode === "500") return new Response("upstream error", { status: 500, headers: { "content-type": "text/plain" } });
    if (mode === "network") throw new TypeError("socket hang up");
    return jsonResponse({ products: [cardProduct(990)] });
  };
  const r5Cycle = () => runPriceRefreshCycle({
    pool, retailerSlugs: ["in-a", "in-b", "in-c"], maxRetailers: 3, random: () => 0.5,
    httpClient: new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 2, retryBaseDelayMs: 1, fetcher: r5Fetch }),
  });
  const expireHold = () => pool.query(
    `UPDATE platform_rate_limit_cooldowns SET cooldown_until = cooldown_until - interval '16 minutes', updated_at = updated_at - interval '16 minutes'`,
  );
  const inc1 = await r5Cycle();
  assert.equal(inc1.recoveryProbes.length, 1);
  assert.equal(inc1.recoveryProbes[0]!.outcome, "INCONCLUSIVE");
  assert.equal(r5.filter(r => routeOf(r.url) === "catalog").length, 1, "the 5xx is not retried by a probe");
  const held = (await pool.query(`SELECT strikes, cooldown_until, updated_at < cooldown_until AS awaiting FROM platform_rate_limit_cooldowns`)).rows[0];
  assert.equal(held.strikes, 4, "an inconclusive probe does not escalate");
  assert.ok(Math.abs(minutesFromNow(held.cooldown_until) - 15) < 1, "the platform is held for the base duration");
  assert.equal(held.awaiting, true, "after the hold the platform still needs a probe");
  r5.length = 0;
  const immediate = await r5Cycle();
  assert.equal(r5.length, 0, "no immediate second probe with another retailer");
  assert.deepEqual(immediate.recoveryProbes, []);
  assert.ok(immediate.plan.every(p => p.action === "SKIP_PAUSED"));
  // After the hold: exactly one new probe. A network error is also inconclusive and holds again.
  await expireHold();
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE slug LIKE 'in-%'`);
  await pool.query(`UPDATE scrape_jobs SET next_attempt_at = now() - interval '1 minute' WHERE status = 'PENDING' AND retailer_id IN (SELECT id FROM retailers WHERE slug LIKE 'in-%')`);
  mode = "network";
  const inc2 = await r5Cycle();
  assert.equal(inc2.recoveryProbes.length, 1);
  assert.equal(inc2.recoveryProbes[0]!.outcome, "INCONCLUSIVE");
  assert.equal(r5.filter(r => routeOf(r.url) === "catalog").length, 1);
  assert.ok(minutesFromNow((await pool.query(`SELECT cooldown_until FROM platform_rate_limit_cooldowns`)).rows[0].cooldown_until) > 14);
  // A conclusive probe after the next hold ends the cycle of holds.
  await expireHold();
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE slug LIKE 'in-%'`);
  await pool.query(`UPDATE scrape_jobs SET next_attempt_at = now() - interval '1 minute' WHERE status = 'PENDING' AND retailer_id IN (SELECT id FROM retailers WHERE slug LIKE 'in-%')`);
  mode = "ok";
  const ok3 = await r5Cycle();
  assert.equal(ok3.recoveryProbes[0]!.outcome, "RECOVERED");
  await pool.query(`DELETE FROM platform_rate_limit_cooldowns`);
  console.log("PASS an inconclusive probe holds the platform for the base duration; no immediate re-probe");
}

/** Shopify product with one variant per entry of `available`, all at `cents`. */
function stockProduct(id: number, available: boolean[], cents = 200) {
  return {
    id,
    title: `Mock Card ${id} [SVI-${String(id % 1000).padStart(3, "0")}] - Near Mint`,
    handle: `mock-card-${id}`,
    product_type: "Pokemon Single",
    tags: ["Pokemon", "Single"],
    body_html: "",
    variants: available.map((a, v) => ({
      id: id * 10 + v, title: ["Near Mint", "Lightly Played", "Moderately Played"][v] ?? `V${v}`,
      price: (cents / 100).toFixed(2), available: a, sku: `MC-${id}-${v}`,
    })),
  };
}

async function runP1CoverageTests(): Promise<void> {
  // A store with a large collection (products 1..300), a subset (1..100), and a collection with
  // its own products (5001..5010, including a $0.10 card only this store sells).
  const covLog: FetchLog[] = [];
  const membership: Record<string, number[]> = {
    "all-singles": Array.from({ length: 300 }, (_, i) => i + 1),
    "pokemon-subset": Array.from({ length: 100 }, (_, i) => i + 1),
    "sealed-own": Array.from({ length: 10 }, (_, i) => 5001 + i),
  };
  const covHttp = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1,
    fetcher: catalogFetch(covLog, url => {
      if (!url.pathname.startsWith("/collections/")) return jsonResponse({ products: [] });
      const handle = url.pathname.split("/")[2]!;
      const ids = membership[handle] ?? [];
      const page = Number(url.searchParams.get("page") ?? "1");
      const limit = Number(url.searchParams.get("limit") ?? "250");
      const slice = ids.slice((page - 1) * limit, page * limit);
      return jsonResponse({ products: slice.map(id => stockProduct(id, [true], id === 5005 ? 10 : 200)) });
    }) });
  const covId = await seedSubfeedRetailer("cov", Object.keys(membership).map(h => ({
    endpoint_url: `https://cov.invalid/collections/${h}/products.json`, collection_handle: h,
    collection_title: h.replace("-", " "), reported_products_count: membership[h]!.length,
    scan_status: "PENDING", next_page: 1, page_size: 250,
  })));
  const cycle = (extra: Record<string, unknown> = {}) => runPriceRefreshCycle({
    pool, httpClient: covHttp, retailerSlug: "cov", enableShopifySubfeeds: true,
    maxPagesPerRetailer: 10, defaultMaxRequestsPerRetailer: 40, ...extra,
  });
  const makeDue = async (hours = 25) => {
    await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - make_interval(hours => $2)
                      WHERE retailer_id = $1 AND collection_handle <> '__root_head__'`, [covId, hours]);
    await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [covId]);
  };
  const fetchedHandles = () => [...new Set(covLog.map(l => new URL(l.url).pathname.split("/")[2]).filter(Boolean))].sort();
  // First passes with coverage off (P0): every collection is fetched once.
  await cycle();
  assert.deepEqual(fetchedHandles(), ["all-singles", "pokemon-subset", "sealed-own"]);
  const listingsBefore = (await pool.query(`SELECT count(*)::int n, count(*) FILTER (WHERE is_active)::int active FROM listings WHERE retailer_id = $1`, [covId])).rows[0];
  assert.equal(listingsBefore.active, 310);
  const historyBefore = (await pool.query(`SELECT count(*)::int n FROM price_history WHERE retailer_id = $1`, [covId])).rows[0].n;

  // A. Coverage on: the subset is deferred; the large and the exclusive collections are fetched;
  // the subset's listings are still refreshed through the large collection.
  await makeDue();
  await pool.query(`UPDATE listings SET last_checked_at = now() - interval '25 hours' WHERE retailer_id = $1`, [covId]);
  covLog.length = 0;
  const a = await cycle({ collectionCoverage: { revalidateHours: 72 } });
  assert.deepEqual(fetchedHandles(), ["all-singles", "sealed-own"], "the redundant subset is not fetched");
  assert.equal(a.coveragePlansRecomputed, 1);
  assert.equal(a.coverageDeferredCollections, 1);
  const decisions = Object.fromEntries((await pool.query(
    `SELECT collection_handle h, coverage_decision d, coverage_deferred_until u, scan_started_at s
     FROM catalog_subfeed_checkpoints WHERE retailer_id = $1`, [covId])).rows.map(r => [r.h, r]));
  assert.equal(decisions["pokemon-subset"].d, "DEFER_REDUNDANT");
  assert.equal(decisions["all-singles"].d, "REFRESH");
  assert.equal(decisions["sealed-own"].d, "REFRESH", "a collection with its own offers (incl. the $0.10 card) is always refreshed");
  assert.equal(decisions["__root_head__"].d, "REFRESH");
  assert.ok(Math.abs(decisions["pokemon-subset"].u.getTime() - (Date.now() - 25 * 3_600_000 + 72 * 3_600_000)) < 120_000,
    "deferred until its last pass start + 72 h");
  const fresh = (await pool.query(
    `SELECT count(*) FILTER (WHERE last_checked_at > now() - interval '1 hour')::int fresh, count(*)::int n
     FROM listings WHERE retailer_id = $1 AND is_active`, [covId])).rows[0];
  assert.equal(fresh.fresh, 310, "every listing was verified this cycle, including the deferred subset's");
  const cheap = (await pool.query(`SELECT latest_price_cents::int AS latest_price_cents, is_active FROM listings WHERE retailer_id = $1 AND offer_key LIKE 'shopify:5005:%'`, [covId])).rows[0];
  assert.deepEqual(cheap, { latest_price_cents: 10, is_active: true });
  const covRetailer = (await pool.query(`SELECT next_refresh_at FROM retailers WHERE id = $1`, [covId])).rows[0];
  assert.ok(minutesFromNow(covRetailer.next_refresh_at) > 22 * 60, "a deferred collection does not keep the retailer due");
  console.log("PASS coverage plan defers a redundant collection; every listing is still verified; own and low-price offers kept");

  // B. The SQL planner agrees: with coverage honoured the retailer has no due collection.
  const cand = await loadRetailerRefreshCandidates(pool, { retailerSlug: "cov", subfeedDue: { honourCoverage: true } });
  assert.equal(cand[0]!.hasDueSubfeeds, false);
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '25 hours' WHERE retailer_id = $1 AND collection_handle = 'pokemon-subset'`, [covId]);
  assert.equal((await loadRetailerRefreshCandidates(pool, { retailerSlug: "cov", subfeedDue: { honourCoverage: true } }))[0]!.hasDueSubfeeds, false,
    "still deferred: its own deadline passed but its revalidation time has not");
  assert.equal((await loadRetailerRefreshCandidates(pool, { retailerSlug: "cov" }))[0]!.hasDueSubfeeds, true,
    "with coverage off the stored decision is ignored (reversible)");
  console.log("PASS planner SQL honours coverage deferrals only when coverage is enabled");

  // C. Reversible: a cycle without --collection-coverage fetches the deferred collection as in P0.
  covLog.length = 0;
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [covId]);
  await cycle();
  assert.deepEqual(fetchedHandles(), ["pokemon-subset"]);
  console.log("PASS disabling coverage restores P0 scheduling without touching stored data");

  // D. Revalidation and membership change: 72 h later the subset is fetched again and shows a new
  // product that no other collection has; the next plan refreshes it every interval.
  membership["pokemon-subset"] = [...membership["pokemon-subset"]!, 7001];
  await makeDue(73);
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET coverage_deferred_until = now() - interval '1 minute',
                    coverage_planned_at = now() - interval '7 hours' WHERE retailer_id = $1`, [covId]);
  covLog.length = 0;
  await cycle({ collectionCoverage: { revalidateHours: 72 } });
  assert.ok(fetchedHandles().includes("pokemon-subset"), "revalidation fetched the deferred collection");
  assert.equal((await pool.query(`SELECT count(*)::int n FROM listings WHERE retailer_id = $1 AND offer_key LIKE 'shopify:7001:%'`, [covId])).rows[0].n, 1,
    "the new product in a previously redundant feed was discovered");
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET coverage_planned_at = now() - interval '7 hours' WHERE retailer_id = $1`, [covId]);
  await makeDue();
  covLog.length = 0;
  await cycle({ collectionCoverage: { revalidateHours: 72 } });
  const after = (await pool.query(`SELECT coverage_decision d FROM catalog_subfeed_checkpoints WHERE retailer_id = $1 AND collection_handle = 'pokemon-subset'`, [covId])).rows[0];
  assert.equal(after.d, "REFRESH", "a feed with an exclusive product is necessary again");
  assert.ok(fetchedHandles().includes("pokemon-subset"));
  console.log("PASS revalidation discovers new products in a deferred feed and the plan reverses");

  // E. Data preservation across all coverage cycles: nothing deactivated, history only appended.
  const listingsAfter = (await pool.query(`SELECT count(*)::int n, count(*) FILTER (WHERE is_active)::int active FROM listings WHERE retailer_id = $1`, [covId])).rows[0];
  assert.equal(listingsAfter.active, 311);
  assert.equal(listingsAfter.n, listingsBefore.n + 1);
  assert.ok((await pool.query(`SELECT count(*)::int n FROM price_history WHERE retailer_id = $1`, [covId])).rows[0].n >= historyBefore);
  console.log("PASS coverage scheduling preserves listings and price history");

  // F. Interrupted scans are never deferred and resume from their checkpoint.
  membership["all-singles"] = Array.from({ length: 600 }, (_, i) => i + 1);
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_status = 'IN_PROGRESS', next_page = 2, page_size = 250,
                    coverage_planned_at = now() - interval '7 hours'
                    WHERE retailer_id = $1 AND collection_handle = 'all-singles'`, [covId]);
  await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [covId]);
  covLog.length = 0;
  await cycle({ collectionCoverage: {} });
  const resumed = covLog.filter(l => l.url.includes("/all-singles/")).map(l => Number(new URL(l.url).searchParams.get("page")));
  assert.equal(resumed[0], 2, "the interrupted pass resumed at its checkpoint page");
  const midDecision = (await pool.query(`SELECT coverage_decision d FROM catalog_subfeed_checkpoints WHERE retailer_id = $1 AND collection_handle = 'all-singles'`, [covId])).rows[0];
  assert.equal(midDecision.d, "REFRESH");
  console.log("PASS interrupted collections are refreshed and resume from their checkpoint under coverage planning");

  // G. Concurrent workers with coverage planning: no collection fetched twice.
  await makeDue();
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET coverage_planned_at = NULL WHERE retailer_id = $1`, [covId]);
  covLog.length = 0;
  const entry = { sourceRowNumber: null, sourceFile: "test", name: "cov store", slug: "cov", normalizedDomain: "cov.invalid",
    homepageUrl: "https://cov.invalid", catalogUrl: null, exactProductUrl: null, feedUrl: null, feedNote: null };
  const runOnce = (worker: string) => runShopifyCollectionSubfeedsIngestion(entry, covHttp, new ShopifyAdapter(covHttp), {
    retailerId: covId, originUrl: "https://cov.invalid", primaryEndpointUrl: "https://cov.invalid/products.json", currency: "USD",
    pool, workerId: worker, pageSize: 250, maxPagesPerSubfeed: 5, refreshIntervalHours: 24, collectionCoverage: {},
  });
  await Promise.all([runOnce("w1"), runOnce("w2")]);
  const firsts = covLog.filter(l => new URL(l.url).searchParams.get("page") === "1").map(l => new URL(l.url).pathname);
  assert.equal(firsts.length, new Set(firsts).size, `no collection fetched twice: ${firsts.join(", ")}`);
  console.log("PASS concurrent workers with coverage planning fetch each collection at most once");

  // H. Cooldowns still win: an active platform cooldown blocks a coverage + deadline cycle entirely.
  await makeDue();
  await pool.query(`INSERT INTO platform_rate_limit_cooldowns (platform, cooldown_until, strikes, reason, triggered_at, distinct_retailers)
                    VALUES ('SHOPIFY', now() + interval '1 hour', 1, 'test', now(), 3)`);
  covLog.length = 0;
  const blocked = await cycle({ collectionCoverage: {}, schedulingMode: "DEADLINE", force: true });
  assert.equal(covLog.length, 0);
  assert.equal(blocked.processedJobs, 0);
  await pool.query(`DELETE FROM platform_rate_limit_cooldowns`);
  console.log("PASS cooldowns are enforced with coverage and deadline scheduling enabled");
}

async function runP1InStockTests(): Promise<void> {
  // Full collection: products 1..60, three variants each; products 1..40 have their first variant
  // in stock. The in-stock collection returns products 1..40 (all their variants).
  const log: FetchLog[] = [];
  const inStockIds = new Set(Array.from({ length: 40 }, (_, i) => i + 1));
  const avail = (id: number) => [inStockIds.has(id), false, false];
  const feeds: Record<string, () => number[]> = {
    "pokemon-singles": () => Array.from({ length: 60 }, (_, i) => i + 1),
    "pokemon-singles-instock": () => [...inStockIds].sort((x, y) => x - y),
  };
  const http = new PoliteHttpClient({ minHostDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 1,
    fetcher: catalogFetch(log, url => {
      if (!url.pathname.startsWith("/collections/")) return jsonResponse({ products: [] });
      const ids = feeds[url.pathname.split("/")[2]!]?.() ?? [];
      const page = Number(url.searchParams.get("page") ?? "1");
      return jsonResponse({ products: page === 1 ? ids.map(id => stockProduct(id, avail(id))) : [] });
    }) });
  const id = await seedSubfeedRetailer("stockstore", Object.keys(feeds).map(h => ({
    endpoint_url: `https://stockstore.invalid/collections/${h}/products.json`, collection_handle: h,
    collection_title: h, reported_products_count: feeds[h]!().length, scan_status: "PENDING", next_page: 1, page_size: 250,
  })));
  const cycle = (extra: Record<string, unknown> = {}) => runPriceRefreshCycle({
    pool, httpClient: http, retailerSlug: "stockstore", enableShopifySubfeeds: true,
    maxPagesPerRetailer: 10, defaultMaxRequestsPerRetailer: 40, ...extra,
  });
  const makeDue = async () => {
    await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '25 hours'
                      WHERE retailer_id = $1 AND collection_handle <> '__root_head__'`, [id]);
    await pool.query(`UPDATE retailers SET next_refresh_at = now() - interval '1 minute' WHERE id = $1`, [id]);
  };
  const handles = () => [...new Set(log.map(l => new URL(l.url).pathname.split("/")[2]).filter(Boolean))].sort();
  await cycle();
  assert.equal((await pool.query(`SELECT count(*)::int n FROM listings WHERE retailer_id = $1 AND is_active`, [id])).rows[0].n, 180);

  // A. Prefer in-stock: the verified in-stock feed refreshes; the full collection reconciles later.
  await makeDue();
  await pool.query(`UPDATE listings SET last_checked_at = now() - interval '25 hours' WHERE retailer_id = $1`, [id]);
  log.length = 0;
  const coverage = { preferInStock: true, reconcileHours: 72, revalidateHours: 72 };
  await cycle({ collectionCoverage: coverage });
  assert.deepEqual(handles(), ["pokemon-singles-instock"]);
  const d = Object.fromEntries((await pool.query(
    `SELECT collection_handle h, coverage_decision d FROM catalog_subfeed_checkpoints WHERE retailer_id = $1`, [id])).rows.map(r => [r.h, r.d]));
  assert.equal(d["pokemon-singles"], "RECONCILE");
  assert.equal(d["pokemon-singles-instock"], "REFRESH_IN_STOCK");
  // Only offers actually observed got a fresh timestamp: products 41..60 (sold out) were not observed.
  const rows = (await pool.query(
    `SELECT split_part(offer_key, ':', 2)::int AS pid, bool_and(last_checked_at > now() - interval '1 hour') fresh, bool_and(is_active) active
     FROM listings WHERE retailer_id = $1 GROUP BY 1`, [id])).rows;
  assert.ok(rows.filter(r => r.pid <= 40).every(r => r.fresh), "in-stock products verified");
  assert.ok(rows.filter(r => r.pid > 40).every(r => !r.fresh), "unavailable products are not given a fresh timestamp");
  assert.ok(rows.every(r => r.active), "unavailable inventory is retained");
  console.log("PASS verified in-stock feed refreshes each interval; sold-out inventory is kept and not marked fresh");

  // B. Stock transitions: product 10 sells out (leaves the in-stock feed); product 45 restocks.
  inStockIds.delete(10);
  inStockIds.add(45);
  await makeDue();
  log.length = 0;
  await cycle({ collectionCoverage: coverage });
  assert.deepEqual(handles(), ["pokemon-singles-instock"]);
  const p10 = (await pool.query(`SELECT bool_and(is_active) active, bool_or(latest_in_stock) in_stock FROM listings WHERE retailer_id = $1 AND offer_key LIKE 'shopify:10:%'`, [id])).rows[0];
  assert.equal(p10.active, true, "absence from an in-stock feed never delists");
  const p45 = (await pool.query(`SELECT bool_or(latest_in_stock) in_stock, bool_and(last_checked_at > now() - interval '1 hour') fresh FROM listings WHERE retailer_id = $1 AND offer_key LIKE 'shopify:45:%'`, [id])).rows[0];
  assert.deepEqual(p45, { in_stock: true, fresh: true }, "a restock is seen through the in-stock feed");
  console.log("PASS stock transitions: sell-outs are retained, restocks are discovered by the in-stock feed");

  // C. Reconciliation: when the full collection's reconciliation time passes it is fully passed,
  // which records product 10's sold-out state with a real observation.
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET coverage_deferred_until = now() - interval '1 minute' WHERE retailer_id = $1 AND collection_handle = 'pokemon-singles'`, [id]);
  await makeDue();
  log.length = 0;
  await cycle({ collectionCoverage: coverage });
  assert.ok(handles().includes("pokemon-singles"), "the full collection reconciled");
  const p10b = (await pool.query(`SELECT bool_or(latest_in_stock) in_stock, bool_and(last_checked_at > now() - interval '1 hour') fresh, bool_and(is_active) active
                                  FROM listings WHERE retailer_id = $1 AND offer_key LIKE 'shopify:10:%'`, [id])).rows[0];
  assert.deepEqual(p10b, { in_stock: false, fresh: true, active: true });
  console.log("PASS reconciliation passes the full collection and records sold-out state from an actual observation");
}

async function runP1DeadlineTests(): Promise<void> {
  // A. Lead parity: SQL and runner agree on which collections are due with a per-collection lead.
  const { subfeedLeadMs } = await import("../services/refreshPriority.js");
  const { subfeedDueSql } = await import("../services/priceRefreshScheduler.js");
  const leadId = await seedSubfeedRetailer("leadstore", Array.from({ length: 12 }, (_, i) => ({
    endpoint_url: `https://leadstore.invalid/collections/c${i}/products.json`, collection_handle: `c${i}`, collection_title: `C ${i}`,
    reported_products_count: 10, scan_status: "EXHAUSTED", next_page: 1, page_size: 250,
  })));
  // Pass starts spread between 21.5 and 24 hours ago: with a 30..150 min lead some are due, some not.
  await pool.query(`UPDATE catalog_subfeed_checkpoints SET scan_started_at = now() - interval '21 hours 30 minutes' - (id % 12) * interval '12 minutes',
                    last_synced_at = now() - interval '21 hours'
                    WHERE retailer_id = $1 AND collection_handle <> '__root_head__'`, [leadId]);
  const sqlDue = new Map((await pool.query(
    `SELECT sf.id::text AS id, ${subfeedDueSql({ lead: { minMinutes: 30, maxMinutes: 150 } })} AS due
     FROM catalog_subfeed_checkpoints sf JOIN retailers r ON r.id = sf.retailer_id
     WHERE r.id = $1 AND sf.collection_handle <> '__root_head__'`, [leadId])).rows.map(r => [r.id, r.due as boolean]));
  const nowMs = Date.now();
  const subs = (await loadCatalogSubfeeds(leadId, pool)).filter(sf => sf.collectionHandle !== "__root_head__");
  let dueCount = 0;
  for (const sf of subs) {
    const jsDue = subfeedDeadlineMs(sf, 24 * 3_600_000, nowMs)! - subfeedLeadMs(sf.id, 30, 150) <= nowMs;
    // Skip values within 2 s of the boundary (clock difference between the two evaluations).
    const margin = Math.abs(subfeedDeadlineMs(sf, 24 * 3_600_000, nowMs)! - subfeedLeadMs(sf.id, 30, 150) - nowMs);
    if (margin > 2000) assert.equal(sqlDue.get(sf.id), jsDue, `parity for ${sf.collectionHandle}`);
    if (jsDue) dueCount++;
  }
  assert.ok(dueCount > 0 && dueCount < subs.length, `a mix of due and not-yet-due collections (${dueCount}/${subs.length})`);
  console.log("PASS per-collection lead: planner SQL and runner agree; collections fall due before their deadline, spread apart");

  // B. Deadline mode orders retailers by inventory at risk, with a fairness slot.
  const ids: Record<string, string> = {};
  for (const [slug, stale] of [["dl-big", 50], ["dl-mid", 20], ["dl-small", 2], ["dl-old", 1]] as const) {
    ids[slug] = await seedRetailer(`${slug} store`, slug, 24);
    // dl-old has waited longest since it fell due (next_refresh_at), and has the least inventory at risk.
    await pool.query(`UPDATE retailers SET country_code = 'US', next_refresh_at = now() - make_interval(hours => $2),
                      last_refreshed_at = now() - make_interval(hours => $2) WHERE id = $1`, [ids[slug], slug === "dl-old" ? 100 : 30]);
    // Stale in-stock listings cloned from a real row so every constraint holds.
    await pool.query(
      `INSERT INTO listings OVERRIDING SYSTEM VALUE
       SELECT (jsonb_populate_record(l, jsonb_build_object(
         'id', (SELECT max(id) FROM listings) + g, 'retailer_id', $1::bigint, 'offer_key', 'seed:' || $2 || ':' || g,
         'is_active', true, 'latest_in_stock', true, 'latest_currency', 'USD',
         'first_seen_at', now() - interval '40 hours', 'last_checked_at', now() - interval '30 hours'))).*
       FROM listings l, generate_series(1, $3::int) g
       WHERE l.id = (SELECT min(id) FROM listings WHERE is_active AND latest_currency = 'USD')`,
      [ids[slug], slug, stale],
    );
  }
  const plan = await runPriceRefreshCycle({
    pool, dryRun: true, retailerSlugs: Object.keys(ids), maxRetailers: 4, schedulingMode: "DEADLINE",
    deadline: { fairnessEvery: 2, rotation: 0, pressureTtlSeconds: 0 },
  });
  const order = plan.results.length > 0 ? plan.results.map(r => r.slug) : plan.plan.filter(p => p.action === "ENQUEUE").map(p => p.slug);
  assert.equal(plan.schedulingMode, "DEADLINE");
  assert.equal(order.length, 4);
  const listingRows = (await pool.query(`SELECT r.slug, count(l.*)::int n FROM retailers r LEFT JOIN listings l ON l.retailer_id = r.id
                                         WHERE r.slug LIKE 'dl-%' GROUP BY 1`)).rows;
  assert.ok(listingRows.length === 4 && listingRows.every(r => r.n > 0), JSON.stringify(listingRows));
  // Every seeded listing is stale, so all four are equally far behind their own size; the fairness
  // slot (every second slot) then goes to the longest wait.
  assert.deepEqual(order, ["dl-big", "dl-old", "dl-mid", "dl-small"]);
  // Rotation shifts the fairness slot: with rotation 1 it is the first slot.
  const rotated = await runPriceRefreshCycle({
    pool, dryRun: true, retailerSlugs: Object.keys(ids), maxRetailers: 4, schedulingMode: "DEADLINE",
    deadline: { fairnessEvery: 2, rotation: 1, pressureTtlSeconds: 0 },
  });
  const rotatedOrder = rotated.results.length > 0 ? rotated.results.map(r => r.slug) : rotated.plan.filter(p => p.action === "ENQUEUE").map(p => p.slug);
  assert.deepEqual(rotatedOrder, ["dl-old", "dl-big", "dl-mid", "dl-small"]);
  // P0 would have put the longest-waiting retailer first regardless of inventory at risk.
  const p0 = await runPriceRefreshCycle({ pool, dryRun: true, retailerSlugs: Object.keys(ids), maxRetailers: 4 });
  assert.equal(p0.schedulingMode, "P0");
  assert.equal(p0.plan.filter(p => p.action === "ENQUEUE")[0]?.slug, "dl-old");
  console.log(`PASS deadline mode orders due retailers by inventory at risk with a fairness slot (${order.join(", ")})`);

  // C. The cached demand summary gives the same candidates, values and order as the inline scans.
  const inline = await loadRetailerRefreshCandidates(pool, { usOnly: true });
  const summary = await loadRetailerDemandSummary(pool, { ttlSeconds: 0 });
  assert.equal(summary.cached, false);
  assert.ok([...summary.byRetailer.values()].some(d => d.stock > 0), "the fixture has stale in-stock demand");
  const viaSummary = await loadRetailerRefreshCandidates(pool, { usOnly: true, demand: summary.byRetailer });
  assert.deepEqual(viaSummary.map(c => c.retailerId), inline.map(c => c.retailerId), "same order");
  assert.deepEqual(
    viaSummary.map(c => [c.staleInStockDemand, c.staleComparableDemand, c.hasDueSubfeeds]),
    inline.map(c => [c.staleInStockDemand, c.staleComparableDemand, c.hasDueSubfeeds]),
    "same demand values and due flags",
  );
  // Within the TTL the summary is reused (no rescan); after it, recomputed.
  const t0 = Date.now() + 86_400_000; // past the previous computation's TTL
  assert.equal((await loadRetailerDemandSummary(pool, { ttlSeconds: 600, nowMs: t0 })).cached, false);
  assert.equal((await loadRetailerDemandSummary(pool, { ttlSeconds: 600, nowMs: t0 + 599_000 })).cached, true);
  assert.equal((await loadRetailerDemandSummary(pool, { ttlSeconds: 600, nowMs: t0 + 601_000 })).cached, false);
  // A whole dry-run cycle plans the same with and without the summary.
  const planOf = (r: Awaited<ReturnType<typeof runPriceRefreshCycle>>) => r.plan.map(p => `${p.slug}:${p.action}`);
  const cycleInline = await runPriceRefreshCycle({ pool, dryRun: true, maxRetailers: 10 });
  const cycleSummary = await runPriceRefreshCycle({ pool, dryRun: true, maxRetailers: 10, demandSummaryTtlSeconds: 1 });
  assert.deepEqual(planOf(cycleSummary), planOf(cycleInline));
  console.log(`PASS cached demand summary: identical candidates, order and plan to the inline scans (${inline.length} candidates)`);
}

try {
  await runTests();
  await runDeadlineTests();
  await runCappedCollectionTests();
  await runRateLimitTests();
  await runP0SchedulingTests();
  await runReleaseReviewTests();
  await runP1CoverageTests();
  await runP1InStockTests();
  await runP1DeadlineTests();
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  const check = await pool.query<{ leftover: string | null }>(
    "SELECT to_regnamespace($1) AS leftover",
    [schema],
  );
  assert.equal(check.rows[0]?.leftover, null);
  assert.equal(pool.waitingCount, 0);
  assert.equal(pool.idleCount, pool.totalCount);
  await shutdownPool();
  assert.equal(pool.totalCount, 0);
  console.log("PASS disposable schema cleanup and pool shutdown");
}
console.log("Price refresh scheduler integration tests passed.");
