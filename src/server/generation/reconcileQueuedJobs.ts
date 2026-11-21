import { logger } from '../../utils/logger.js';
import {
  PostgresObservationGenerationJobRepository,
  type PostgresObservationGenerationJob,
} from '../../storage/postgres/generation-jobs.js';
import { withPostgresTransaction, type PostgresPool } from '../../storage/postgres/pool.js';
import { laneForSourceType, type ServerGenerationJobKind } from '../jobs/types.js';

export interface QueuedJobQueue {
  getJob(jobId: string): Promise<unknown>;
  add(jobId: string, payload: never): Promise<unknown>;
}

class QueueOperationTimeoutError extends Error {}

async function queueOperation<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new QueueOperationTimeoutError('queue operation timed out')), 1000);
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
): Promise<boolean> {
  if (!queue || !job.bullmqJobId) throw new Error(!queue ? 'no queue for lane' : 'job has no queue id');
  if (await queueOperation(queue.getJob(job.bullmqJobId))) return false;
  // BullMQ atomically deduplicates this stored id, including races with ingestion or operator retry.
  // A timed-out add can still finish after Redis returns; the same id makes that safe to retry.
  await queueOperation(queue.add(job.bullmqJobId, job.payload as never));
  return true;
}

export async function reconcileQueuedJobs(options: {
  pool: PostgresPool;
  resolveQueue: (lane: ServerGenerationJobKind) => QueuedJobQueue | null;
  batchSize?: number;
}): Promise<number> {
  return withPostgresTransaction(options.pool, async (client) => {
    const lock = await client.query<{ got: boolean }>(
      'SELECT pg_try_advisory_xact_lock($1) AS got', [8_204_312],
    );
    if (!lock.rows[0]?.got) return 0;
    const repo = new PostgresObservationGenerationJobRepository(client);
    let afterId = '';
    let published = 0;
    // Walk every page so a backlog of already-published or held jobs cannot hide later missing ones.
    // The cutoff bounds the scan while new events arrive. All queries use this transaction's connection.
    while (true) {
      const page = await client.query<{ id: string; project_id: string; team_id: string }>(
        `SELECT id, project_id, team_id FROM observation_generation_jobs
         WHERE status = 'queued' AND attempts < max_attempts
           AND (next_attempt_at IS NULL OR next_attempt_at <= now())
           AND created_at <= now() AND id > $1
         ORDER BY id LIMIT $2`,
        [afterId, options.batchSize ?? 50],
      );
      if (page.rows.length === 0) break;
      for (const row of page.rows) {
        afterId = row.id;
        try {
          const job = await repo.getByIdForScope({ id: row.id, projectId: row.project_id, teamId: row.team_id });
          if (!job || job.status !== 'queued') continue;
          if (await ensureQueuedJobPublished(job, options.resolveQueue(laneForSourceType(job.sourceType)))) published++;
        } catch (error) {
          // Keep the committed row queued so a later sweep can recover from another queue outage.
          logger.warn('SYSTEM', 'failed to reconcile queued generation job; it stays queued', {
            jobId: row.id,
            error: error instanceof Error ? error.message : String(error),
          });
          // Do not keep the database connection while Redis waits indefinitely to reconnect.
          if (error instanceof QueueOperationTimeoutError) return published;
        }
      }
    }
    if (published > 0) logger.info('SYSTEM', 'republished missing queued generation jobs', { published });
    return published;
  });
}
