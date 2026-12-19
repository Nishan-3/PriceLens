import { z } from "zod";
import { pool } from "../config/database.js";
import type { DatabaseExecutor, QueryExecutor } from "./productRepository.js";

const id = z.string().regex(/^[1-9]\d{0,18}$/).refine(
  value => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n,
);
const positiveInt = z.int().positive().max(2147483647);
const worker = z.string().trim().min(1).regex(/^[^\s\p{Cc}]+$/u);
const leaseSeconds = positiveInt.default(60);
const timestamp = z.union([z.date(), z.iso.datetime({ offset: true })]);
const schedule = z.object({
  retailerId: id,
  targetUrl: z.string().regex(/^https?:\/\/[^/\s]/i).refine(
    value => !/[\s\\]/.test(value) && URL.canParse(value),
  ),
  scheduledAt: timestamp,
  nextAttemptAt: timestamp.optional(),
  maxAttempts: positiveInt.default(3),
});
const claim = z.object({ workerId: worker, leaseSeconds, retailerId: id.optional(), jobId: id.optional() });
const ownership = z.object({ id, workerId: worker, attemptCount: positiveInt });

export type CreateScrapeJobInput = z.input<typeof schedule>;
export type ClaimScrapeJobInput = z.input<typeof claim>;
export type ScrapeJobOwnership = z.input<typeof ownership>;
export type ScrapeJobId = string;

export interface ScrapeJob {
  id: ScrapeJobId;
  retailerId: string;
  targetUrl: string;
  status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  scheduledAt: Date;
  nextAttemptAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  leaseExpiresAt: Date | null;
  workerId: string | null;
  attemptCount: number;
  maxAttempts: number;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class ScrapeJobValidationError extends Error {
  override name = "ScrapeJobValidationError";
}

export class DuplicateScrapeJobError extends Error {
  override name = "DuplicateScrapeJobError";
}

export class ScrapeJobStateError extends Error {
  override name = "ScrapeJobStateError";
}

function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ScrapeJobValidationError("Invalid scrape job input");
  return result.data;
}

const columns = `j.id::text AS id, j.retailer_id::text AS "retailerId", j.target_url AS "targetUrl",
  j.status, j.scheduled_at AS "scheduledAt", j.next_attempt_at AS "nextAttemptAt",
  j.started_at AS "startedAt", j.finished_at AS "finishedAt", j.lease_expires_at AS "leaseExpiresAt",
  j.worker_id AS "workerId", j.attempt_count AS "attemptCount", j.max_attempts AS "maxAttempts",
  j.error_message AS "errorMessage", j.created_at AS "createdAt", j.updated_at AS "updatedAt"`;

async function jobs(db: QueryExecutor, sql: string, params: unknown[] = []): Promise<ScrapeJob[]> {
  return (await db.query<ScrapeJob>(sql, params)).rows;
}

export async function createScrapeJob(
  input: CreateScrapeJobInput, client: DatabaseExecutor = pool,
): Promise<ScrapeJob> {
  const data = validate(schedule, input);
  try {
    const [job] = await jobs(client, `
      INSERT INTO scrape_jobs AS j (retailer_id, target_url, scheduled_at, next_attempt_at, max_attempts)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT ON CONSTRAINT uq_scrape_jobs_schedule DO NOTHING
      RETURNING ${columns}`,
      [data.retailerId, data.targetUrl, data.scheduledAt, data.nextAttemptAt ?? data.scheduledAt, data.maxAttempts]);
    if (!job) throw new DuplicateScrapeJobError("Job already scheduled");
    return job;
  } catch (error) {
    const pgCode =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : "";
    if (pgCode === "23505") {
      throw new DuplicateScrapeJobError("Active job already scheduled for retailer target");
    }
    throw error;
  }
}

export async function findScrapeJobById(jobId: ScrapeJobId, client: DatabaseExecutor = pool) {
  const [job] = await jobs(client, `SELECT ${columns} FROM scrape_jobs j WHERE j.id = $1`,
    [validate(id, jobId)]);
  return job ?? null;
}

export async function findScrapeJobsByRetailerId(retailerId: string, client: DatabaseExecutor = pool) {
  return jobs(client, `SELECT ${columns} FROM scrape_jobs j
    WHERE j.retailer_id = $1 ORDER BY j.scheduled_at DESC, j.id DESC`, [validate(id, retailerId)]);
}

// Sample the wall clock after obtaining the row lock, even inside a long transaction.
const lockedTime = `stamp AS MATERIALIZED (
  SELECT id, clock_timestamp() AS ts FROM locked
)`;

export async function claimNextScrapeJob(
  input: ClaimScrapeJobInput, client: DatabaseExecutor = pool,
): Promise<ScrapeJob | null> {
  const data = validate(claim, input);
  const [job] = await jobs(client, `
    WITH locked AS (
      SELECT q.id FROM scrape_jobs q JOIN retailers r ON r.id = q.retailer_id
      WHERE q.status = 'PENDING' AND r.is_active AND q.attempt_count < q.max_attempts
        AND q.scheduled_at <= statement_timestamp() AND q.next_attempt_at <= statement_timestamp()
        AND ($3::bigint IS NULL OR q.retailer_id = $3::bigint)
        AND ($4::bigint IS NULL OR q.id = $4::bigint)
      ORDER BY q.next_attempt_at, q.id
      LIMIT 1 FOR UPDATE OF q SKIP LOCKED
    ), ${lockedTime}
    UPDATE scrape_jobs j SET status = 'RUNNING', worker_id = $1,
      attempt_count = j.attempt_count + 1, started_at = stamp.ts, finished_at = NULL,
      lease_expires_at = stamp.ts + $2::int * interval '1 second',
      error_message = NULL, updated_at = stamp.ts
    FROM stamp WHERE j.id = stamp.id RETURNING ${columns}`, [data.workerId, data.leaseSeconds, data.retailerId ?? null, data.jobId ?? null]);
  return job ?? null;
}

function ownerParams(input: ScrapeJobOwnership) {
  const data = validate(ownership, input);
  return [data.id, data.workerId, data.attemptCount];
}

// The attempt number fences out stale requests even when the same worker reclaims a job.
const owned = `SELECT id FROM scrape_jobs WHERE id = $1 AND status = 'RUNNING'
  AND worker_id = $2 AND attempt_count = $3 FOR UPDATE`;

async function transition(db: QueryExecutor, assignments: string, params: unknown[]): Promise<ScrapeJob> {
  const [job] = await jobs(db, `
    WITH locked AS (${owned}), ${lockedTime}
    UPDATE scrape_jobs j SET ${assignments}, updated_at = stamp.ts
    FROM stamp WHERE j.id = stamp.id AND j.lease_expires_at > stamp.ts RETURNING ${columns}`, params);
  if (!job) throw new ScrapeJobStateError("Job has no matching live lease");
  return job;
}

export async function renewScrapeJobLease(
  input: ScrapeJobOwnership & { leaseSeconds?: number }, client: DatabaseExecutor = pool,
) {
  return transition(client,
    `lease_expires_at = GREATEST(j.lease_expires_at, stamp.ts + $4::int * interval '1 second')`,
    [...ownerParams(input), validate(leaseSeconds, input.leaseSeconds)]);
}

const release = "worker_id = NULL, lease_expires_at = NULL";

export async function completeScrapeJob(input: ScrapeJobOwnership, client: DatabaseExecutor = pool) {
  return transition(client, `status = 'SUCCEEDED', finished_at = stamp.ts, error_message = NULL, ${release}`,
    ownerParams(input));
}

// Both explicit failures and expired leases retry after 30, 60, 120, ... seconds, capped at one hour.
const failure = `${release},
  status = CASE WHEN j.attempt_count >= j.max_attempts THEN 'FAILED' ELSE 'PENDING' END,
  finished_at = CASE WHEN j.attempt_count >= j.max_attempts THEN stamp.ts END,
  next_attempt_at = CASE WHEN j.attempt_count >= j.max_attempts THEN j.next_attempt_at
    ELSE stamp.ts + LEAST(3600, 30 * (1 << LEAST(7, GREATEST(0, j.attempt_count - 1)))) * interval '1 second'
  END`;

export async function failScrapeJob(
  input: ScrapeJobOwnership & { errorMessage: string }, client: DatabaseExecutor = pool,
) {
  return transition(client, `${failure}, error_message = $4`,
    [...ownerParams(input), validate(z.string().trim().min(1), input.errorMessage)]);
}

const delaySchema = z.int().nonnegative().max(86400 * 7);

export async function failScrapeJobWithDelay(
  input: ScrapeJobOwnership & { errorMessage: string; retryDelaySeconds: number },
  client: DatabaseExecutor = pool,
) {
  const delaySeconds = validate(delaySchema, input.retryDelaySeconds);
  const errorMsg = validate(z.string().trim().min(1), input.errorMessage);
  return transition(
    client,
    `${release},
      status = CASE WHEN j.attempt_count >= j.max_attempts THEN 'FAILED' ELSE 'PENDING' END,
      finished_at = CASE WHEN j.attempt_count >= j.max_attempts THEN stamp.ts END,
      next_attempt_at = CASE WHEN j.attempt_count >= j.max_attempts THEN j.next_attempt_at
        ELSE stamp.ts + $5::int * interval '1 second'
      END,
      error_message = $4`,
    [...ownerParams(input), errorMsg, delaySeconds],
  );
}

export async function failScrapeJobTerminal(
  input: ScrapeJobOwnership & { errorMessage: string },
  client: DatabaseExecutor = pool,
) {
  const errorMsg = validate(z.string().trim().min(1), input.errorMessage);
  return transition(
    client,
    `${release},
      status = 'FAILED',
      finished_at = stamp.ts,
      error_message = $4`,
    [...ownerParams(input), errorMsg],
  );
}

export async function cancelScrapeJob(jobId: ScrapeJobId, client: DatabaseExecutor = pool): Promise<ScrapeJob> {
  const [job] = await jobs(client, `
    WITH locked AS (
      SELECT id FROM scrape_jobs WHERE id = $1 AND status IN ('PENDING', 'RUNNING') FOR UPDATE
    ), ${lockedTime}
    UPDATE scrape_jobs j SET status = 'CANCELLED', ${release}, finished_at = stamp.ts, updated_at = stamp.ts
    FROM stamp WHERE j.id = stamp.id RETURNING ${columns}`, [validate(id, jobId)]);
  if (!job) throw new ScrapeJobStateError("Only pending or running jobs can be cancelled");
  return job;
}

export async function recoverExpiredScrapeJobs(client: DatabaseExecutor = pool, scope: {
  retailerId?: string | undefined;
  retailerSlug?: string | undefined;
  retailerSlugs?: readonly string[] | undefined;
} = {}): Promise<ScrapeJob[]> {
  return jobs(client, `
    WITH locked AS (
      SELECT id FROM scrape_jobs WHERE status = 'RUNNING' AND lease_expires_at <= statement_timestamp()
        AND ($1::bigint IS NULL OR retailer_id=$1)
        AND retailer_id IN (SELECT r.id FROM retailers r WHERE ($2::text IS NULL OR r.slug=$2)
          AND ($3::text[] IS NULL OR r.slug=ANY($3)))
      ORDER BY lease_expires_at, id FOR UPDATE SKIP LOCKED
    ), ${lockedTime}
    UPDATE scrape_jobs j SET ${failure}, error_message = 'Worker lease expired', updated_at = stamp.ts
    FROM stamp WHERE j.id = stamp.id RETURNING ${columns}`,
    [scope.retailerId ?? null, scope.retailerSlug?.trim().toLowerCase() ?? null,
      scope.retailerSlugs?.map(slug => slug.trim().toLowerCase()) ?? null]);
}
