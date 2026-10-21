import type { CreatePostgresAgentEventInput, PostgresAgentEvent } from '../../storage/postgres/agent-events.js';
import { PostgresAgentEventsRepository } from '../../storage/postgres/agent-events.js';
import {
  PostgresObservationGenerationJobEventsRepository,
  PostgresObservationGenerationJobRepository,
  type PostgresObservationGenerationJob,
} from '../../storage/postgres/generation-jobs.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { withPostgresTransaction } from '../../storage/postgres/pool.js';
import { logger } from '../../utils/logger.js';
import { buildServerJobId } from '../jobs/job-id.js';
import type { GenerateObservationsForEventJob } from '../jobs/types.js';
import { newId } from '../../storage/postgres/utils.js';

function buildEventBullmqPayload(input: {
  outboxId: string;
  event: PostgresAgentEvent;
  apiKeyId: string | null;
  actorId: string | null;
  sourceAdapter: string | null;
  requestId: string | null;
}): GenerateObservationsForEventJob {
  return {
    kind: 'event',
    team_id: input.event.teamId,
    project_id: input.event.projectId,
    source_type: 'agent_event',
    source_id: input.event.id,
    generation_job_id: input.outboxId,
    agent_event_id: input.event.id,
    api_key_id: input.apiKeyId,
    actor_id: input.actorId,
    source_adapter: input.sourceAdapter ?? input.event.sourceAdapter ?? 'api',
    request_id: input.requestId,
  };
}

const EVENT_JOB_TYPE = 'observation_generate_for_event';

export type EnqueueOutcome = 'enqueued' | 'queued_only' | 'skipped';

export interface IngestEventsServiceOptions {
  pool: PostgresPool;
  resolveEventQueue: () => EventQueueLike | null;
}

export interface EventQueueLike {
  add(jobId: string, payload: unknown, options?: unknown): Promise<unknown>;
}

export interface IngestEventResult {
  event: PostgresAgentEvent;
  outbox: PostgresObservationGenerationJob | null;
  enqueueState: EnqueueOutcome;
}

export interface IngestEventOptions {
  generate?: boolean;
  source?: string;
  apiKeyId?: string | null;
  actorId?: string | null;
  sourceAdapter?: string | null;
  requestId?: string | null;
}

export class IngestEventsService {
  constructor(private readonly options: IngestEventsServiceOptions) {}

  async ingestOne(
    input: CreatePostgresAgentEventInput,
    opts: IngestEventOptions = {},
  ): Promise<IngestEventResult> {
    const generate = opts.generate ?? true;
    const source = opts.source ?? 'http_post_v1_events';

    const txResult = await withPostgresTransaction(this.options.pool, async (client) => {
      const eventsRepo = new PostgresAgentEventsRepository(client);
      const inserted = await eventsRepo.create(input);

      if (!generate) {
        return { event: inserted, outbox: null as PostgresObservationGenerationJob | null };
      }

      const jobsRepo = new PostgresObservationGenerationJobRepository(client);
      const eventsLogRepo = new PostgresObservationGenerationJobEventsRepository(client);
      const outboxId = newId();
      const bullmqPayload = buildEventBullmqPayload({
        outboxId,
        event: inserted,
        apiKeyId: opts.apiKeyId ?? null,
        actorId: opts.actorId ?? null,
        sourceAdapter: opts.sourceAdapter ?? null,
        requestId: opts.requestId ?? null,
      });
      const outbox = await jobsRepo.create({
        id: outboxId,
        projectId: inserted.projectId,
        teamId: inserted.teamId,
        sourceType: 'agent_event',
        sourceId: inserted.id,
        agentEventId: inserted.id,
        serverSessionId: inserted.serverSessionId,
        jobType: EVENT_JOB_TYPE,
        bullmqJobId: buildServerJobId({
          kind: 'event',
          team_id: inserted.teamId,
          project_id: inserted.projectId,
          source_type: 'agent_event',
          source_id: inserted.id,
        }),
        payload: bullmqPayload as unknown as Record<string, unknown>,
      });
      await eventsLogRepo.append({
        generationJobId: outbox.id,
        projectId: outbox.projectId,
        teamId: outbox.teamId,
        eventType: 'queued',
        statusAfter: outbox.status,
        attempt: outbox.attempts,
        details: { source },
      });
      return { event: inserted, outbox };
    });

    let enqueueState: EnqueueOutcome = 'skipped';
    if (txResult.outbox) {
      enqueueState = await this.publishEventJob(txResult.event, txResult.outbox);
    }
    return { event: txResult.event, outbox: txResult.outbox, enqueueState };
  }

  async ingestBatch(
    inputs: CreatePostgresAgentEventInput[],
    opts: IngestEventOptions = {},
  ): Promise<IngestEventResult[]> {
    const generate = opts.generate ?? true;
    const source = opts.source ?? 'http_post_v1_events_batch';

    const txResults = await withPostgresTransaction(this.options.pool, async (client) => {
      const eventsRepo = new PostgresAgentEventsRepository(client);
      const jobsRepo = new PostgresObservationGenerationJobRepository(client);
      const eventsLogRepo = new PostgresObservationGenerationJobEventsRepository(client);
      const acc: { event: PostgresAgentEvent; outbox: PostgresObservationGenerationJob | null }[] = [];
      for (const input of inputs) {
        const event = await eventsRepo.create(input);
        if (!generate) {
          acc.push({ event, outbox: null });
          continue;
        }
        const outboxId = newId();
        const bullmqPayload = buildEventBullmqPayload({
          outboxId,
          event,
          apiKeyId: opts.apiKeyId ?? null,
          actorId: opts.actorId ?? null,
          sourceAdapter: opts.sourceAdapter ?? null,
          requestId: opts.requestId ?? null,
        });
        const outbox = await jobsRepo.create({
          id: outboxId,
          projectId: event.projectId,
          teamId: event.teamId,
          sourceType: 'agent_event',
          sourceId: event.id,
          agentEventId: event.id,
          serverSessionId: event.serverSessionId,
          jobType: EVENT_JOB_TYPE,
          bullmqJobId: buildServerJobId({
            kind: 'event',
            team_id: event.teamId,
            project_id: event.projectId,
            source_type: 'agent_event',
            source_id: event.id,
          }),
          payload: bullmqPayload as unknown as Record<string, unknown>,
        });
        await eventsLogRepo.append({
          generationJobId: outbox.id,
          projectId: outbox.projectId,
          teamId: outbox.teamId,
          eventType: 'queued',
          statusAfter: outbox.status,
          attempt: outbox.attempts,
          details: { source },
        });
        acc.push({ event, outbox });
      }
      return acc;
    });

    return Promise.all(txResults.map(async ({ event, outbox }) => {
      const enqueueState: EnqueueOutcome = outbox
        ? await this.publishEventJob(event, outbox)
        : 'skipped';
      return { event, outbox, enqueueState };
    }));
  }

  private async publishEventJob(
    event: PostgresAgentEvent,
    outbox: PostgresObservationGenerationJob,
  ): Promise<'enqueued' | 'queued_only'> {
    const queue = this.options.resolveEventQueue();
    if (!queue) {
      return 'queued_only';
    }
    const jobId = outbox.bullmqJobId ?? buildServerJobId({
      kind: 'event',
      team_id: event.teamId,
      project_id: event.projectId,
      source_type: 'agent_event',
      source_id: event.id,
    });
    try {
      await queue.add(jobId, outbox.payload);
      return 'enqueued';
    } catch (error) {
      logger.warn('SYSTEM', 'failed to publish event generation job to BullMQ', {
        outboxId: outbox.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'queued_only';
    }
  }
}
