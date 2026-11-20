import type { Processor } from 'bullmq';
import { ServerJobQueue, type ServerJobCounts } from '../jobs/ServerJobQueue.js';
import {
  SERVER_JOB_QUEUE_NAMES,
  type ServerGenerationJobKind,
  type ServerGenerationJobPayload,
} from '../jobs/types.js';
import type { RedisQueueConfig } from '../queue/redis-config.js';
import { logger } from '../../utils/logger.js';
import type {
  ServerBoundaryHealth,
  ServerQueueLaneMetric,
  ServerQueueManager,
} from './types.js';

const QUEUE_KINDS: ServerGenerationJobKind[] = ['event', 'summary', 'reindex'];

// Diagnostics must finish while Redis reconnects; all lanes share this window.
const LANE_METRIC_TIMEOUT_MS = 1_000;

export const MAX_SERVER_GENERATION_CONCURRENCY_PER_LANE = 64;

export function resolveServerGenerationConcurrency(): number | undefined {
  const raw = process.env.MEMINDEX_SERVER_GENERATION_CONCURRENCY;
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    logger.warn('SYSTEM', 'server: ignoring invalid MEMINDEX_SERVER_GENERATION_CONCURRENCY', {
      value: raw,
    });
    return undefined;
  }
  if (parsed > MAX_SERVER_GENERATION_CONCURRENCY_PER_LANE) {
    logger.warn('SYSTEM', 'server: clamping MEMINDEX_SERVER_GENERATION_CONCURRENCY to the per-lane cap', {
      value: raw,
      cap: MAX_SERVER_GENERATION_CONCURRENCY_PER_LANE,
    });
    return MAX_SERVER_GENERATION_CONCURRENCY_PER_LANE;
  }
  return parsed;
}

export class ActiveServerQueueManager implements ServerQueueManager {
  readonly kind = 'queue-manager' as const;

  private readonly queues: Map<ServerGenerationJobKind, ServerJobQueue<ServerGenerationJobPayload>>;
  private readonly laneReads = new Map<ServerGenerationJobKind, Promise<ServerJobCounts>>();
  private closed = false;

  constructor(
    private readonly config: RedisQueueConfig,
    queues?: Map<ServerGenerationJobKind, ServerJobQueue<ServerGenerationJobPayload>>,
    private readonly laneMetricTimeoutMs = LANE_METRIC_TIMEOUT_MS,
  ) {
    if (config.engine !== 'bullmq') {
      throw new Error(
        `ActiveServerQueueManager requires MEMINDEX_QUEUE_ENGINE=bullmq (got ${config.engine}); ` +
          'do not instantiate when bullmq is not selected.',
      );
    }
    this.queues = queues ?? this.buildQueues(config);
  }

  getQueue(kind: ServerGenerationJobKind): ServerJobQueue<ServerGenerationJobPayload> {
    const queue = this.queues.get(kind);
    if (!queue) {
      throw new Error(`unknown server generation job kind: ${kind}`);
    }
    return queue;
  }

  start(kind: ServerGenerationJobKind, processor: Processor<ServerGenerationJobPayload>): void {
    this.getQueue(kind).start(processor);
  }

  getHealth(): ServerBoundaryHealth {
    if (this.closed) {
      return { status: 'errored', reason: 'queue-manager closed' };
    }
    const lanes = QUEUE_KINDS.map((kind) => ({ kind, name: SERVER_JOB_QUEUE_NAMES[kind] }));
    return {
      status: 'active',
      reason: 'BullMQ-backed queue manager wired',
      details: {
        engine: this.config.engine,
        mode: this.config.mode,
        host: this.config.host,
        port: this.config.port,
        prefix: this.config.prefix,
        lanes,
      },
    };
  }

  async getLaneMetrics(): Promise<ServerQueueLaneMetric[]> {
    const out = await Promise.all(QUEUE_KINDS.map(async (kind): Promise<ServerQueueLaneMetric | null> => {
      const queue = this.queues.get(kind);
      if (!queue) return null;
      const lifecycle = queue.getLifecycleCounters();
      try {
        return await this.readLaneMetric(kind, queue, lifecycle.stalled);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn(
          'QUEUE',
          'failed to read lane counts; reporting lane as unavailable',
          { kind, name: SERVER_JOB_QUEUE_NAMES[kind] },
          err,
        );
        return {
          kind,
          name: SERVER_JOB_QUEUE_NAMES[kind],
          waiting: 0,
          active: 0,
          completed: 0,
          failed: 0,
          delayed: 0,
          stalled: lifecycle.stalled,
          unavailable: true,
          unavailableReason: err.message,
        };
      }
    }));
    return out.filter((metric): metric is ServerQueueLaneMetric => metric !== null);
  }

  private async readLaneMetric(
    kind: ServerGenerationJobKind,
    queue: ServerJobQueue<ServerGenerationJobPayload>,
    stalled: number,
  ): Promise<ServerQueueLaneMetric> {
    const counts = await this.readCountsWithinDeadline(kind, queue);
    return {
      kind,
      name: SERVER_JOB_QUEUE_NAMES[kind],
      waiting: counts.waiting,
      active: counts.active,
      completed: counts.completed,
      failed: counts.failed,
      delayed: counts.delayed,
      stalled,
      unavailable: false,
    };
  }

  private readCountsWithinDeadline(
    kind: ServerGenerationJobKind,
    queue: ServerJobQueue<ServerGenerationJobPayload>,
  ): Promise<ServerJobCounts> {
    const existing = this.laneReads.get(kind);
    if (existing) return existing;

    const pending = queue.getCounts();
    const bounded = new Promise<ServerJobCounts>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Queue ${kind} metrics timed out after ${this.laneMetricTimeoutMs}ms`));
      }, this.laneMetricTimeoutMs);
      // Keep a timed-out read shared until Redis settles, so repeated polls
      // accumulate neither Redis commands nor callbacks on a stuck read.
      void pending.then(counts => {
        clearTimeout(timer);
        this.laneReads.delete(kind);
        resolve(counts);
      }, error => {
        clearTimeout(timer);
        this.laneReads.delete(kind);
        reject(error);
      });
    });
    this.laneReads.set(kind, bounded);
    return bounded;
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const errors: Error[] = [];
    for (const queue of this.queues.values()) {
      try {
        await queue.close();
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('QUEUE', 'error closing server job queue', {}, err);
        errors.push(err);
      }
    }
    if (errors.length > 0) {
      logger.warn('QUEUE', 'errors closing server queue manager', {
        count: errors.length,
        first: errors[0]!.message,
      });
      throw errors[0];
    }
  }

  private buildQueues(
    config: RedisQueueConfig,
  ): Map<ServerGenerationJobKind, ServerJobQueue<ServerGenerationJobPayload>> {
    const map = new Map<ServerGenerationJobKind, ServerJobQueue<ServerGenerationJobPayload>>();
    const concurrency = resolveServerGenerationConcurrency();
    for (const kind of QUEUE_KINDS) {
      map.set(
        kind,
        new ServerJobQueue<ServerGenerationJobPayload>({
          name: SERVER_JOB_QUEUE_NAMES[kind],
          config,
          ...(concurrency !== undefined ? { concurrency } : {}),
        }),
      );
    }
    return map;
  }
}
