import type { Job } from 'bullmq';
import { logger } from '../../utils/logger.js';
import { PostgresAuthRepository } from '../../storage/postgres/auth.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { DEFAULT_PROVIDER_GENERATE_TIMEOUT_MS, ProviderObservationGenerator } from '../generation/ProviderObservationGenerator.js';
import { reclaimStaleProcessingJobs } from '../generation/reclaimStaleProcessingJobs.js';
import { releaseHeldJobs } from '../generation/releaseHeldJobs.js';
import { reconcileQueuedJobs } from '../generation/reconcileQueuedJobs.js';
import type { GenerationLedger } from '../generation/ledger.js';
import type { ServerGenerationProvider } from '../generation/providers/shared/types.js';
import { ReindexObservationProcessor } from '../generation/ReindexObservationProcessor.js';
import type { ServerGenerationJobKind, ServerGenerationJobPayload } from '../jobs/types.js';
import type { ActiveServerQueueManager } from './ActiveServerQueueManager.js';
import type {
  ServerBoundaryHealth,
  ServerGenerationWorkerManager,
} from './types.js';

const STALE_LOCK_MULTIPLIER = 3;

export interface ActiveServerGenerationWorkerManagerOptions {
  pool: PostgresPool;
  queueManager: ActiveServerQueueManager;
  provider?: ServerGenerationProvider | undefined;
  ledger?: GenerationLedger | undefined;
  workerId?: string;
  generatorFactory?: (
    pool: PostgresPool,
    provider: ServerGenerationProvider,
    workerId: string,
  ) => ProviderObservationGenerator;
}

export class ActiveServerGenerationWorkerManager implements ServerGenerationWorkerManager {
  readonly kind = 'generation-worker-manager' as const;
  private started = false;
  private closed = false;
  private readonly generator: ProviderObservationGenerator | null;
  private readonly workerId: string;
  private staleSweepTimer: ReturnType<typeof setInterval> | null = null;
  private staleSweepInFlight: Promise<void> | null = null;

  constructor(private readonly options: ActiveServerGenerationWorkerManagerOptions) {
    this.workerId = options.workerId ?? `server-${process.pid}`;
    const provider = options.provider;
    this.generator = !provider
      ? null
      : options.generatorFactory
        ? options.generatorFactory(options.pool, provider, this.workerId)
        : new ProviderObservationGenerator({
            pool: options.pool,
            provider,
            workerId: this.workerId,
            ledger: options.ledger,
          });
  }

  start(): void {
    if (this.started) return;
    const generator = this.generator;
    const dispatcher = async (job: Job<ServerGenerationJobPayload>, token?: string) => {
      try {
        return await generator!.process(job, token);
      } catch (error) {
        logger.warn('SYSTEM', 'observation generator failed', {
          jobId: job.id,
          kind: job.data.kind,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    };
    if (generator) this.options.queueManager.start('event', dispatcher);
    if (generator) this.options.queueManager.start('summary', dispatcher);
    const reindexer = new ReindexObservationProcessor({ pool: this.options.pool, workerId: this.workerId });
    this.options.queueManager.start('reindex', async (job: Job<ServerGenerationJobPayload>) => {
      try {
        return await reindexer.process(job);
      } catch (error) {
        logger.warn('SYSTEM', 'observation reindex failed', {
          jobId: job.id,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    });

    for (const lane of ['event', 'summary', 'reindex'] as const) {
      try {
        const queue = this.options.queueManager.getQueue(lane);
        queue.observe({
          onStalled: (jobId) => {
            void this.auditStalledJob(jobId, lane);
          },
        });
      } catch (error) {
        logger.warn('SYSTEM', `failed to wire stalled observer for ${lane} lane`, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    this.startStaleSweep();
    this.started = true;
  }

  private startStaleSweep(): void {
    const lockDurationMs = this.options.queueManager.getQueue('event').getLockDurationMs();
    const staleAfterMs = Math.max(
      lockDurationMs * STALE_LOCK_MULTIPLIER,
      DEFAULT_PROVIDER_GENERATE_TIMEOUT_MS + lockDurationMs,
    );
    const sweep = () => {
      if (this.staleSweepInFlight || this.closed) return;
      this.staleSweepInFlight = this.sweepStaleJobs(staleAfterMs).finally(() => {
        this.staleSweepInFlight = null;
      });
    };
    sweep();
    this.staleSweepTimer = setInterval(sweep, lockDurationMs);
    this.staleSweepTimer.unref?.();
  }

  private async sweepStaleJobs(staleAfterMs: number): Promise<void> {
    try {
      await reclaimStaleProcessingJobs({
        pool: this.options.pool,
        staleAfterMs,
        resolveQueue: (lane) => this.options.queueManager.getQueue(lane),
      });
    } catch (error) {
      logger.warn('SYSTEM', 'stale generation job sweep failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      await releaseHeldJobs({
        pool: this.options.pool,
        ledger: this.options.ledger,
        resolveQueue: (lane) => this.options.queueManager.getQueue(lane),
      });
    } catch (error) {
      logger.warn('SYSTEM', 'held generation job release failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      await reconcileQueuedJobs({
        pool: this.options.pool,
        resolveQueue: (lane) => this.options.queueManager.getQueue(lane),
      });
    } catch (error) {
      logger.warn('SYSTEM', 'queued generation job reconciliation failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async auditStalledJob(bullmqJobId: string, lane: ServerGenerationJobKind): Promise<void> {
    try {
      await this.writeStalledJobAuditRow(bullmqJobId, lane);
    } catch (error) {
      logger.warn('SYSTEM', 'failed to audit stalled generation_job', {
        bullmqJobId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async writeStalledJobAuditRow(
    bullmqJobId: string,
    lane: ServerGenerationJobKind,
  ): Promise<void> {
    const result = await this.options.pool.query<{
      id: string;
      team_id: string | null;
      project_id: string | null;
    }>(
      'SELECT id, team_id, project_id FROM observation_generation_jobs WHERE bullmq_job_id = $1 LIMIT 1',
      [bullmqJobId],
    );
    const row = result.rows[0];
    if (!row) return;
    const repo = new PostgresAuthRepository(this.options.pool);
    await repo.createAuditLog({
      teamId: row.team_id,
      projectId: row.project_id,
      actorId: null,
      apiKeyId: null,
      action: 'generation_job.stalled',
      resourceType: 'observation_generation_job',
      resourceId: row.id,
      details: { lane, bullmqJobId },
    });
  }

  getHealth(): ServerBoundaryHealth {
    if (this.closed) {
      return { status: 'errored', reason: 'generation-worker-manager closed' };
    }
    return {
      status: this.started ? 'active' : 'disabled',
      reason: this.started
        ? (this.generator
          ? 'BullMQ Worker attached to event queue with ProviderObservationGenerator'
          : 'BullMQ Worker attached to the reindex lane only; no generation provider configured')
        : 'wired but not started',
      details: {
        provider: this.options.provider?.providerLabel ?? null,
        workerId: this.workerId,
      },
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.staleSweepTimer) clearInterval(this.staleSweepTimer);
    await this.staleSweepInFlight;
  }
}
