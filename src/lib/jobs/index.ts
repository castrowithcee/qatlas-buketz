import type { PoolClient } from "pg";
import { query } from "@/lib/db";

export type Job = {
  id: number;
  type: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
};

export type EnqueueOptions = {
  runAt?: Date;
  maxAttempts?: number;
  /** Adds the job in the transaction of this client, so that it exists only if that commits. */
  client?: Pick<PoolClient, "query">;
};

/** Which jobs a loop of the worker takes: one type, or all but some. */
export type JobTypes = { only?: string | null; except?: string[] };

/** A running job whose lock is older than this is treated as abandoned (worker crashed). */
export const LOCK_TIMEOUT_SECONDS = 300;

/** Sends what is due for a webhook. Other people's servers take part, so it runs apart from the rest. */
export const DELIVERY_JOB = "webhooks.deliver";

const UNIQUE_VIOLATION = "23505";

export async function enqueue(
  type: string,
  payload: unknown = {},
  options: EnqueueOptions = {},
): Promise<number> {
  const statement = `INSERT INTO job (type, payload, run_at, max_attempts)
     VALUES ($1, $2::jsonb, COALESCE($3, now()), COALESCE($4, 5))
     RETURNING id`;
  const values = [
    type,
    JSON.stringify(payload),
    options.runAt ?? null,
    options.maxAttempts ?? null,
  ];
  const result = await (options.client
    ? options.client.query<{ id: string }>(statement, values)
    : query<{ id: string }>(statement, values));
  return Number(result.rows[0]!.id);
}

/** For recurring jobs: adds the job unless one of its type is already waiting or running. */
export async function enqueueUnlessPending(type: string): Promise<void> {
  await query(
    `INSERT INTO job (type) SELECT $1::text
      WHERE NOT EXISTS (SELECT 1 FROM job WHERE type = $1 AND status IN ('queued', 'running'))`,
    [type],
  );
}

/** Adds the job as soon as possible unless one of its type and key is waiting already. */
export async function enqueueOnce(
  client: Pick<PoolClient, "query">,
  type: string,
  key: string,
  payload: unknown,
  maxAttempts: number,
): Promise<void> {
  await client.query(
    `INSERT INTO job (type, key, payload, max_attempts) VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL DO NOTHING`,
    [type, key, JSON.stringify(payload), maxAttempts],
  );
}

/**
 * For work that follows many changes: the job of a key runs some time after the last call, but not
 * later than latest after the first, with the payload of the last. It is tried until it succeeds.
 * One that runs already may have missed this change, so then another one waits.
 */
export async function enqueueAfterChange(
  client: Pick<PoolClient, "query">,
  type: string,
  key: string,
  payload: unknown,
  { after, latest } = { after: "10 seconds", latest: "1 minute" },
): Promise<void> {
  await client.query(
    `INSERT INTO job (type, key, payload, run_at, max_attempts)
     VALUES ($1, $2, $3::jsonb, now() + $4::interval, 2147483647)
     ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL
     DO UPDATE SET payload = excluded.payload,
                   run_at = LEAST(excluded.run_at, job.created_at + $5::interval)`,
    [type, key, JSON.stringify(payload), after, latest],
  );
}

/**
 * Claims the next due job. SKIP LOCKED lets several workers claim in parallel without
 * waiting for or double-taking each other's rows. Abandoned running jobs are re-claimed
 * while attempts remain. Kinds of jobs that take long are claimed apart from the rest.
 */
export async function claimNext(
  workerId: string,
  { only = null, except = [] }: JobTypes = {},
): Promise<Job | null> {
  // An abandoned job without attempts left would otherwise stay "running" forever.
  await query(
    `UPDATE job SET status = 'failed', finished_at = now(), locked_at = NULL, locked_by = NULL
      WHERE status = 'running' AND attempts >= max_attempts
        AND locked_at < now() - make_interval(secs => $1)`,
    [LOCK_TIMEOUT_SECONDS],
  );
  const result = await query<{
    id: string;
    type: string;
    payload: unknown;
    attempts: number;
    max_attempts: number;
  }>(
    `UPDATE job SET status = 'running', attempts = attempts + 1,
                    locked_at = now(), locked_by = $1
      WHERE id = (
        SELECT id FROM job
         WHERE attempts < max_attempts AND ($3::text IS NULL OR type = $3) AND type <> ALL ($4::text[])
           AND ((status = 'queued' AND run_at <= now())
             OR (status = 'running' AND locked_at < now() - make_interval(secs => $2)))
         ORDER BY run_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
      RETURNING id, type, payload, attempts, max_attempts`,
    [workerId, LOCK_TIMEOUT_SECONDS, only, except],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    type: row.type,
    payload: row.payload,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
  };
}

export async function complete(id: number): Promise<void> {
  await query(
    `UPDATE job SET status = 'done', finished_at = now(), locked_at = NULL, locked_by = NULL
      WHERE id = $1`,
    [id],
  );
}

const CLEANUP_BLOCK = 5000;

/**
 * Deletes jobs of any type that were done more than a day ago, one block after the other. Failed ones
 * stay: the administration shows them and starts them again. Rows that another worker deletes at the
 * same time are left to it.
 */
export async function deleteDoneJobs(stopping: () => boolean): Promise<void> {
  while (!stopping()) {
    const deleted = await query(
      // Materialized: a join may read a subquery again for every row, and each time lock other ones.
      `WITH old AS MATERIALIZED (
         SELECT id FROM job
          WHERE status = 'done' AND finished_at < now() - interval '1 day'
          ORDER BY finished_at
          LIMIT $1
          FOR UPDATE SKIP LOCKED)
       DELETE FROM job j USING old WHERE j.id = old.id`,
      [CLEANUP_BLOCK],
    );
    if ((deleted.rowCount ?? 0) < CLEANUP_BLOCK) return;
  }
}

/** Retries with exponential backoff until max_attempts is used up, then marks the job failed. */
export async function fail(job: Job): Promise<"retry" | "failed"> {
  if (job.attempts >= job.maxAttempts) {
    await query(
      `UPDATE job SET status = 'failed', finished_at = now(), locked_at = NULL, locked_by = NULL
        WHERE id = $1`,
      [job.id],
    );
    return "failed";
  }
  const delaySeconds = Math.min(2 ** job.attempts * 5, 3600);
  try {
    await query(
      `UPDATE job SET status = 'queued', locked_at = NULL, locked_by = NULL,
                      run_at = now() + make_interval(secs => $2)
        WHERE id = $1`,
      [job.id, delaySeconds],
    );
  } catch (error) {
    if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
    // Another job with its key waits already and does the same work.
    await complete(job.id);
  }
  return "retry";
}

export async function recordHeartbeat(workerId: string): Promise<void> {
  await query(
    `INSERT INTO worker_heartbeat (worker_id, beat_at) VALUES ($1, now())
     ON CONFLICT (worker_id) DO UPDATE SET beat_at = now()`,
    [workerId],
  );
}

export async function removeHeartbeat(workerId: string): Promise<void> {
  await query("DELETE FROM worker_heartbeat WHERE worker_id = $1", [workerId]);
}

/** True if any worker beat within maxAgeSeconds, judged by the database clock. */
export async function hasRecentHeartbeat(
  maxAgeSeconds: number,
): Promise<boolean> {
  const result = await query<{ alive: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM worker_heartbeat
                     WHERE beat_at > now() - make_interval(secs => $1)) AS alive`,
    [maxAgeSeconds],
  );
  return result.rows[0]!.alive;
}

/**
 * Age in whole seconds of the oldest job that is due and waiting, 0 if none is, and the number
 * of jobs that failed for good. Both are served by partial indexes.
 */
export async function jobBacklog(): Promise<{
  oldestDueJobSeconds: number;
  failedJobs: number;
}> {
  const result = await query<{ age: number; failed: number }>(
    `SELECT COALESCE((SELECT floor(extract(epoch FROM now() - min(run_at))) FROM job
                       WHERE status = 'queued' AND run_at <= now()), 0)::float8 AS age,
            (SELECT count(*) FROM job WHERE status = 'failed')::float8 AS failed`,
  );
  const row = result.rows[0]!;
  return { oldestDueJobSeconds: row.age, failedJobs: row.failed };
}
