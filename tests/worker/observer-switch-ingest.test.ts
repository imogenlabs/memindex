import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { ingestObservation, ingestSummarize, setIngestContext } from '../../src/services/worker/http/shared.js';
import { logger } from '../../src/utils/logger.js';

const KEYS = ['MEMINDEX_OBSERVER_ENABLED', 'MEMINDEX_DISABLE_SUMMARY'] as const;

describe('the note-writing switches at ingest', () => {
  let store: SessionStore;
  let saved: Record<string, string | undefined>;
  let queuedObservations: unknown[];
  let queuedSummaries: unknown[];
  let started: ReturnType<typeof mock>;
  let spies: Array<ReturnType<typeof spyOn>>;

  beforeEach(() => {
    saved = {};
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    spies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'dataIn').mockImplementation(() => {}),
    ];
    queuedObservations = [];
    queuedSummaries = [];
    started = mock(async () => {});
    store = new SessionStore(new Database(':memory:'));
    store.createSDKSession('content-session-1', 'proj', 'a prompt', undefined, 'claude');
    setIngestContext({
      sessionManager: {
        queueObservation: (_id: number, data: unknown) => { queuedObservations.push(data); },
        queueSummarize: (_id: number, message: unknown) => { queuedSummaries.push(message); return 1; },
      } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: {
        broadcastObservationQueued: mock(() => {}),
        broadcastSummarizeQueued: mock(() => {}),
      } as any,
      ensureGeneratorRunning: started,
    });
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    spies.forEach(spy => spy.mockRestore());
    store.close();
  });

  const observation = () => ({
    contentSessionId: 'content-session-1',
    toolName: 'Read',
    toolInput: { file_path: '/tmp/a.ts' },
    toolResponse: { ok: true },
    cwd: '/workspace/memindex',
    platformSource: 'claude',
  });
  const summary = () => ({
    contentSessionId: 'content-session-1',
    platformSource: 'claude',
    lastAssistantMessage: 'All done.',
  });

  it('queues observations and summaries as usual when nothing is switched', async () => {
    expect((await ingestObservation(observation())).ok).toBe(true);
    expect(await ingestSummarize(summary())).toEqual({ status: 'accepted' });
    expect(queuedObservations).toHaveLength(1);
    expect(queuedSummaries).toHaveLength(1);
  });

  it('writes no notes and starts no model call while the observer is off', async () => {
    process.env.MEMINDEX_OBSERVER_ENABLED = 'false';
    expect(await ingestObservation(observation())).toEqual({ ok: true, status: 'skipped', reason: 'observer_disabled' });
    expect(await ingestSummarize(summary())).toEqual({ status: 'skipped', reason: 'observer_disabled' });
    expect(queuedObservations).toHaveLength(0);
    expect(queuedSummaries).toHaveLength(0);
    expect(started).not.toHaveBeenCalled();
  });

  it('skips only the summary when summaries are disabled', async () => {
    process.env.MEMINDEX_DISABLE_SUMMARY = 'true';
    expect(await ingestSummarize(summary())).toEqual({ status: 'skipped', reason: 'summary_disabled' });
    expect((await ingestObservation(observation())).ok).toBe(true);
    expect(queuedSummaries).toHaveLength(0);
    expect(queuedObservations).toHaveLength(1);
  });
});
