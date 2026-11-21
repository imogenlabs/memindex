import { mkdirSync, watch as fsWatch } from 'fs';
import { HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS, HookSpool, hookSpoolKeyFor, type HookSpoolConsumedMarkers, type HookSpoolDrainResult, type HookSpoolEntry } from '../../shared/hook-spool.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { logger } from '../../utils/logger.js';
import { ingestAdvisorCalls, ingestObservation, ingestSessionEnd, ingestSummarize, requireIngestContext } from './http/shared.js';

const SAFETY_SWEEP_INTERVAL_MS = 30_000;

async function ingestHookSpoolEntry(entry: HookSpoolEntry, markHandedOff: () => void): Promise<boolean | 'expired'> {
  switch (entry.kind) {
    case 'observation':
    case 'file_edit': {
      const result = await ingestObservation({ ...entry.payload, enqueuedAtEpochMs: entry.enqueuedAtEpochMs }, { markHandedOff });
      if (!result.ok) {
        logger.warn('HOOK', 'Spooled observation was not ingested; keeping it for the next drain', {
          kind: entry.kind,
          contentSessionId: entry.payload.contentSessionId,
          toolName: entry.payload.toolName,
          reason: result.reason,
        });
        return false;
      }
      return true;
    }
    case 'summarize': {
      const context = requireIngestContext();
      const store = context.dbManager.getSessionStore();
      const completionKey = `confirmed:summarize-${hookSpoolKeyFor('summarize', entry.payload)}`;
      const recordConfirmation = () => store.markHookSpoolEntryConsumed(completionKey, Date.now());
      const outcome = await ingestSummarize({ ...entry.payload, enqueuedAtEpochMs: entry.enqueuedAtEpochMs,
        summaryJobKey: `summarize-${hookSpoolKeyFor('summarize', entry.payload)}` }, context, {
        markHandedOff: (messageId) => {
          markHandedOff();
          if (!entry.payload.turnId || messageId === undefined) return;
          const sessionDbId = store.findSessionDbIdByContentSessionId(entry.payload.contentSessionId, entry.payload.platformSource)!;
          void context.sessionManager.getMessageBuffer().waitForSummaries(sessionDbId, undefined, messageId, true).then(stored => {
            if (stored) recordConfirmation();
          }).catch(error => logger.warn('HOOK', 'Could not record summary completion', { completionKey }, error));
        },
      });
      if (outcome.status === 'skipped' && entry.payload.turnId) {
        markHandedOff();
        recordConfirmation();
      }
      if (outcome.status !== 'unknown_session') return true;
      return Date.now() - entry.enqueuedAtEpochMs > HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS ? 'expired' : false;
    }
    case 'session_end': {
      const outcome = (await ingestSessionEnd(entry.payload, undefined, { markHandedOff })).status;
      if (outcome !== 'unknown_session') return true;
      return Date.now() - entry.enqueuedAtEpochMs > HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS ? 'expired' : false;
    }
    case 'advisor_calls':
      await ingestAdvisorCalls(entry.payload, undefined, { markHandedOff });
      return true;
  }
}

export function hookSpoolConsumedMarkers(store: SessionStore): HookSpoolConsumedMarkers {
  return {
    isConsumed: entryKey => store.isHookSpoolEntryConsumed(entryKey),
    markConsumed: (entryKey, consumedAtEpochMs) => store.markHookSpoolEntryConsumed(entryKey, consumedAtEpochMs),
    clearConsumed: entryKey => store.clearHookSpoolEntryConsumed(entryKey),
    pruneConsumedBefore: epochMs => store.pruneHookSpoolConsumedMarkersBefore(epochMs),
  };
}

export async function drainHookSpool(spool: HookSpool = new HookSpool()): Promise<HookSpoolDrainResult> {
  const context = requireIngestContext();
  for (const sessionDbId of context.sessionManager.replaySummaryJobs()) {
    await context.ensureGeneratorRunning?.(sessionDbId, 'summary-replay');
  }
  const result = await spool.drain(ingestHookSpoolEntry, hookSpoolConsumedMarkers(requireIngestContext().dbManager.getSessionStore()));
  if (result.drained > 0 || result.quarantined > 0 || result.expired > 0) {
    logger.info('HOOK', 'Drained hook spool', { ...result });
  }
  return result;
}

export class HookSpoolDrainer {
  private drainTask: Promise<void> | null = null;
  private drainPending = false;
  private watcher: ReturnType<typeof fsWatch> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly spool: HookSpool = new HookSpool(),
    private readonly drain: (spool: HookSpool) => Promise<unknown> = drainHookSpool,
  ) {}

  requestDrain(): Promise<void> {
    if (this.drainTask) {
      this.drainPending = true;
      return this.drainTask;
    }

    this.drainTask = this.drainUntilSettled().finally(() => {
      this.drainTask = null;
      if (this.drainPending) void this.requestDrain();
    });
    return this.drainTask;
  }

  start(): void {
    this.requestDrain();

    if (!this.watcher) {
      try {
        mkdirSync(this.spool.directory, { recursive: true });
        this.watcher = fsWatch(this.spool.directory, { persistent: false }, () => {
          this.requestDrain();
        });
        this.watcher.on('error', (error: Error) => {
          logger.warn('HOOK', 'Hook spool watch failed; relying on nudges and the safety sweep', {
            directory: this.spool.directory,
          }, error);
          this.watcher?.close();
          this.watcher = null;
        });
      } catch (error: unknown) {
        logger.warn('HOOK', 'Could not watch the hook spool; relying on nudges and the safety sweep', {
          directory: this.spool.directory,
        }, error instanceof Error ? error : new Error(String(error)));
        this.watcher = null;
      }
    }

    if (!this.sweepTimer) {
      this.sweepTimer = setInterval(() => this.requestDrain(), SAFETY_SWEEP_INTERVAL_MS);
      this.sweepTimer.unref?.();
    }
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  private async drainUntilSettled(): Promise<void> {
    do {
      this.drainPending = false;
      try {
        await this.drain(this.spool);
      } catch (error: unknown) {
        logger.warn('HOOK', 'Hook spool drain pass failed; the next trigger retries', {
          directory: this.spool.directory,
        }, error instanceof Error ? error : new Error(String(error)));
      }
    } while (this.drainPending);
  }
}
