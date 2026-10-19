import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import { SessionMessageBuffer } from '../../../../src/services/worker/SessionMessageBuffer.js';
import { SessionManager } from '../../../../src/services/worker/SessionManager.js';
import { processAgentResponse } from '../../../../src/services/worker/agents/ResponseProcessor.js';
import { HookSpoolDrainer } from '../../../../src/services/worker/hook-spool-drain.js';
import { setIngestContext } from '../../../../src/services/worker/http/shared.js';
import { HookSpoolRoutes } from '../../../../src/services/worker/http/routes/HookSpoolRoutes.js';
import { HookSpool } from '../../../../src/shared/hook-spool.js';

let store: SessionStore;
let buffer: SessionMessageBuffer;
let spool: HookSpool;
let drainer: HookSpoolDrainer;
let sessionDbId: number;
let rejectObservation: boolean;
let manager: SessionManager;
let dbManager: any;

beforeEach(() => {
  store = new SessionStore(new Database(':memory:'));
  dbManager = {
    getSessionStore: () => store,
    getSessionById: (id: number) => store.getSessionById(id),
    getChromaSync: () => null,
  };
  manager = new SessionManager(dbManager);
  buffer = manager.getMessageBuffer();
  spool = new HookSpool(mkdtempSync(join(tmpdir(), 'precompact-handoff-')));
  drainer = new HookSpoolDrainer(spool);
  sessionDbId = store.createSDKSession('session', 'project', 'prompt', undefined, 'claude');
  rejectObservation = false;
  spyOn(manager, 'queueObservation').mockImplementation(() => {
    if (rejectObservation) throw new Error('transient ingest failure');
    return 1;
  });
  setIngestContext({
    dbManager,
    sessionManager: manager,
    eventBroadcaster: { broadcastObservationQueued() {}, broadcastSummarizeQueued() {} } as any,
    ensureGeneratorRunning: async () => {},
  });
});

afterEach(() => {
  manager.removeSessionImmediate(sessionDbId);
  buffer.dispose(sessionDbId);
  drainer.stop();
  store.close();
});

const summary = { contentSessionId: 'session', platformSource: 'claude', lastAssistantMessage: 'Finished', turnId: 'assistant-1' };

function waitForCapture(captureKey: string) {
  let handler: any;
  new HookSpoolRoutes(drainer, { getSessionStore: () => store }).setupRoutes({
    post: (_path: string, ...handlers: any[]) => { handler = handlers.at(-1); },
  } as any);
  const reply = Promise.withResolvers<{ status: string }>();
  const res = { headersSent: false, status: () => res, json: reply.resolve };
  handler({ body: { waitForSummary: true, contentSessionId: 'session', platformSource: 'claude', captureKey }, query: {} }, res);
  return reply.promise;
}

function confirmSummary() {
  const message = buffer.claimNextMatching(sessionDbId, () => true);
  expect(message?.type).toBe('summarize');
  buffer.confirm(message!._persistentId, 'stored');
}

describe('PreCompact capture completion', () => {
  for (const outcome of ['stored', 'skipped', 'discarded'] as const) {
    it(`tracks ${outcome} after repeated operator-approved resends`, async () => {
      const captureKey = basename(spool.enqueue('summarize', summary), '.json');
      await drainer.requestDrain();
      const captured = buffer.claimNextMatching(sessionDbId, () => true)!;
      for (let attempt = 0; attempt < 2; attempt++) {
        buffer.park(sessionDbId, [captured._persistentId], `spent-${attempt}`);
        await new Promise(resolve => setImmediate(resolve));
        expect(store.isHookSpoolEntryConsumed(`confirmed:${captureKey}`)).toBe(false);
        expect(manager.resendParkedBatch(sessionDbId)).toEqual([captured._persistentId]);
        expect(buffer.claimNextMatching(sessionDbId, () => true)?._persistentId).toBe(captured._persistentId);
      }
      const session = manager.getSession(sessionDbId)!;
      session.claimedMessageIds = [captured._persistentId];
      session.lastGeneratorSource = 'summarize';
      session.memorySessionId = 'memory';
      store.ensureMemorySessionIdRegistered(sessionDbId, 'memory');
      if (outcome === 'discarded') {
        buffer.confirm(captured._persistentId);
      } else {
        const reply = outcome === 'stored'
          ? '<summary><notes>Recovered captured turn</notes></summary>'
          : '<skip_summary/>';
        const result = await processAgentResponse(reply, session, dbManager, manager, undefined, 0, null, 'SDK');
        if (outcome === 'stored') expect(result?.summaryId).toBeGreaterThan(0);
      }
      await new Promise(resolve => setImmediate(resolve));
      expect(store.isHookSpoolEntryConsumed(`confirmed:${captureKey}`)).toBe(outcome !== 'discarded');
      if (outcome !== 'discarded') expect(await waitForCapture(captureKey)).toEqual({ status: 'settled' });
    });
  }

  it('does not confirm a capture discarded after two unusable observer responses', async () => {
    const captureKey = basename(spool.enqueue('summarize', summary), '.json');
    await drainer.requestDrain();
    const session = manager.getSession(sessionDbId)!;
    session.memorySessionId = 'memory';
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory');
    session.lastGeneratorSource = 'summarize';
    for (let attempt = 0; attempt < 2; attempt++) {
      session.abortController = new AbortController();
      const messages = manager.getMessageIterator(sessionDbId);
      try {
        expect((await messages.next()).value.type).toBe('summarize');
        await processAgentResponse('I cannot produce the requested XML.', session, dbManager, manager, undefined, 0, null, 'SDK');
      } finally {
        session.abortController.abort();
        await messages.return(undefined);
      }
    }
    await new Promise(resolve => setImmediate(resolve));
    expect(buffer.getPendingCount(sessionDbId)).toBe(0);
    expect(store.getSummaryForSession('memory')).toBeNull();
    expect(store.isHookSpoolEntryConsumed(`confirmed:${captureKey}`)).toBe(false);
  });

  for (const olderState of ['parked', 'pending'] as const) {
    it(`confirms the captured summary independently of an older ${olderState} summary`, async () => {
      const older = buffer.enqueue(sessionDbId, { type: 'summarize', last_assistant_message: 'Older turn' });
      if (olderState === 'parked') buffer.park(sessionDbId, [older], 'spent-attempt');
      const captureKey = basename(spool.enqueue('summarize', summary), '.json');
      await drainer.requestDrain();
      const captured = buffer.claimNextMatching(sessionDbId, () => true)!;
      if (olderState === 'pending') {
        expect(captured._persistentId).toBe(older);
        buffer.park(sessionDbId, [older], 'older-attempt');
      }
      const current = olderState === 'pending' ? buffer.claimNextMatching(sessionDbId, () => true)! : captured;
      const session = manager.getSession(sessionDbId)!;
      session.claimedMessageIds = [current._persistentId];
      session.lastGeneratorSource = 'summarize';
      session.memorySessionId = 'memory';
      store.ensureMemorySessionIdRegistered(sessionDbId, 'memory');
      const result = await processAgentResponse('<summary><notes>Captured turn stored</notes></summary>', session, dbManager, manager, undefined, 0, null, 'SDK');
      expect(result?.summaryId).toBeGreaterThan(0);
      await new Promise(resolve => setImmediate(resolve));
      expect(store.isHookSpoolEntryConsumed(`confirmed:${captureKey}`)).toBe(true);
      expect(buffer.getMessagesByIds(sessionDbId, [older])).toHaveLength(1);
      expect(await waitForCapture(captureKey)).toEqual({ status: 'settled' });
    });
  }

  for (const memorySessionId of [null, 'memory']) {
    it(`confirms an explicit skip with memory session id ${memorySessionId}`, async () => {
      const captureKey = basename(spool.enqueue('summarize', summary), '.json');
      await drainer.requestDrain();
      const session = manager.getSession(sessionDbId)!;
      session.lastGeneratorSource = 'summarize';
      const messages = manager.getMessageIterator(sessionDbId);
      try {
        expect((await messages.next()).value.type).toBe('summarize');
        session.memorySessionId = memorySessionId;
        if (memorySessionId) store.ensureMemorySessionIdRegistered(sessionDbId, memorySessionId);
        await processAgentResponse('<skip_summary/>', session, dbManager, manager, undefined, 0, null, 'SDK');
        await new Promise(resolve => setImmediate(resolve));
        expect(store.isHookSpoolEntryConsumed(`confirmed:${captureKey}`)).toBe(true);
        expect(await waitForCapture(captureKey)).toEqual({ status: 'settled' });
      } finally {
        session.abortController.abort();
        await messages.return(undefined);
      }
    });
  }

  it('does not confirm a summary when a valid reply stores only observations', async () => {
    const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
    const priorMode = mode.activeMode;
    const priorModeId = mode.activeModeId;
    const captureKey = basename(spool.enqueue('summarize', summary), '.json');
    await drainer.requestDrain();
    const session = manager.getSession(sessionDbId)!;
    session.lastGeneratorSource = 'summarize';
    session.memorySessionId = 'memory';
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory');
    const messages = manager.getMessageIterator(sessionDbId);
    try {
      mode.loadMode('code');
      await messages.next();
      const result = await processAgentResponse('<observation><type>discovery</type><title>Found a setting</title><narrative>A setting controls the hook.</narrative></observation>', session, dbManager, manager, undefined, 0, null, 'SDK');
      expect(result?.observationIds).toHaveLength(1);
      expect(result?.summaryId).toBeNull();
      await new Promise(resolve => setImmediate(resolve));
      expect(store.isHookSpoolEntryConsumed(`confirmed:${captureKey}`)).toBe(false);
    } finally {
      mode.activeMode = priorMode;
      mode.activeModeId = priorModeId;
      session.abortController.abort();
      await messages.return(undefined);
    }
  });

  it('keeps waiting when a transient observation failure holds the captured summary on disk', async () => {
    spool.enqueue('observation', { contentSessionId: 'session', platformSource: 'claude', toolName: 'Read', toolInput: {}, toolResponse: {} });
    const captureKey = basename(spool.enqueue('summarize', summary), '.json');
    rejectObservation = true;
    let answered = false;
    const response = waitForCapture(captureKey).then(result => { answered = true; return result; });
    await drainer.requestDrain();
    await new Promise(resolve => setImmediate(resolve));
    try {
      expect(spool.entries()).toHaveLength(2);
      expect(buffer.getPendingCount(sessionDbId)).toBe(0);
      expect(answered).toBe(false);
    } finally {
      rejectObservation = false;
      await drainer.requestDrain();
      confirmSummary();
      await response;
    }
    expect(await response).toEqual({ status: 'settled' });
  });

  it('reuses a confirmed Stop capture after its spool file has drained, including after a worker restart', async () => {
    const captureKey = basename(spool.enqueue('summarize', summary), '.json');
    await drainer.requestDrain();
    confirmSummary();
    await new Promise(resolve => setImmediate(resolve));
    expect(spool.entries()).toEqual([]);
    buffer.dispose(sessionDbId);
    drainer = new HookSpoolDrainer(spool);
    // Telemetry can change between hooks; the assistant turn is unchanged.
    const repeatedKey = basename(spool.enqueue('summarize', { ...summary, observedModel: 'claude-test' }), '.json');
    await drainer.requestDrain();
    expect(buffer.getPendingCount(sessionDbId)).toBe(0);
    expect(repeatedKey).toBe(captureKey);
    expect(await waitForCapture(repeatedKey)).toEqual({ status: 'settled' });

    spool.enqueue('summarize', { ...summary, turnId: 'assistant-2' });
    await drainer.requestDrain();
    expect(buffer.getPendingCount(sessionDbId)).toBe(1);
  });

  it('reuses a pending Stop capture and waits for its eventual storage', async () => {
    const captureKey = basename(spool.enqueue('summarize', summary), '.json');
    await drainer.requestDrain();
    spool.enqueue('summarize', summary);
    let answered = false;
    const response = waitForCapture(captureKey).then(result => { answered = true; return result; });
    await drainer.requestDrain();
    await new Promise(resolve => setImmediate(resolve));
    expect(buffer.getPendingCount(sessionDbId)).toBe(1);
    expect(answered).toBe(false);
    confirmSummary();
    expect(await response).toEqual({ status: 'settled' });
  });

  it('does not mistake an unconfirmed handoff lost during restart for storage', async () => {
    const captureKey = basename(spool.enqueue('summarize', summary), '.json');
    await drainer.requestDrain();
    buffer.dispose(sessionDbId);
    drainer = new HookSpoolDrainer(spool);
    let now = Date.now();
    const clock = spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const response = waitForCapture(captureKey);
      await drainer.requestDrain();
      now += 90_000;
      expect(await response).toEqual({ status: 'timeout' });
      expect(buffer.getPendingCount(sessionDbId)).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });
});
