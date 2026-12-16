import assert from "node:assert/strict";
import type { ScrapeJob } from "../repositories/scrapeJobRepository.js";
import { inRollbackTransaction, pool, runRepositoryTests, schema, withClients } from "./repositoryTest.js";

const { createRetailer } = await import("../repositories/retailerRepository.js");
const {
  createScrapeJob, findScrapeJobById, findScrapeJobsByRetailerId, claimNextScrapeJob,
  renewScrapeJobLease, completeScrapeJob, failScrapeJob, cancelScrapeJob, recoverExpiredScrapeJobs,
  DuplicateScrapeJobError, ScrapeJobStateError, ScrapeJobValidationError,
} = await import("../repositories/scrapeJobRepository.js");

const past = new Date("2000-01-01T00:00:00Z");
const future = new Date("2999-01-01T00:00:00Z");
const maxId = "9223372036854775807";
const worker = { workerId: "worker-A", leaseSeconds: 3600 };

function schedule(retailerId: string, key: string, maxAttempts = 3) {
  return { retailerId, targetUrl: "https://example.invalid/" + key, scheduledAt: past, maxAttempts };
}

function owner(job: ScrapeJob) {
  assert.ok(job.workerId);
  return { id: job.id, workerId: job.workerId, attemptCount: job.attemptCount };
}

function released(job: ScrapeJob, status: ScrapeJob["status"]) {
  assert.equal(job.status, status);
  assert.equal(job.workerId, null);
  assert.equal(job.leaseExpiresAt, null);
  assert.equal(job.finishedAt !== null, status !== "PENDING");
}

async function rejectWorker(token: ReturnType<typeof owner>) {
  await assert.rejects(renewScrapeJobLease(token), ScrapeJobStateError);
  await assert.rejects(completeScrapeJob(token), ScrapeJobStateError);
  await assert.rejects(failScrapeJob({ ...token, errorMessage: "ignored" }), ScrapeJobStateError);
}

// Move only fixture timestamps. No wait for real leases or retry timers.
async function expire(id: string) {
  await pool.query(`UPDATE ${schema}.scrape_jobs SET started_at = now() - interval '2 hours',
    lease_expires_at = now() - interval '1 hour' WHERE id = $1`, [id]);
}

async function makeDue(id: string) {
  await pool.query(`UPDATE ${schema}.scrape_jobs SET next_attempt_at = scheduled_at WHERE id = $1`, [id]);
}

async function setup() {
  await pool.query(`CREATE TABLE ${schema}.retailers (
    LIKE public.retailers INCLUDING ALL EXCLUDING INDEXES,
    PRIMARY KEY (id), CONSTRAINT uq_retailers_slug UNIQUE (slug)
  );
  CREATE TABLE ${schema}.scrape_jobs (
    LIKE public.scrape_jobs INCLUDING ALL EXCLUDING INDEXES,
    PRIMARY KEY (id),
    FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT,
    CONSTRAINT uq_scrape_jobs_schedule UNIQUE (retailer_id, target_url, scheduled_at),
    CONSTRAINT uq_scrape_jobs_id_retailer UNIQUE (id, retailer_id)
  )`);
  for (const table of ["retailers", "scrape_jobs"]) {
    const result = await pool.query("SELECT to_regclass($1) = to_regclass($2) AS isolated",
      [table, schema + "." + table]);
    assert.equal(result.rows[0]?.isolated, true);
  }
}

async function testCreation(retailerId: string) {
  const input = schedule(retailerId, "first");
  const job = await createScrapeJob(input);
  released(job, "PENDING");
  assert.equal(job.attemptCount, 0);
  assert.deepEqual(job.nextAttemptAt, past);
  assert.deepEqual(await findScrapeJobById(job.id), job);
  assert.deepEqual(await findScrapeJobsByRetailerId(retailerId), [job]);
  await assert.rejects(createScrapeJob(schedule(maxId, "missing")), { code: "23503" });
  for (const targetUrl of ["", "ftp://example.invalid", "https://", "https://bad host"]) {
    await assert.rejects(createScrapeJob({ ...input, targetUrl }), ScrapeJobValidationError);
  }
  for (const workerId of ["", "   ", "bad\nworker"]) {
    await assert.rejects(claimNextScrapeJob({ workerId }), ScrapeJobValidationError);
  }
  await assert.rejects(claimNextScrapeJob({ ...worker, leaseSeconds: 0 }), ScrapeJobValidationError);
  await assert.rejects(createScrapeJob({ ...input, maxAttempts: 0 }), ScrapeJobValidationError);
  console.log("PASS creation, retrieval, retailer FK and input validation");

  await inRollbackTransaction(async client => {
    await assert.rejects(createScrapeJob(input, client), DuplicateScrapeJobError);
    const claimed = await claimNextScrapeJob(worker, client);
    assert.equal(claimed?.id, job.id);
    assert.equal(await claimNextScrapeJob(worker), null);
    released(await completeScrapeJob(owner(claimed), client), "SUCCEEDED");
  });
  assert.deepEqual(await findScrapeJobById(job.id), job);
  await assert.rejects(inRollbackTransaction(async client => {
    await cancelScrapeJob(job.id, client);
    await createScrapeJob(schedule(maxId, "bad"), client);
  }), { code: "23503" });
  assert.deepEqual(await findScrapeJobById(job.id), job);
  released(await cancelScrapeJob(job.id), "CANCELLED");
  await assert.rejects(cancelScrapeJob(job.id), ScrapeJobStateError);
  console.log("PASS duplicate-safe transaction, locked row skipping, rollback and failure recovery");

  await inRollbackTransaction(async client => {
    await client.query(`INSERT INTO scrape_jobs (id, retailer_id, target_url, scheduled_at, next_attempt_at)
      OVERRIDING SYSTEM VALUE VALUES ($1,$2,$3,$4,$4)`, [maxId, retailerId, "http://example.invalid/big", past]);
    assert.equal((await findScrapeJobById(maxId, client))?.id, maxId);
    assert.equal((await cancelScrapeJob(maxId, client)).id, maxId);
  });
  assert.equal(await findScrapeJobById(maxId), null);
  console.log("PASS BIGINT precision");
}

async function testClaims(retailerId: string) {
  const expected = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    createScrapeJob(schedule(retailerId, "claim-" + index))));
  const claims = await withClients(6, async (client, index) => {
    const workerId = "worker-" + index;
    const job = await claimNextScrapeJob({ workerId, leaseSeconds: 3600 }, client);
    assert.ok(job);
    assert.equal(job.workerId, workerId);
    assert.equal(job.status, "RUNNING");
    assert.equal(job.attemptCount, 1);
    assert.equal(job.leaseExpiresAt!.getTime() - job.startedAt!.getTime(), 3600000);
    return job;
  });
  assert.deepEqual(new Set(claims.map(j => j.id)), new Set(expected.map(j => j.id)));
  assert.equal(await claimNextScrapeJob(worker), null);
  assert.deepEqual(await recoverExpiredScrapeJobs(), []);
  console.log("PASS six independent workers, six distinct claims, no double claim");

  const [first, second, ...rest] = claims;
  assert.ok(first && second);
  const token = owner(first);
  await rejectWorker({ ...token, workerId: "unauthorized" });
  await rejectWorker({ ...token, attemptCount: 2 });
  const renewed = await renewScrapeJobLease({ ...token, leaseSeconds: 7200 });
  assert.ok(renewed.leaseExpiresAt! > first.leaseExpiresAt!);
  assert.equal(renewed.attemptCount, 1);
  released(await completeScrapeJob(token), "SUCCEEDED");
  await rejectWorker(token);
  await assert.rejects(cancelScrapeJob(first.id), ScrapeJobStateError);
  released(await cancelScrapeJob(second.id), "CANCELLED");
  await rejectWorker(owner(second));
  for (const job of rest) await completeScrapeJob(owner(job));
  console.log("PASS ownership, attempt fencing, renewal, completion, cancellation and terminal states");
}

async function testRetries(retailerId: string) {
  const job = await createScrapeJob(schedule(retailerId, "retry", 10));
  for (let attempt = 1; attempt <= 10; attempt++) {
    const running = await claimNextScrapeJob(worker);
    assert.equal(running?.id, job.id);
    assert.equal(running.attemptCount, attempt);
    const result = await failScrapeJob({ ...owner(running), errorMessage: "test failure" });
    assert.equal(result.errorMessage, "test failure");
    if (attempt === 10) {
      released(result, "FAILED");
      await rejectWorker(owner(running));
    } else {
      released(result, "PENDING");
      const delay = result.nextAttemptAt.getTime() - result.updatedAt.getTime();
      assert.equal(delay, Math.min(3600, 30 * 2 ** (attempt - 1)) * 1000);
      assert.equal(await claimNextScrapeJob(worker), null);
      await makeDue(job.id);
    }
  }
  assert.equal(await claimNextScrapeJob(worker), null);
  console.log("PASS retry eligibility, exponential backoff, one-hour cap and exhaustion");
}

async function testRecovery(retailerId: string) {
  const job = await createScrapeJob(schedule(retailerId, "expired", 2));
  const original = await claimNextScrapeJob(worker);
  assert.equal(original?.id, job.id);
  await expire(job.id);
  await rejectWorker(owner(original));
  const recovered = (await withClients(2, client => recoverExpiredScrapeJobs(client))).flat();
  assert.equal(recovered.length, 1);
  const [pending] = recovered;
  assert.ok(pending);
  released(pending, "PENDING");
  assert.equal(pending.attemptCount, 1);
  assert.equal(pending.nextAttemptAt.getTime() - pending.updatedAt.getTime(), 30000);
  await makeDue(job.id);
  const reclaimed = await claimNextScrapeJob(worker);
  assert.equal(reclaimed?.id, job.id);
  assert.equal(reclaimed.workerId, original.workerId);
  assert.equal(reclaimed.attemptCount, 2);
  await rejectWorker(owner(original));
  assert.deepEqual(await findScrapeJobById(job.id), reclaimed);
  await expire(job.id);
  const [failed] = await recoverExpiredScrapeJobs();
  assert.equal(failed?.id, job.id);
  released(failed, "FAILED");
  assert.deepEqual(await recoverExpiredScrapeJobs(), []);
  assert.equal(await claimNextScrapeJob(worker), null);
  console.log("PASS expired lease rejection, concurrent recovery, stale same-worker rejection and final expiry");
}

async function runTests() {
  await setup();
  const retailer = await createRetailer({ name: "Aspen", slug: "aspen" });
  const inactive = await createRetailer({ name: "Cedar", slug: "cedar", isActive: false });
  const control = await createScrapeJob(schedule(inactive.id, "control"));
  await testCreation(retailer.id);
  const scheduled = await createScrapeJob({ ...schedule(retailer.id, "future"), scheduledAt: future });
  const delayed = await createScrapeJob({ ...schedule(retailer.id, "delayed"), nextAttemptAt: future });
  const exhausted = await createScrapeJob(schedule(retailer.id, "limit"));
  await pool.query(`UPDATE ${schema}.scrape_jobs SET attempt_count = max_attempts WHERE id = $1`, [exhausted.id]);
  assert.equal(await claimNextScrapeJob(worker), null);
  console.log("PASS future schedule, delayed retry, attempt limit and inactive retailer exclusion");
  await testClaims(retailer.id);
  await testRetries(retailer.id);
  await testRecovery(retailer.id);
  for (const untouched of [control, scheduled, delayed]) {
    assert.deepEqual(await findScrapeJobById(untouched.id), untouched);
  }
  console.log("PASS unrelated jobs preserved");
}

await runRepositoryTests(runTests);
console.log("Scrape job repository integration tests passed.");
