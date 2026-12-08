import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionRoutes } from '../../../../src/services/worker/http/routes/SessionRoutes.js';
import { SessionManager } from '../../../../src/services/worker/SessionManager.js';
import { ingestObservation, ingestSummarize, setIngestContext } from '../../../../src/services/worker/http/shared.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';

async function createFixture(contentSessionId: string) {
  const dir = mkdtempSync(join(tmpdir(), 'memindex-private-anchor-'));
  const store = new SessionStore(join(dir, 'sessions.sqlite'), { syncOpsEnabled: false });
  const dbManager = {
    getSessionStore: () => store,
    getSessionById: (id: number) => {
      const row = store.getSessionById(id);
      if (!row) throw new Error('Fixture session missing');
      return row;
    },
    getCloudSync: () => undefined,
    getChromaSync: () => undefined,
  };
  const manager = new SessionManager(dbManager as any);
  const broadcaster = {
    broadcastNewPrompt() {},
    broadcastSessionStarted() {},
    broadcastObservationQueued() {},
    broadcastSummarizeQueued() {},
  };
  const routes = new SessionRoutes(
    manager,
    dbManager as any,
    {} as any,
    {} as any,
    {} as any,
    broadcaster as any,
    {} as any,
    {} as any,
  );
  routes.ensureGeneratorRunning = async () => {};
  const ingestDeps = {
    sessionManager: manager,
    dbManager: dbManager as any,
    eventBroadcaster: broadcaster as any,
    ensureGeneratorRunning: (id: number, source: string) => routes.ensureGeneratorRunning(id, source as any),
  };
  setIngestContext(ingestDeps);

  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address() as { port: number };

  const post = async (route: string, body: object) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/sessions/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
  };

  const init = (overrides: Record<string, unknown>) => post('init', {
    contentSessionId,
    project: 'fixture',
    platformSource: 'hermes',
    ...overrides,
  });

  const observe = (toolUseId: string, enqueuedAtEpochMs?: number) => ingestObservation({
    contentSessionId,
    platformSource: 'hermes',
    toolName: 'Read',
    toolInput: { file_path: join(dir, 'secret.txt') },
    toolResponse: 'sensitive payload',
    cwd: dir,
    toolUseId,
    enqueuedAtEpochMs,
  }, ingestDeps);

  const summarize = (lastAssistantMessage: string, enqueuedAtEpochMs?: number) => ingestSummarize({
    contentSessionId,
    platformSource: 'hermes',
    lastAssistantMessage,
    cwd: dir,
    enqueuedAtEpochMs,
  }, ingestDeps);

  return {
    dir,
    store,
    init,
    observe,
    summarize,
    post,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      store.close();
      removeTree(dir, tmpdir());
    },
  };
}

describe('private prompt turn anchors', () => {
  it('suppresses tool uses during a fully-private turn without writing to user_prompts', async () => {
    const fixture = await createFixture('anchor-basic');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { store, init, observe } = fixture;
      const first = await init({ prompt: 'public turn one' });
      expect(first.body).toMatchObject({ skipped: false, promptNumber: 1 });

      clock.mockReturnValue(at + 10);
      const priv = await init({ prompt: '<private>secret ask</private>', eventOccurredAtEpochMs: at + 10 });
      expect(priv.body).toMatchObject({ skipped: true, reason: 'private', promptNumber: 2 });

      // user_prompts must stay clean: only the public prompt is stored.
      expect(store.db.query('SELECT COUNT(*) AS n FROM user_prompts').get()).toEqual({ n: 1 });
      // getUserPrompt returns '' for an anchored private turn, null for an unrecorded turn.
      expect(store.getUserPrompt('anchor-basic', 2, first.body.sessionDbId)).toBe('');
      expect(store.getUserPrompt('anchor-basic', 99, first.body.sessionDbId)).toBeNull();

      // A tool use during the private turn resolves to anchor 2 and is suppressed.
      clock.mockReturnValue(at + 20);
      const during = await observe('tool-during-private', at + 20);
      expect(during).toMatchObject({ ok: true, status: 'skipped', reason: 'private' });

      // A retry of the private hook with the same timestamp reuses anchor 2.
      const privRetry = await init({ prompt: '<private>secret ask</private>', eventOccurredAtEpochMs: at + 10 });
      expect(privRetry.body).toMatchObject({ skipped: true, reason: 'private', promptNumber: 2 });

      // The next public turn is numbered after the private anchor.
      clock.mockReturnValue(at + 30);
      const third = await init({ prompt: 'public turn three' });
      expect(third.body).toMatchObject({ skipped: false, promptNumber: 3 });

      // Deleting the session cascades and removes its private anchors.
      store.db.prepare('DELETE FROM sdk_sessions WHERE id = ?').run(first.body.sessionDbId);
      expect(store.db.query('SELECT COUNT(*) AS n FROM private_prompt_turns').get()).toEqual({ n: 0 });
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

  it('allows a newer same-text legacy re-ask after a private turn while keeping retries deduped', async () => {
    const fixture = await createFixture('anchor-reask');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { store, init, observe } = fixture;
      await init({ prompt: 'repeat me', eventOccurredAtEpochMs: at });
      clock.mockReturnValue(at + 10);
      await init({ prompt: '<private>turn two</private>', eventOccurredAtEpochMs: at + 10 });

      clock.mockReturnValue(at + 20);
      const reask = await init({ prompt: 'repeat me', eventOccurredAtEpochMs: at + 20 });
      expect(reask.body).toMatchObject({ skipped: false, promptNumber: 3 });

      clock.mockReturnValue(at + 30);
      const during = await observe('after-reask', at + 30);
      expect(during).toMatchObject({ ok: true, sessionDbId: expect.any(Number) });
      expect('status' in during).toBe(false);

      // Stale timestamp retry and untimed re-ask stay deduped.
      clock.mockReturnValue(at + 50);
      const stale = await init({ prompt: 'repeat me', eventOccurredAtEpochMs: at + 20 });
      expect(stale.body).toMatchObject({ skipped: true, reason: 'duplicate' });
      const untimed = await init({ prompt: 'repeat me' });
      expect(untimed.body).toMatchObject({ skipped: true, reason: 'duplicate' });
      expect(store.db.query('SELECT COUNT(*) AS n FROM user_prompts').get()).toEqual({ n: 2 });
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

  it('drops a timed summary of a private turn while keeping an untimed summary on the last recorded turn', async () => {
    const fixture = await createFixture('anchor-summary');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { init, summarize } = fixture;
      await init({ prompt: 'summarize me' });
      clock.mockReturnValue(at + 10);
      const priv = await init({ prompt: '<private>summarize nothing</private>', eventOccurredAtEpochMs: at + 10 });
      expect(priv.body.promptNumber).toBe(2);

      clock.mockReturnValue(at + 20);
      const during = await summarize('the private reply', at + 15);
      expect(during).toMatchObject({ status: 'skipped', reason: 'private' });

      const untimed = await summarize('the first reply');
      expect(untimed.status).not.toBe('skipped');
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });
});
