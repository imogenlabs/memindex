import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { MEDIA_PROMPT_PLACEHOLDER } from '../../../../src/services/sqlite/prompt-storage.js';
import { SessionRoutes } from '../../../../src/services/worker/http/routes/SessionRoutes.js';
import { SessionManager } from '../../../../src/services/worker/SessionManager.js';
import { ingestObservation, ingestSummarize, setIngestContext } from '../../../../src/services/worker/http/shared.js';
import { recordSessionPrompt, setSessionInitDependenciesForTesting } from '../../../../src/cli/handlers/session-init.js';
import type { SettingsDefaults } from '../../../../src/shared/SettingsDefaultsManager.js';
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
    manager,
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
  it.each([
    ['a system reminder', '<system-reminder>image attached</system-reminder>', MEDIA_PROMPT_PLACEHOLDER],
    ['injected context', '  <memindex-context>history</memindex-context>\n', MEDIA_PROMPT_PLACEHOLDER],
    ['several system blocks', '<system-reminder>one</system-reminder>\n<system-instruction>two</system-instruction>', MEDIA_PROMPT_PLACEHOLDER],
    ['an empty prompt', '', MEDIA_PROMPT_PLACEHOLDER],
    ['whitespace', '  \n\t ', MEDIA_PROMPT_PLACEHOLDER],
    ['partly private text', '<private>secret</private> visible text', 'visible text'],
  ])('records the prompt and allows tool uses and summaries for %s', async (_, prompt, expected) => {
    const fixture = await createFixture('public-turn');
    try {
      const { store, manager, init, observe, summarize } = fixture;
      const { body } = await init({ prompt });
      expect(body).toMatchObject({ skipped: false, promptNumber: 1 });
      expect(store.getSessionById(body.sessionDbId)?.user_prompt).toBe(expected);
      expect(store.getUserPrompt('public-turn', 1, body.sessionDbId)).toBe(expected);
      expect(manager.getSession(body.sessionDbId)?.userPrompt).toBe(expected);
      expect(store.hasPrivatePromptTurnAfter(body.sessionDbId, 0)).toBe(false);

      expect(await observe('public-tool')).toMatchObject({ ok: true, sessionDbId: body.sessionDbId });
      expect(store.db.query('SELECT tool_use_id, prompt_number FROM tool_uses').all())
        .toEqual([{ tool_use_id: 'public-tool', prompt_number: 1 }]);
      const summary = await summarize('Done.', Date.now());
      expect(summary).toEqual({ status: 'accepted' });
      expect(manager.getMessageBuffer().getMessagesByIds(body.sessionDbId, [1, 2])).toMatchObject([
        { type: 'observation', prompt_number: 1 },
        { type: 'summarize', prompt_number: 1 },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it('recognizes a native retry of a reminder-only turn sent without the reminder', async () => {
    const fixture = await createFixture('media-retry');
    try {
      const nativePromptId = 'image-1';
      const first = await fixture.init({ nativePromptId, prompt: '<system-reminder>image</system-reminder>' });
      expect(first.body).toMatchObject({ skipped: false, promptNumber: 1 });
      const retry = await fixture.init({ nativePromptId, prompt: '' });
      expect(retry.body).toMatchObject({ skipped: true, reason: 'duplicate', promptNumber: 1 });
    } finally {
      await fixture.close();
    }
  });

  it.each([
    '  <private>hidden work</private>\n',
    '<system-reminder>notice</system-reminder> <private>secret</private>',
    '<memindex-context>history</memindex-context><private note="hidden"></private>',
  ])('suppresses tool uses and saves only a private anchor for %s', async (prompt) => {
    const fixture = await createFixture('anchor-suppress');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { store, init, observe } = fixture;
      const publicOne = await init({ prompt: 'public turn one', eventOccurredAtEpochMs: at });
      expect(publicOne.body.skipped).toBe(false);

      clock.mockReturnValue(at + 10);
      const privateTurn = await init({ prompt, eventOccurredAtEpochMs: at + 10 });
      expect(privateTurn.body).toMatchObject({ skipped: true, reason: 'private', promptNumber: 2 });
      expect(store.db.query('SELECT COUNT(*) AS n FROM user_prompts WHERE session_db_id = ?').get(publicOne.body.sessionDbId))
        .toEqual({ n: 1 });

      clock.mockReturnValue(at + 15);
      const during = await observe('during-private', at + 15);
      expect(during).toMatchObject({ ok: true, status: 'skipped', reason: 'private' });
      expect(store.db.query('SELECT COUNT(*) AS n FROM tool_uses').get()).toEqual({ n: 0 });
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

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

  it('drops a timed private summary while allowing an explicitly timed earlier public summary', async () => {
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

      const earlier = await summarize('the first reply', at + 5);
      expect(earlier.status).toBe('accepted');
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });
});

describe('private boundary review regressions', () => {
  it('rejects the latest untimed private observation before storage', async () => {
    const fixture = await createFixture('untimed-private-reply');
    try {
      await fixture.init({ prompt: 'public question' });
      await fixture.init({ prompt: '<private>private question</private>' });
      expect(await fixture.observe('untimed-private-tool')).toMatchObject({ status: 'skipped', reason: 'private' });
      expect(fixture.store.db.query('SELECT COUNT(*) AS n FROM tool_uses').get()).toEqual({ n: 0 });
    } finally { await fixture.close(); }
  });

  // Held for the owner: skipping an untimed summary after a private turn changes the
  // existing cursor-prompt case in tests/worker/claude-queued-summary-origin.test.ts.
  it.todo('rejects the latest untimed private reply before queueing a summary');

  it('reuses a private native identity after a newer public turn, including after reopening storage', async () => {
    const fixture = await createFixture('native-private-retry');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      await fixture.init({ prompt: 'first public', nativePromptId: 'public-one' });
      clock.mockReturnValue(at + 10);
      const privateRequest = { prompt: '<private>hidden</private>', nativePromptId: 'private-one' };
      expect((await fixture.init(privateRequest)).body).toMatchObject({ reason: 'private', promptNumber: 2 });
      clock.mockReturnValue(at + 20);
      expect((await fixture.init({ prompt: 'next public', nativePromptId: 'public-two' })).body.promptNumber).toBe(3);
      clock.mockReturnValue(at + 30);
      expect((await fixture.init(privateRequest)).body).toMatchObject({ reason: 'private', promptNumber: 2 });
      const reopened = new SessionStore(join(fixture.dir, 'sessions.sqlite'), { syncOpsEnabled: false });
      try {
        const id = reopened.findSessionDbIdByContentSessionId('native-private-retry', 'hermes')!;
        expect(reopened.savePrivatePromptTurn('native-private-retry', id, undefined, 'private-one')).toBe(2);
        expect(reopened.getPromptNumberFromUserPrompts('native-private-retry', id)).toBe(3);
      } finally { reopened.close(); }
      expect(await fixture.observe('public-after-private-retry')).toMatchObject({ ok: true, sessionDbId: expect.any(Number) });
      expect(fixture.store.db.query('SELECT COUNT(*) AS n FROM private_prompt_turns').get()).toEqual({ n: 1 });
      expect(fixture.store.db.query('SELECT COUNT(*) AS n FROM user_prompts').get()).toEqual({ n: 2 });
    } finally { clock.mockRestore(); await fixture.close(); }
  });

  it('keeps distinct native private turns separate even with the same event time', async () => {
    const fixture = await createFixture('same-time-native-private');
    try {
      const at = Date.now();
      expect((await fixture.init({ prompt: '<private>one</private>', nativePromptId: 'one', eventOccurredAtEpochMs: at })).body.promptNumber).toBe(1);
      expect((await fixture.init({ prompt: '<private>two</private>', nativePromptId: 'two', eventOccurredAtEpochMs: at })).body.promptNumber).toBe(2);
      expect((await fixture.init({ prompt: '<private>one</private>', nativePromptId: 'one', eventOccurredAtEpochMs: at + 100 })).body.promptNumber).toBe(1);
    } finally { await fixture.close(); }
  });

  it('records public re-asks through the real CLI payload and preserves supplied hook times across retries', async () => {
    const fixture = await createFixture('cli-public-reask');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    const replies: any[] = [];
    const times: unknown[] = [];
    try {
      setSessionInitDependenciesForTesting({
        loadFromFileOnce: () => ({ MEMINDEX_SEMANTIC_INJECT: 'false' }) as unknown as SettingsDefaults,
        resolveRuntimeContext: () => ({ runtime: 'worker' }),
        shouldTrackProject: () => true,
        getSessionInitRequestTimeoutMs: () => 10_000,
        executeWithWorkerFallback: async (_endpoint, _method, payload) => {
          times.push((payload as any).eventOccurredAtEpochMs);
          const result = await fixture.post('init', payload!);
          replies.push(result.body);
          return result.body;
        },
        isWorkerFallback: () => false,
      });
      const input = { sessionId: 'cli-public-reask', cwd: fixture.dir, platform: 'hermes', prompt: 'repeat me' };
      await recordSessionPrompt(input);
      clock.mockReturnValue(at + 10);
      await recordSessionPrompt({ ...input, prompt: '<private>secret</private>' });
      clock.mockReturnValue(at + 20);
      await recordSessionPrompt(input);
      clock.mockReturnValue(at + 30);
      await recordSessionPrompt({ ...input, spoolAtEpochMs: at + 20 });
      expect(replies.map(reply => [reply.promptNumber, reply.reason])).toEqual([[1, undefined], [2, 'private'], [3, undefined], [3, 'duplicate']]);
      expect(times).toEqual([at, at + 10, at + 20, at + 20]);
      expect(await fixture.observe('cli-public-tool')).toMatchObject({ ok: true, sessionDbId: expect.any(Number) });
    } finally {
      setSessionInitDependenciesForTesting();
      clock.mockRestore();
      await fixture.close();
    }
  });
});

describe('the summarize route', () => {
  it('skips the reply to a wholly private prompt when the sender says when the turn ended', async () => {
    const fixture = await createFixture('route-private-reply');
    try {
      await fixture.init({ prompt: 'public ask' });
      await Bun.sleep(5);
      await fixture.init({ prompt: '<private>secret ask</private>' });
      await Bun.sleep(5);
      const body = { contentSessionId: 'route-private-reply', platformSource: 'hermes', last_assistant_message: 'secret reply', cwd: fixture.dir };
      const response = await fixture.post('summarize', { ...body, enqueuedAtEpochMs: Date.now() });
      expect(response.body).toEqual({ status: 'skipped', reason: 'private' });
    } finally { await fixture.close(); }
  });
});
