import { createHash } from 'crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { resolveDataDir } from './paths.js';
import { logger } from '../utils/logger.js';

function markerPath(sessionId: string, agentId: string | undefined): string {
  const key = createHash('sha256').update(JSON.stringify([sessionId, agentId ?? null])).digest('hex');
  return join(resolveDataDir(), 'state', 'codex-compaction-pending', key);
}

export function markTimelinePending(sessionId: string, agentId: string | undefined): void {
  try {
    const marker = markerPath(sessionId, agentId);
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, new Date().toISOString());
  } catch (error) {
    logger.warn('HOOK', 'Could not mark Codex compaction', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

// Unlink atomically claims a marker so concurrent tool hooks inject only once.
export function takeTimelinePending(sessionId: string, agentId: string | undefined): boolean {
  try {
    unlinkSync(markerPath(sessionId, agentId));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('HOOK', 'Could not consume Codex compaction marker', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return false;
  }
}

export function clearTimelinePending(sessionId: string, agentId: string | undefined): void {
  takeTimelinePending(sessionId, agentId);
}
