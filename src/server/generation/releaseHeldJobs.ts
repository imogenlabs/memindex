import { logger } from '../../utils/logger.js';
import { laneForSourceType, type ServerGenerationJobKind } from '../jobs/types.js';
import { PostgresObservationGenerationJobRepository } from '../../storage/postgres/generation-jobs.js';
import { withPostgresTransaction, type PostgresPool } from '../../storage/postgres/pool.js';
import type { GenerationLedger } from './ledger.js';
import type { ReclaimQueue } from './reclaimStaleProcessingJobs.js';

export const RELEASE_BATCH_SIZE = 50;
const RELEASE_LOCK_KEY = 8_204_311;

export interface ReleaseHeldJobsOptions {
  pool: PostgresPool;
  ledger: GenerationLedger | undefined;
  resolveQueue: (lane: ServerGenerationJobKind) => ReclaimQueue | null;
  limit?: number;
}

/**
 * Puts held jobs back in the queue for the teams that may generate again (a new
 * period, an upgrade, a raised cap), oldest first, a few at a time. A job that
 * cannot be put back stays held and is tried again on the next sweep; it is never
 * marked failed, because nothing about it went wrong. The hold is cleared only
 * after the queue has taken the job, so a worker that stops half way strands nothing.
 */
export async function releaseHeldJobs(options: ReleaseHeldJobsOptions): Promise<number> {
  if (!options.ledger?.releasable) return 0;
  // One release at a time across every worker process: two of them removing and adding the same queue id
  // could each undo the other's put-back. A worker that does not get the lock simply skips this tick.
  return withPostgresTransaction(options.pool, async (client) => {
    const lock = await client.query<{ got: boolean }>('SELECT pg_try_advisory_xact_lock($1) AS got', [RELEASE_LOCK_KEY]);
    // Everything below uses this one connection, so a pool of a single connection cannot wait on itself.
    return lock.rows[0]?.got ? releaseUnderLock({ ...options, pool: client as never }) : 0;
  });
}

async function releaseUnderLock(options: ReleaseHeldJobsOptions): Promise<number> {
  const ledger = options.ledger!;
  if (!ledger.releasable) return 0;
  const ids = await ledger.releasable(options.pool, options.limit ?? RELEASE_BATCH_SIZE);
  if (ids.length === 0) return 0;
  const before = (await options.pool.query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
  const released: string[] = [];
  for (const id of ids) {
    if (await republishHeld(id, options)) released.push(id);
  }
  if (released.length > 0) await ledger.markReleased?.(options.pool, released, before);
  logger.info('SYSTEM', 'released held generation jobs', { found: ids.length, released: released.length });
  return released.length;
}

async function republishHeld(id: string, options: ReleaseHeldJobsOptions): Promise<boolean> {
  try {
    const scope = await options.pool.query<{ team_id: string; project_id: string }>(
      'SELECT team_id, project_id FROM observation_generation_jobs WHERE id = $1',
      [id],
    );
    const row = scope.rows[0];
    if (!row) return false;
    const repo = new PostgresObservationGenerationJobRepository(options.pool);
    const job = await repo.getByIdForScope({ id, teamId: row.team_id, projectId: row.project_id });
    if (!job || job.status !== 'queued') return false;
    const queue = options.resolveQueue(laneForSourceType(job.sourceType));
    if (!queue || !job.bullmqJobId) throw new Error(!queue ? 'no queue for lane' : 'job has no bullmq_job_id');
    // The queue ignores an add under an id it still holds, and says nothing. A job it still has (one that
    // is running, or whose removal failed) leaves this one held for the next sweep.
    await queue.remove(job.bullmqJobId);
    if (await queue.getJob?.(job.bullmqJobId)) throw new Error('the queue still holds a job under this id');
    await queue.add(job.bullmqJobId, job.payload as never);
    return true;
  } catch (error) {
    logger.warn('SYSTEM', 'failed to put a held generation job back in the queue; it stays held', {
      jobId: id,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
