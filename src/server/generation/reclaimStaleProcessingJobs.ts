import { logger } from '../../utils/logger.js';
import { laneForSourceType, type ServerGenerationJobKind } from '../jobs/types.js';
import {
  PostgresObservationGenerationJobEventsRepository,
  PostgresObservationGenerationJobRepository,
  type PostgresObservationGenerationJob,
} from '../../storage/postgres/generation-jobs.js';
import type { PostgresQueryable } from '../../storage/postgres/utils.js';

export interface ReclaimQueue {
  add(jobId: string, payload: never): Promise<unknown>;
  remove(jobId: string): Promise<unknown>;
  getJob?(jobId: string): Promise<unknown>;
}

export interface ReclaimStaleProcessingJobsOptions {
  pool: PostgresQueryable;
  staleAfterMs: number;
  resolveQueue: (lane: ServerGenerationJobKind) => ReclaimQueue | null;
  limit?: number;
}

export interface ReclaimResult {
  requeued: number;
  failed: number;
}

export async function reclaimStaleProcessingJobs(
  options: ReclaimStaleProcessingJobsOptions,
): Promise<ReclaimResult> {
  const repo = new PostgresObservationGenerationJobRepository(options.pool);
  const reclaimed = await repo.reclaimStaleProcessing({
    staleAfterMs: options.staleAfterMs,
    limit: options.limit,
  });
  const result: ReclaimResult = { requeued: 0, failed: 0 };
  for (const { job, previousLockedBy, previousLockedAtEpoch } of reclaimed) {
    const lock = { lockedBy: previousLockedBy, lockedAtEpoch: previousLockedAtEpoch };
    let target: 'queued' | 'failed' = job.status === 'failed' ? 'failed' : 'queued';
    if (target === 'queued' && !(await republish(job, repo, options))) {
      target = 'failed';
    }
    await appendReclaimEvent(job, target, lock, options);
    if (target === 'queued') result.requeued += 1;
    else result.failed += 1;
  }
  if (reclaimed.length > 0) {
    logger.warn('SYSTEM', 'reclaimed generation jobs stuck in processing', {
      found: reclaimed.length,
      ...result,
      staleAfterMs: options.staleAfterMs,
    });
  }
  return result;
}

async function appendReclaimEvent(
  job: PostgresObservationGenerationJob,
  target: 'queued' | 'failed',
  lock: { lockedBy: string | null; lockedAtEpoch: number | null },
  options: ReclaimStaleProcessingJobsOptions,
): Promise<void> {
  try {
    await new PostgresObservationGenerationJobEventsRepository(options.pool).append({
      generationJobId: job.id,
      projectId: job.projectId,
      teamId: job.teamId,
      eventType: target,
      statusAfter: target,
      attempt: job.attempts,
      details: { source: 'stale_lock_reclaim', ...lock },
    });
  } catch (error) {
    logger.warn('SYSTEM', 'failed to record reclaimed generation job event', {
      jobId: job.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function republish(
  job: PostgresObservationGenerationJob,
  repo: PostgresObservationGenerationJobRepository,
  options: ReclaimStaleProcessingJobsOptions,
): Promise<boolean> {
  const queue = options.resolveQueue(laneForSourceType(job.sourceType));
  let failure: string | null = null;
  if (!queue || !job.bullmqJobId) {
    failure = !queue ? 'no queue for lane' : 'job has no bullmq_job_id';
  } else {
    try {
      await queue.remove(job.bullmqJobId);
      if (await queue.getJob?.(job.bullmqJobId)) throw new Error('the queue still holds a job under this id');
      await queue.add(job.bullmqJobId, job.payload as never);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
  }
  if (failure === null) return true;

  logger.warn('SYSTEM', 'failed to republish reclaimed generation job; marking it failed', {
    jobId: job.id,
    error: failure,
  });
  try {
    await repo.transitionStatus({
      id: job.id,
      projectId: job.projectId,
      teamId: job.teamId,
      status: 'failed',
      lastError: { reason: 'reclaim_republish_failed', error: failure },
    });
  } catch (error) {
    logger.warn('SYSTEM', 'failed to mark unpublished reclaimed generation job failed', {
      jobId: job.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return false;
}
