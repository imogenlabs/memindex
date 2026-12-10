import { existsSync, readFileSync, rmSync } from 'fs';
import { logger } from '../utils/logger.js';
import { captureProcessStartToken, isSameProcess, isPidAlive, waitForExit, type ManagedProcessRecord, type ProcessRegistry } from './process-registry.js';
import { paths } from '../shared/paths.js';
import { killProcessTree, collectDescendantIdentities } from '../shared/kill-process-tree.js';

const PID_FILE = paths.workerPid();

const GRACE_WINDOW_AFTER_SIGTERM_MS = 5000;
const WAIT_AFTER_SIGKILL_MS = 1000;
export const TERMINATE_THEN_FORCE_KILL_WAIT_MS = GRACE_WINDOW_AFTER_SIGTERM_MS + WAIT_AFTER_SIGKILL_MS;

export interface ShutdownCascadeOptions {
  registry: ProcessRegistry;
  currentPid?: number;
  pidFilePath?: string;
}

export async function runShutdownCascade(options: ShutdownCascadeOptions): Promise<void> {
  const currentPid = options.currentPid ?? process.pid;
  const pidFilePath = options.pidFilePath ?? PID_FILE;
  const allRecords = options.registry.getAll();
  const childRecords = [...allRecords]
    .filter(record => record.pid !== currentPid)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));

  const descendantsByRecord = new Map<string, Array<{ pid: number; startToken: string | null }>>();
  const rootTokenByRecord = new Map<string, string | null>();

  for (const record of childRecords) {
    if (!isPidAlive(record.pid)) {
      options.registry.unregister(record.id);
      continue;
    }

    rootTokenByRecord.set(record.id, captureProcessStartToken(record.pid));
    descendantsByRecord.set(record.id, await collectDescendantIdentities(record.pid));

    try {
      await signalProcess(record, 'SIGTERM');
    } catch (error: unknown) {
      if (error instanceof Error) {
        logger.debug('SYSTEM', 'Failed to send SIGTERM to child process', {
          pid: record.pid,
          pgid: record.pgid,
          type: record.type
        }, error);
      } else {
        logger.warn('SYSTEM', 'Failed to send SIGTERM to child process (non-Error)', {
          pid: record.pid,
          pgid: record.pgid,
          type: record.type,
          error: String(error)
        });
      }
    }
  }

  await waitForExit(childRecords, GRACE_WINDOW_AFTER_SIGTERM_MS);

  const survivors = childRecords.filter(record =>
    isPidAlive(record.pid) ||
    (descendantsByRecord.get(record.id) ?? []).some(entry => isPidAlive(entry.pid))
  );

  for (const record of survivors) {
    const rootIsSame = isSameProcess(record.pid, rootTokenByRecord.get(record.id) ?? null);
    if (!rootIsSame) {
      logger.warn('SYSTEM', 'Skipping tree-kill: root PID was reused during the grace window', {
        pid: record.pid,
        type: record.type,
      });
    }

    try {
      if (rootIsSame) {
        await signalProcess(record, 'SIGKILL');
      }
    } catch (error: unknown) {
      if (error instanceof Error) {
        logger.debug('SYSTEM', 'Failed to force kill child process', {
          pid: record.pid,
          pgid: record.pgid,
          type: record.type
        }, error);
      } else {
        logger.warn('SYSTEM', 'Failed to force kill child process (non-Error)', {
          pid: record.pid,
          pgid: record.pgid,
          type: record.type,
          error: String(error)
        });
      }
    } finally {
      reapSnapshotDescendants(descendantsByRecord.get(record.id) ?? [], record.pid);
    }
  }

  await waitForExit(survivors, WAIT_AFTER_SIGKILL_MS);

  for (const record of childRecords) {
    options.registry.unregister(record.id);
  }
  for (const record of allRecords.filter(record => record.pid === currentPid)) {
    options.registry.unregister(record.id);
  }

  removeOwnedPidFile(pidFilePath, currentPid);

  options.registry.pruneDeadEntries();
}

export function removeOwnedPidFile(pidFilePath: string, currentPid: number | null, deleteIfDead = false): void {
  if (!existsSync(pidFilePath)) return;

  let recordedPid: number | null = null;
  try {
    const parsed = JSON.parse(readFileSync(pidFilePath, 'utf-8')) as { pid?: unknown };
    recordedPid = typeof parsed.pid === 'number' ? parsed.pid : null;
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'PID file unreadable — leaving it (cannot prove ownership)', {
      pidFilePath,
      error: error instanceof Error ? error.message : String(error)
    });
    return;
  }

  const owned = currentPid !== null && recordedPid === currentPid;
  const dead = recordedPid === null || !isPidAlive(recordedPid);
  if (!owned && !(deleteIfDead && dead)) {
    logger.debug('SYSTEM', 'PID file not owned by this process — leaving it for its owner (restart successor?)', {
      pidFilePath,
      recordedPid,
      currentPid
    });
    return;
  }

  try {
    rmSync(pidFilePath, { force: true });
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.debug('SYSTEM', 'Failed to remove PID file', { pidFilePath }, error);
    } else {
      logger.warn('SYSTEM', 'Failed to remove PID file (non-Error)', {
        pidFilePath,
        error: String(error)
      });
    }
  }
}

function reapSnapshotDescendants(
  entries: Array<{ pid: number; startToken: string | null }>,
  rootPid: number
): void {
  for (const { pid, startToken } of entries) {
    if (pid === rootPid || !isPidAlive(pid)) continue;

    if (!isSameProcess(pid, startToken)) {
      logger.debug('SYSTEM', 'Skipping reap: PID was recycled during the grace window', {
        pid,
        rootPid,
      });
      continue;
    }

    try {
      process.kill(pid, 'SIGKILL');
      logger.debug('SYSTEM', 'Reaped orphaned descendant during shutdown cascade', { pid, rootPid });
    } catch (error: unknown) {
      const errno = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
      if (errno !== 'ESRCH') {
        logger.warn('SYSTEM', 'Failed to reap orphaned descendant during shutdown cascade', {
          pid,
          rootPid,
          errno,
        });
      }
    }
  }
}

async function signalProcess(record: ManagedProcessRecord, signal: 'SIGTERM' | 'SIGKILL'): Promise<void> {
  const { pid, pgid } = record;

  if (process.platform !== 'win32') {
    if (typeof pgid === 'number') {
      try {
        process.kill(-pgid, signal);
        return;
      } catch (error: unknown) {
        const errno = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
        if (errno !== 'ESRCH') {
          throw error;
        }
      }
    }

    if (signal === 'SIGKILL') {
      await killProcessTree(pid, { signalMode: 'immediate' });
      return;
    }

    try {
      process.kill(pid, signal);
    } catch (error: unknown) {
      const errno = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
      if (errno !== 'ESRCH') {
        throw error;
      }
    }
    return;
  }

  await killProcessTree(pid);
}
