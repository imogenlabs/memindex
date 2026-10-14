// SPDX-License-Identifier: Apache-2.0

import type { Job } from 'bullmq';
import {
  PostgresObservationGenerationJobEventsRepository,
  PostgresObservationGenerationJobRepository,
} from '../../storage/postgres/generation-jobs.js';
import { PostgresObservationRepository } from '../../storage/postgres/observations.js';
import { withPostgresTransaction, type PostgresPool } from '../../storage/postgres/pool.js';
import { logger } from '../../utils/logger.js';
import {
  ReindexObservationJobSchema,
  type ServerGenerationJobPayload,
} from '../jobs/types.js';
import { markGenerationFailed } from './processGeneratedResponse.js';

export interface ReindexObservationProcessorOptions {
  pool: PostgresPool;
  workerId?: string;
}

export interface ReindexOutcome {
  jobId: string;
  status: 'completed' | 'skipped' | 'failed';
  reindexed: number;
}

/**
 * Worker for the `reindex` lane. The BullMQ payload only says which outbox row
 * to run; team, project and observation come from that Postgres row, never from
 * the payload, so a tampered payload cannot reach another tenant's data.
 */
export class ReindexObservationProcessor {
  constructor(private readonly options: ReindexObservationProcessorOptions) {}

  async process(job: Job<ServerGenerationJobPayload>): Promise<ReindexOutcome> {
    const payload = ReindexObservationJobSchema.parse(job.data);
    const pool = this.options.pool;
    const workerId = this.options.workerId ?? 'server-reindex-worker';

    const row = await new PostgresObservationGenerationJobRepository(pool).getByIdForScope({
      id: payload.generation_job_id,
      projectId: payload.project_id,
      teamId: payload.team_id,
    });
    // No row under the payload's own scope: stale, deleted, or aimed at someone
    // else's job. Nothing to do and nothing to leak.
    if (!row || row.sourceType !== 'observation_reindex') {
      logger.info('SYSTEM', 'reindex job row not found in payload scope; nothing to do', {
        generationJobId: payload.generation_job_id,
      });
      return { jobId: payload.generation_job_id, status: 'skipped', reindexed: 0 };
    }
    if (row.sourceId !== payload.observation_id) {
      await markGenerationFailed({
        pool, job: row, workerId,
        reason: 'reindex payload observation_id does not match the outbox row',
        classification: 'scope_mismatch',
        retryable: false,
      });
      throw new Error('reindex payload observation_id does not match the outbox row');
    }
    if (row.status !== 'queued') {
      return { jobId: row.id, status: 'skipped', reindexed: 0 };
    }

    // Same rule as the generation lanes: a key revoked, deleted or expired
    // while the job waited no longer authorises the work.
    if (payload.api_key_id && await this.isApiKeyRevoked(payload.api_key_id)) {
      await markGenerationFailed({
        pool, job: row, workerId,
        reason: `api key ${payload.api_key_id} is revoked; refusing to reindex`,
        classification: 'revoked_key',
        retryable: false,
      });
      return { jobId: row.id, status: 'failed', reindexed: 0 };
    }

    const processing = await new PostgresObservationGenerationJobRepository(pool).transitionStatus({
      id: row.id, projectId: row.projectId, teamId: row.teamId,
      status: 'processing', lockedBy: workerId,
    });
    if (!processing) return { jobId: row.id, status: 'skipped', reindexed: 0 };

    try {
      const found = await new PostgresObservationRepository(pool).reindexForScope({
        id: row.sourceId, projectId: row.projectId, teamId: row.teamId,
      });
      if (!found) {
        await markGenerationFailed({
          pool, job: processing, workerId,
          reason: 'observation no longer exists',
          classification: 'source_missing',
          retryable: false,
        });
        return { jobId: row.id, status: 'failed', reindexed: 0 };
      }

      await withPostgresTransaction(pool, async (client) => {
        const done = await new PostgresObservationGenerationJobRepository(client).transitionStatus({
          id: row.id, projectId: row.projectId, teamId: row.teamId, status: 'completed',
        });
        await new PostgresObservationGenerationJobEventsRepository(client).append({
          generationJobId: row.id, projectId: row.projectId, teamId: row.teamId,
          eventType: 'completed', statusAfter: 'completed',
          attempt: done?.attempts ?? processing.attempts,
          details: { workerId, observationId: row.sourceId },
        });
      });
    } catch (error) {
      // Put the row back so BullMQ's next attempt runs it instead of seeing
      // "processing" and calling it done.
      await markGenerationFailed({
        pool, job: processing, workerId,
        reason: error instanceof Error ? error.message : String(error),
        classification: 'reindex_error',
        retryable: true,
      });
      throw error;
    }
    return { jobId: row.id, status: 'completed', reindexed: 1 };
  }

  private async isApiKeyRevoked(apiKeyId: string): Promise<boolean> {
    const result = await this.options.pool.query<{ revoked_at: Date | null; expires_at: Date | null }>(
      'SELECT revoked_at, expires_at FROM api_keys WHERE id = $1',
      [apiKeyId],
    );
    const row = result.rows[0];
    if (!row || row.revoked_at) return true;
    return row.expires_at !== null && row.expires_at.getTime() <= Date.now();
  }
}
