import { HookSpool, type HookSpoolKind, type HookSpoolPayloadByKind } from '../shared/hook-spool.js';
import { workerHttpRequest } from '../shared/worker-utils.js';
import { logger } from '../utils/logger.js';

export const SPOOL_NUDGE_TIMEOUT_MS = 250;

const nudgesInFlight = new Set<Promise<void>>();
let pendingNudge: Promise<void> | null = null;

export function nudgeWorkerToDrainHookSpool(): Promise<void> {
  if (pendingNudge) return pendingNudge;
  const nudge = (async () => {
    try {
      const response = await workerHttpRequest('/api/spool/nudge', { method: 'POST', timeoutMs: SPOOL_NUDGE_TIMEOUT_MS });
      await response.body?.cancel();
    } catch (error: unknown) {
      logger.debug('HOOK', 'Hook spool nudge not delivered (worker will pick the entry up on its own)', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  })();
  pendingNudge = nudge;
  nudgesInFlight.add(nudge);
  void nudge.finally(() => {
    nudgesInFlight.delete(nudge);
    if (pendingNudge === nudge) pendingNudge = null;
  });
  return nudge;
}

export async function settleHookSpoolNudges(): Promise<void> {
  await Promise.all([...nudgesInFlight]);
}

export function spoolHookEvent<K extends HookSpoolKind>(
  kind: K,
  payload: HookSpoolPayloadByKind[K],
  spoolAtEpochMs?: number,
): string {
  const entryPath = new HookSpool().enqueue(kind, payload, spoolAtEpochMs);
  logger.debug('HOOK', 'Hook event spooled for the worker', { kind, entryPath });
  void nudgeWorkerToDrainHookSpool();
  return entryPath;
}
