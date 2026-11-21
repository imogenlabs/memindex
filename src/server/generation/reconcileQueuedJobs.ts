import { logger } from '../../utils/logger.js';
import {
  PostgresObservationGenerationJobRepository,
  type PostgresObservationGenerationJob,
} from '../../storage/postgres/generation-jobs.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { laneForSourceType, type ServerGenerationJobKind } from '../jobs/types.js';

export interface QueuedJobQueue {
  getJob(jobId: string): Promise<unknown>;
  add(jobId: string, payload: never): Promise<unknown>;
}

class QueueOperationTimeoutError extends Error {}

async function queueOperation<T>(operation: () => Promise<T>, deadlineMs?: number): Promise<T> {
  const remainingMs = deadlineMs === undefined ? 1000 : Math.min(1000, deadlineMs - Date.now());
  if (remainingMs <= 0) throw new QueueOperationTimeoutError('queued job sweep timed out');
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new QueueOperationTimeoutError('queue operation timed out')), remainingMs);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}

/** Returns true only when a missing message was published. Existing messages are never removed. */
export async function ensureQueuedJobPublished(
  job: PostgresObservationGenerationJob,
  queue: QueuedJobQueue | null,
  deadlineMs?: number,
): Promise<boolean> {
  if (!queue || !job.bullmqJobId) throw new Error(!queue ? 'no queue for lane' : 'job has no queue id');
  if (await queueOperation(() => queue.getJob(job.bullmqJobId!), deadlineMs)) return false;
  // BullMQ atomically deduplicates this stored id, including races with ingestion or operator retry.
  // A timed-out add can still finish after Redis returns; the same id makes that safe to retry.
  await queueOperation(() => queue.add(job.bullmqJobId!, job.payload as never), deadlineMs);
  return true;
}

export async function reconcileQueuedJobs(options: {
  pool: PostgresPool;
  resolveQueue: (lane: ServerGenerationJobKind) => QueuedJobQueue | null;
  batchSize?: number;
  maxJobs?: number;
  maxDurationMs?: number;
}): Promise<number> {
  const maxJobs = options.maxJobs ?? 100;
  const maxDurationMs = options.maxDurationMs ?? 5000;
  const deadlineMs = Date.now() + maxDurationMs;
  const owner = crypto.randomUUID();
  // A durable lease excludes other processes without occupying a connection during Redis calls.
  // Expiry recovers a crashed owner; the token fences its eventual cursor update if it resumes.
  const claim = await options.pool.query<{ after_id: string; scan_started_at: string }>(
    `INSERT INTO queued_job_reconciliation (singleton, owner, lease_until, scan_started_at)
     VALUES (true, $1, clock_timestamp() + ($2::double precision * interval '1 millisecond'), clock_timestamp())
     ON CONFLICT (singleton) DO UPDATE SET
       owner = excluded.owner, lease_until = excluded.lease_until,
       scan_started_at = COALESCE(queued_job_reconciliation.scan_started_at, excluded.scan_started_at)
     WHERE queued_job_reconciliation.owner IS NULL OR queued_job_reconciliation.lease_until <= clock_timestamp()
     RETURNING after_id, scan_started_at::text`,
    [owner, maxDurationMs + 1000],
  );
  const state = claim.rows[0];
  if (!state) return 0;
  const repo = new PostgresObservationGenerationJobRepository(options.pool);
  let afterId = state.after_id;
  let published = 0;
  let checked = 0;
  let complete = false;
  try {
    while (checked < maxJobs && Date.now() < deadlineMs) {
      const page = await options.pool.query<{ id: string; project_id: string; team_id: string }>(
        `SELECT id, project_id, team_id FROM observation_generation_jobs
         WHERE status = 'queued' AND attempts < max_attempts
           AND (next_attempt_at IS NULL OR next_attempt_at <= now())
           AND created_at <= $3::timestamptz AND id > $1
         ORDER BY id LIMIT $2`,
        [afterId, Math.min(options.batchSize ?? 50, maxJobs - checked), state.scan_started_at],
      );
      if (page.rows.length === 0) { complete = true; break; }
      for (const row of page.rows) {
        if (Date.now() >= deadlineMs) break;
        afterId = row.id;
        checked++;
        try {
          const job = await repo.getByIdForScope({ id: row.id, projectId: row.project_id, teamId: row.team_id });
          if (!job || job.status !== 'queued') continue;
          if (await ensureQueuedJobPublished(job, options.resolveQueue(laneForSourceType(job.sourceType)), deadlineMs)) published++;
        } catch (error) {
          // Keep the committed row queued so a later sweep can recover from another queue outage.
          logger.warn('SYSTEM', 'failed to reconcile queued generation job; it stays queued', {
            jobId: row.id,
            error: error instanceof Error ? error.message : String(error),
          });
          if (error instanceof QueueOperationTimeoutError) return published;
        }
      }
    }
    return published;
  } finally {
    await options.pool.query(
      `UPDATE queued_job_reconciliation
       SET owner = NULL, lease_until = NULL, after_id = $2,
         scan_started_at = CASE WHEN $3 THEN NULL ELSE scan_started_at END
       WHERE singleton AND owner = $1`,
      [owner, complete ? '' : afterId, complete],
    );
    if (published > 0) logger.info('SYSTEM', 'republished missing queued generation jobs', { published, checked });
  }
}
