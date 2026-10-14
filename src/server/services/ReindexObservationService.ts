// SPDX-License-Identifier: Apache-2.0

import {
  PostgresObservationGenerationJobEventsRepository,
  PostgresObservationGenerationJobRepository,
  type PostgresObservationGenerationJob,
} from '../../storage/postgres/generation-jobs.js';
import { PostgresObservationRepository } from '../../storage/postgres/observations.js';
import { withPostgresTransaction, type PostgresPool } from '../../storage/postgres/pool.js';
import { newId } from '../../storage/postgres/utils.js';
import { logger } from '../../utils/logger.js';
import { buildServerJobId } from '../jobs/job-id.js';
import type { ReindexObservationJob } from '../jobs/types.js';
import type { EnqueueOutcome, EventQueueLike } from './IngestEventsService.js';

const REINDEX_JOB_TYPE = 'observation_reindex';

export interface ReindexObservationServiceOptions {
  pool: PostgresPool;
  resolveReindexQueue: () => EventQueueLike | null;
}

export interface ReindexObservationInput {
  observationId: string;
  teamId: string;
  apiKeyId?: string | null;
  actorId?: string | null;
  requestId?: string | null;
  // Set when the caller's key is limited to one project; the observation must
  // belong to it.
  allowedProjectId?: string | null;
}

export type ReindexObservationResult =
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  | { kind: 'queued'; outbox: PostgresObservationGenerationJob; enqueueState: EnqueueOutcome };

/**
 * Records an `observation_reindex` outbox row and publishes it on the reindex
 * lane. The observation is looked up by id AND team, so another team's id is
 * indistinguishable from a missing one.
 */
export class ReindexObservationService {
  constructor(private readonly options: ReindexObservationServiceOptions) {}

  async request(input: ReindexObservationInput): Promise<ReindexObservationResult> {
    const found = await this.options.pool.query<{ project_id: string }>(
      'SELECT project_id FROM observations WHERE id = $1 AND team_id = $2',
      [input.observationId, input.teamId],
    );
    const projectId = found.rows[0]?.project_id;
    if (!projectId) return { kind: 'not_found' };
    if (input.allowedProjectId && input.allowedProjectId !== projectId) return { kind: 'forbidden' };

    const observation = await new PostgresObservationRepository(this.options.pool).getByIdForScope({
      id: input.observationId, projectId, teamId: input.teamId,
    });
    if (!observation) return { kind: 'not_found' };

    const outboxId = newId();
    // Each request is its own job, so the job type carries the id: the
    // idempotency key would otherwise collapse a second reindex of the same
    // observation into the first, finished row.
    const jobType = `${REINDEX_JOB_TYPE}:${outboxId}`;
    const bullmqJobId = buildServerJobId({
      kind: 'reindex', team_id: input.teamId, project_id: projectId,
      source_type: 'observation_reindex', source_id: outboxId,
    });
    const payload: ReindexObservationJob = {
      kind: 'reindex',
      team_id: input.teamId,
      project_id: projectId,
      source_type: 'observation_reindex',
      source_id: observation.id,
      observation_id: observation.id,
      generation_job_id: outboxId,
      api_key_id: input.apiKeyId ?? null,
      actor_id: input.actorId ?? null,
      source_adapter: 'api',
      request_id: input.requestId ?? null,
    };

    const outbox = await withPostgresTransaction(this.options.pool, async (client) => {
      const created = await new PostgresObservationGenerationJobRepository(client).create({
        id: outboxId,
        projectId,
        teamId: input.teamId,
        sourceType: 'observation_reindex',
        sourceId: observation.id,
        jobType,
        bullmqJobId,
        payload: payload as unknown as Record<string, unknown>,
      });
      await new PostgresObservationGenerationJobEventsRepository(client).append({
        generationJobId: created.id,
        projectId,
        teamId: input.teamId,
        eventType: 'queued',
        statusAfter: created.status,
        attempt: created.attempts,
        details: { source: 'http_post_v1_observations_reindex' },
      });
      return created;
    });

    const queue = this.options.resolveReindexQueue();
    if (!queue) return { kind: 'queued', outbox, enqueueState: 'queued_only' };
    try {
      await queue.add(bullmqJobId, payload);
      return { kind: 'queued', outbox, enqueueState: 'enqueued' };
    } catch (error) {
      logger.warn('SYSTEM', 'failed to publish reindex job to BullMQ', {
        outboxId: outbox.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return { kind: 'queued', outbox, enqueueState: 'queued_only' };
    }
  }
}
