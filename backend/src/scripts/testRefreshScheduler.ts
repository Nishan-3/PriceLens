import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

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
  responseTooLargePauseHours,
  runAutomatedRefreshScheduler,
  runPriceRefreshCycle,
} = await import("../services/priceRefreshScheduler.js");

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

try {
  await runTests();
  await runDeadlineTests();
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
