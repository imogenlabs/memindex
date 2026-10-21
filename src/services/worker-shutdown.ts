import { logger } from '../utils/logger.js';

export type WorkerShutdownReason = 'stop' | 'restart' | 'signal' | 'idle';

export interface RestartHandoffDeps {
  port: number;
  portFreeTimeoutMs: number;
  resolveSuccessorScript: () => string;
  waitForPortFree: (port: number, timeoutMs: number) => Promise<boolean>;
  removePidFile: () => void;
  spawnDaemon: (scriptPath: string, port: number) => number | undefined;
}

export interface ShutdownSequenceOptions {
  reason: WorkerShutdownReason;
  isShuttingDown: () => boolean;
  markShuttingDown: () => void;
  beforeGracefulShutdown: () => Promise<void>;
  performGracefulShutdown: () => Promise<void>;
  gracefulDeadlineMs: number;
  restartHandoff: RestartHandoffDeps;
}

export async function runShutdownSequence(options: ShutdownSequenceOptions): Promise<void> {
  if (options.isShuttingDown()) {
    logger.warn('SYSTEM', 'Shutdown already in progress — ignoring re-entrant shutdown request', {
      reason: options.reason,
    });
    return;
  }
  options.markShuttingDown();

  try {
    await options.beforeGracefulShutdown();
  } catch (error: unknown) {
    logger.error(
      'SYSTEM',
      'Pre-graceful shutdown bookkeeping failed — proceeding',
      { reason: options.reason },
      error instanceof Error ? error : new Error(String(error))
    );
  }

  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'deadline'>((resolve) => {
    deadlineTimer = setTimeout(() => resolve('deadline'), options.gracefulDeadlineMs);
    deadlineTimer.unref?.();
  });
  try {
    const outcome = await Promise.race([
      options.performGracefulShutdown().then(
        () => 'graceful' as const,
        (error: unknown) => {
          logger.error(
            'SYSTEM',
            'Graceful shutdown failed — proceeding',
            { reason: options.reason },
            error instanceof Error ? error : new Error(String(error))
          );
          return 'graceful-error' as const;
        }
      ),
      deadline,
    ]);
    if (outcome === 'deadline') {
      logger.warn('SYSTEM', 'Graceful shutdown deadline exceeded — proceeding', {
        deadlineMs: options.gracefulDeadlineMs,
        reason: options.reason,
      });
    }
  } finally {
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
  }

  if (options.reason !== 'restart') return;

  const handoff = options.restartHandoff;
  try {
    await spawnRestartSuccessor(handoff);
  } catch (error: unknown) {
    logger.error(
      'SYSTEM',
      'Restart successor handoff threw — the next hook lazy-spawn is the safety net',
      { port: handoff.port },
      error instanceof Error ? error : new Error(String(error))
    );
  }
}

async function spawnRestartSuccessor(handoff: RestartHandoffDeps): Promise<void> {
  const successorScript = handoff.resolveSuccessorScript();
  const portFree = await handoff.waitForPortFree(handoff.port, handoff.portFreeTimeoutMs);
  if (!portFree) {
    logger.error('SYSTEM', 'Restart successor NOT spawned: port never freed after graceful shutdown — the next hook lazy-spawn is the safety net', {
      port: handoff.port,
      timeoutMs: handoff.portFreeTimeoutMs,
    });
    return;
  }
  handoff.removePidFile();
  const successorPid = handoff.spawnDaemon(successorScript, handoff.port);
  if (successorPid === undefined) {
    logger.error('SYSTEM', 'Restart successor spawn FAILED — the next hook lazy-spawn is the safety net', {
      port: handoff.port,
      script: successorScript,
    });
    return;
  }
  logger.info('SYSTEM', 'Restart successor spawned', {
    pid: successorPid,
    script: successorScript,
    port: handoff.port,
  });
}
