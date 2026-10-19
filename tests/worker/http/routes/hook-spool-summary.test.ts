import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionMessageBuffer } from '../../../../src/services/worker/SessionMessageBuffer.js';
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

beforeEach(() => {
  store = new SessionStore(new Database(':memory:'));
  buffer = new SessionMessageBuffer();
  spool = new HookSpool(mkdtempSync(join(tmpdir(), 'precompact-handoff-')));
  drainer = new HookSpoolDrainer(spool);
  sessionDbId = store.createSDKSession('session', 'project', 'prompt', undefined, 'claude');
  rejectObservation = false;
  setIngestContext({
    dbManager: { getSessionStore: () => store } as any,
    sessionManager: {
      getSession: () => undefined,
      getMessageBuffer: () => buffer,
      queueObservation: () => { if (rejectObservation) throw new Error('transient ingest failure'); },
      queueSummarize: (id: number, text: string) => buffer.enqueue(id, { type: 'summarize', last_assistant_message: text }),
    } as any,
    eventBroadcaster: { broadcastObservationQueued() {}, broadcastSummarizeQueued() {} } as any,
    ensureGeneratorRunning: async () => {},
  });
});

afterEach(() => {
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
  buffer.confirm(message!._persistentId);
}

describe('PreCompact capture completion', () => {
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
