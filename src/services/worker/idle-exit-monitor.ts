import { logger } from '../../utils/logger.js';

export const MIN_IDLE_EXIT_MS = 60_000;

export interface IdleExitMonitorDeps {
  idleExitMs: number;
  hasSessionActivitySince: (cutoffMs: number) => boolean;
  getQueueDepth: () => number;
  getLastRequestAt: () => number | null;
  getInFlightRequestCount: () => number;
  getViewerClientCount: () => number;
  getLastAiInteractionAt: () => number | null;
  onIdle: (idleMs: number) => void;
  now?: () => number;
  tickIntervalMs?: number;
}

const DEFAULT_TICK_INTERVAL_MS = 30_000;

export class IdleExitMonitor {
  private readonly deps: IdleExitMonitorDeps & { now: () => number; tickIntervalMs: number };
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastActivityAt = 0;

  constructor(deps: IdleExitMonitorDeps) {
    this.deps = {
      ...deps,
      now: deps.now ?? Date.now,
      tickIntervalMs: deps.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS,
    };
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.deps.idleExitMs <= 0) return;
    if (this.timer !== null) return;
    this.lastActivityAt = this.deps.now();
    this.timer = setInterval(() => { this.tick(); }, this.deps.tickIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  tick(): void {
    if (this.timer === null) return;
    this.checkIdle();
  }

  private checkIdle(): void {
    const now = this.deps.now();

    const lastRequestAt = this.deps.getLastRequestAt();
    if (lastRequestAt !== null && lastRequestAt > this.lastActivityAt) {
      this.lastActivityAt = lastRequestAt;
    }
    const lastAiAt = this.deps.getLastAiInteractionAt();
    if (lastAiAt !== null && lastAiAt > this.lastActivityAt) {
      this.lastActivityAt = lastAiAt;
    }

    let sessionActivity: boolean;
    let queueDepth: number;
    let inFlightRequests: number;
    let viewerClients: number;
    try {
      sessionActivity = this.deps.hasSessionActivitySince(now - this.deps.idleExitMs);
      queueDepth = this.deps.getQueueDepth();
      inFlightRequests = this.deps.getInFlightRequestCount();
      viewerClients = this.deps.getViewerClientCount();
    } catch (error: unknown) {
      this.lastActivityAt = now;
      logger.warn('SYSTEM', 'Idle-exit activity read failed — treating as activity', {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const idleMs = now - this.lastActivityAt;

    logger.debug('SYSTEM', 'Idle-exit check', {
      idleMs,
      idleExitMs: this.deps.idleExitMs,
      sessionActivity,
      queueDepth,
      inFlightRequests,
      viewerClients,
      lastRequestAt,
      lastAiAt,
    });

    if (sessionActivity || queueDepth > 0 || inFlightRequests > 0 || viewerClients > 0) {
      this.lastActivityAt = now;
      return;
    }

    if (idleMs < this.deps.idleExitMs) return;

    this.stop();
    logger.info('SYSTEM', 'Idle window elapsed — no session activity, queued work, open or recent requests, or AI interactions — initiating idle shutdown', {
      idleMs,
      idleExitMs: this.deps.idleExitMs,
    });
    this.deps.onIdle(idleMs);
  }
}

export function parseIdleExitMs(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return 0;
  const seconds = Number(raw.trim());
  const milliseconds = seconds * 1000;
  if (!Number.isInteger(seconds) || seconds < 0 || !Number.isSafeInteger(milliseconds)) return null;
  return milliseconds;
}
