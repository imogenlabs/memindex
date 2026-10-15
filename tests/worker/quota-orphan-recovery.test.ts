import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { createToolUsesSchema, ensureToolUseDispositionColumns, type ToolUseRow } from '../../src/services/sqlite/tool-uses.js';
import { SessionManager, type TransportResumeClock } from '../../src/services/worker/SessionManager.js';
import { PaidSendBudget } from '../../src/services/worker/paid-send-budget.js';
import { PaidSendBudget } from '../../src/services/worker/paid-send-budget.js';
import { isToolUseExcludedNow } from '../../src/services/worker/http/shared.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { handleGeneratorExit } from '../../src/services/worker/session/GeneratorExitHandler.js';
import { replayPendingToolUses } from '../../src/services/worker/ToolUseReplay.js';

/**
 * #4580 / AMEM-35, AMEM-41: the message buffer is RAM only, so a restart during
 * a provider cooldown dropped what was queued. Every tool use now has a durable
 * disposition (pending / sent / parked / done) and the startup replay re-feeds
 * exactly the ones never sent. A "restart" here is a new SessionManager over the
 * same database: the buffer is gone, the rows are not.
 */

const noTimers: TransportResumeClock = {
  setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
  clearTimeout: () => {},
};

const stores: SessionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function boot() {
  const store = new SessionStore(':memory:');
  stores.push(store);
  const db = {
    getSessionStore: () => store,
    getSessionById: (id: number) => store.getSessionById(id),
  } as never;
  const sessionDbId = store.createSDKSession('content-session-1', 'proj', 'do the thing');
  return { store, db, sessionDbId, manager: new SessionManager(db, noTimers) };
}

/** What ingestObservation does: the durable row first, then the buffer. */
function ingest(store: SessionStore, manager: SessionManager, sessionDbId: number, toolUseId: string): void {
  store.upsertToolUse({
    toolUseId, contentSessionId: 'content-session-1', sessionDbId, project: 'proj', toolName: 'Read',
    toolInput: '{"file":"a"}', toolResponse: '"ok"', cwd: '/tmp/p', promptNumber: 1,
  });
  manager.queueObservation(sessionDbId, {
    tool_name: 'Read', tool_input: '{"file":"a"}', tool_response: '"ok"', prompt_number: 1, cwd: '/tmp/p', toolUseId,
  });
}

function dispositionOf(store: SessionStore, toolUseId: string): string | null {
  const row = store.db.prepare('SELECT disposition FROM tool_uses WHERE tool_use_id = ?').get(toolUseId) as { disposition: string | null };
  return row.disposition;
}

/** The restart: a fresh manager (empty buffer) over the same rows, then the startup replay. */
async function restartAndReplay(
  store: SessionStore,
  db: never,
  manager: SessionManager = new SessionManager(db, noTimers),
  isExcluded: (row: ToolUseRow) => boolean = () => false,
) {
  const started: Array<[number, string]> = [];
  const result = await replayPendingToolUses(
    {
      store,
      sessionManager: manager,
      isExcluded,
      markExcluded: (contentSessionId, toolUseIds) => {
        store.setToolUseDisposition({ contentSessionId, toolUseIds, to: 'done', from: ['pending'] });
      },
      ensureGeneratorRunning: (id, source) => { started.push([id, source]); },
    },
    'startup',
  );
  return { manager, started, result };
}

function sessionOf(manager: SessionManager, sessionDbId: number) {
  return (manager as unknown as { sessions: Map<number, { paidSendBudget?: PaidSendBudget }> }).sessions.get(sessionDbId)!;
}

function queuedToolUseIds(manager: SessionManager, sessionDbId: number): string[] {
  const buffer = manager.getMessageBuffer();
  const ids: number[] = [];
  // Ids are dense from 1 in a fresh buffer; ask for a generous range.
  for (let id = 1; id <= 20; id++) ids.push(id);
  return buffer.getMessagesByIds(sessionDbId, ids).map(message => message.toolUseId!).filter(Boolean);
}

describe('AMEM-35: a restart during a provider cooldown does not lose queued observations', () => {
  it('tool uses queued but never sent are replayed after the restart, once', async () => {
    const { store, db, sessionDbId, manager } = boot();
    for (const id of ['t1', 't2', 't3']) ingest(store, manager, sessionDbId, id);
    expect(['t1', 't2', 't3'].map(id => dispositionOf(store, id))).toEqual(['pending', 'pending', 'pending']);

    const { manager: restarted, started, result } = await restartAndReplay(store, db);
    expect(result).toEqual({ replayedSessions: 1, replayedToolUses: 3 });
    expect(queuedToolUseIds(restarted, sessionDbId)).toEqual(['t1', 't2', 't3']);
    expect(started).toEqual([[sessionDbId, 'tool-use-replay:startup']]);

    // A second round into the same buffer queues nothing more: the buffer knows these tool uses.
    const again = await restartAndReplay(store, db, restarted);
    expect(again.result.replayedToolUses).toBe(0);
    expect(restarted.getMessageBuffer().getPendingCount(sessionDbId)).toBe(3);

    // The observer works through them and confirms: another restart replays nothing.
    for (let i = 0; i < 3; i++) restarted.claimNextObservation(sessionDbId, () => true);
    expect(['t1', 't2', 't3'].map(id => dispositionOf(store, id))).toEqual(['sent', 'sent', 'sent']);
    await restarted.confirmClaimedMessages(sessionDbId);
    expect(['t1', 't2', 't3'].map(id => dispositionOf(store, id))).toEqual(['done', 'done', 'done']);

    const afterConsume = await restartAndReplay(store, db);
    expect(afterConsume.result.replayedToolUses).toBe(0);
    expect(afterConsume.manager.getMessageBuffer().getPendingCount(sessionDbId)).toBe(0);
  });

  it('a send the provider refused before doing any work goes back to pending and is replayed', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    const claimed = manager.claimNextObservation(sessionDbId, () => true)!;
    expect(dispositionOf(store, 't1')).toBe('sent');

    // A provider that counts its sends made none (a quota refusal), then the generator released the claim.
    sessionOf(manager, sessionDbId).paidSendBudget = new PaidSendBudget(claimed._persistentId);
    await manager.resetProcessingToPending(sessionDbId);
    expect(dispositionOf(store, 't1')).toBe('pending');

    const { result } = await restartAndReplay(store, db);
    expect(result.replayedToolUses).toBe(1);
  });

  it('a recycle before the request went out restores pending, with no send count at all', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    manager.claimNextObservation(sessionDbId, () => true);
    expect(dispositionOf(store, 't1')).toBe('sent');

    await manager.resetProcessingToPending(sessionDbId, { nothingReachedTheModel: true });
    expect(dispositionOf(store, 't1')).toBe('pending');
    expect((await restartAndReplay(store, db)).result.replayedToolUses).toBe(1);
  });

  it('a released claim with no send count (the Claude feed) stays sent: it may have reached the model', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    manager.claimNextObservation(sessionDbId, () => true);
    await manager.resetProcessingToPending(sessionDbId);
    expect(dispositionOf(store, 't1')).toBe('sent');
    expect((await restartAndReplay(store, db)).result.replayedToolUses).toBe(0);
  });

  it('replays every session that has queued work, not only a first page, with the original capture times', async () => {
    const { store, db, manager } = boot();
    const ids: number[] = [];
    for (let i = 0; i < 7; i++) {
      const sessionDbId = store.createSDKSession(`many-${i}`, 'proj', 'p');
      ids.push(sessionDbId);
      store.upsertToolUse({
        toolUseId: `m${i}`, contentSessionId: `many-${i}`, sessionDbId, project: 'proj', toolName: 'Read',
        createdAtEpoch: 1_000 + i,
      });
      manager.queueObservation(sessionDbId, { tool_name: 'Read', tool_input: '{}', tool_response: '{}', prompt_number: 1, toolUseId: `m${i}` });
    }
    const { result, manager: restarted } = await restartAndReplay(store, db);
    expect(result).toEqual({ replayedSessions: 7, replayedToolUses: 7 });
    // Each session has its own message, dated when the tool ran, not at the restart.
    ids.forEach((sessionDbId, i) => {
      const messages = restarted.getMessageBuffer().getMessagesByIds(sessionDbId, [1, 2, 3, 4, 5, 6, 7]);
      expect(messages).toHaveLength(1);
      expect(messages[0]!.toolUseId).toBe(`m${i}`);
      expect(messages[0]!._originalTimestamp).toBe(1_000 + i);
    });
  });

  it('older pending work is replayed even when a new hook already reached the same session', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 'old1');
    ingest(store, manager, sessionDbId, 'old2');

    // Restart; the hook spool drain ingests a fresh event for the session before the replay runs.
    const restarted = new SessionManager(db, noTimers);
    ingest(store, restarted, sessionDbId, 'fresh');

    const { result } = await restartAndReplay(store, db, restarted);
    expect(result.replayedToolUses).toBe(2);
    expect(queuedToolUseIds(restarted, sessionDbId).sort()).toEqual(['fresh', 'old1', 'old2']);
  });

  it('work for a project or tool the settings now exclude is not sent, and is not asked about again', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    ingest(store, manager, sessionDbId, 't2');

    const excludeAll = (row: ToolUseRow) => row.cwd === '/tmp/p';
    const first = await restartAndReplay(store, db, undefined, excludeAll);
    expect(first.result.replayedToolUses).toBe(0);
    expect(first.manager.getMessageBuffer().getPendingCount(sessionDbId)).toBe(0);
    expect(['t1', 't2'].map(id => dispositionOf(store, id))).toEqual(['done', 'done']);
  });

  it('applies today\'s exclusion settings to a stored tool use: project, tool, subagent and Bash pattern', () => {
    const settings = (over: Record<string, string>) => ({ ...SettingsDefaultsManager.getAllDefaults(), ...over });
    const row = { tool_name: 'Read', tool_input: '{}', cwd: '/work/secret/app', agent_id: null, agent_type: null };
    expect(isToolUseExcludedNow(row, settings({}))).toBe(false);
    expect(isToolUseExcludedNow(row, settings({ MEMINDEX_EXCLUDED_PROJECTS: '/work/secret/**' }))).toBe(true);
    expect(isToolUseExcludedNow(row, settings({ MEMINDEX_SKIP_TOOLS: 'Read' }))).toBe(true);
    expect(isToolUseExcludedNow({ ...row, agent_id: 'sub-1', agent_type: 'Explore' }, settings({ MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS: 'true' }))).toBe(true);
    const bash = { ...row, tool_name: 'Bash', tool_input: JSON.stringify({ command: 'echo hunter2 | pbcopy' }) };
    expect(isToolUseExcludedNow(bash, settings({ MEMINDEX_SKIP_BASH_PATTERNS: 'hunter2' }))).toBe(true);
    expect(isToolUseExcludedNow(bash, settings({ MEMINDEX_SKIP_BASH_PATTERNS: 'nomatch' }))).toBe(false);
  });

  it('refuses to send a message whose sent state cannot be written, and keeps it pending', async () => {
    const { store, sessionDbId } = boot();
    let failing = false;
    const realSet = store.setToolUseDisposition.bind(store);
    const flaky = {
      getSessionStore: () => ({
        ...Object.fromEntries(['getSessionById', 'getPromptNumberFromUserPrompts', 'getLatestPromptTextFromUserPrompts']
          .map(name => [name, (...args: unknown[]) => (store as never as Record<string, (...a: unknown[]) => unknown>)[name]!(...args)])),
        setToolUseDisposition: (params: Parameters<typeof realSet>[0]) => {
          if (failing && params.to === 'sent') throw new Error('database is locked');
          return realSet(params);
        },
      }),
      getSessionById: (id: number) => store.getSessionById(id),
    } as never;
    const manager = new SessionManager(flaky, noTimers);
    ingest(store, manager, sessionDbId, 't1');

    failing = true;
    expect(manager.claimNextObservation(sessionDbId, () => true)).toBeNull();
    expect(dispositionOf(store, 't1')).toBe('pending');
    expect(manager.getClaimedMessages(sessionDbId)).toHaveLength(0);

    // The iterator ends its pass the same way instead of yielding the message,
    // and pauses the session so the exit keeps it and its buffer.
    const yielded: unknown[] = [];
    for await (const message of manager.getMessageIterator(sessionDbId)) yielded.push(message);
    expect(yielded).toHaveLength(0);
    expect(manager.getMessageBuffer().getPendingCount(sessionDbId)).toBe(1);
    const session = manager.getSession(sessionDbId)!;
    expect(session.abortController.signal.aborted).toBe(true);
    const finalizeSession = async () => { throw new Error('the session must not be finalized'); };
    const resumed: number[] = [];
    (manager as unknown as { scheduleTransportResume: (id: number) => void }).scheduleTransportResume = id => { resumed.push(id); };
    await handleGeneratorExit(session, session.abortReason, {
      sessionManager: manager,
      completionHandler: { finalizeSession } as never,
    });
    expect(manager.getMessageBuffer().getPendingCount(sessionDbId)).toBe(1);
    expect(resumed).toEqual([sessionDbId]);

    // Once the write works again the same message is claimed and recorded as sent.
    failing = false;
    manager.getSession(sessionDbId)!.abortController = new AbortController(); // the next generator's
    expect(manager.claimNextObservation(sessionDbId, () => true)).not.toBeNull();
    expect(dispositionOf(store, 't1')).toBe('sent');
  });

  it('rows written before the disposition existed, and rows never queued, are not replayed', async () => {
    const { store, db, sessionDbId } = boot();
    // An explicit memory write: ingest records the row and never observes it.
    store.upsertToolUse({ toolUseId: 'legacy', contentSessionId: 'content-session-1', sessionDbId, project: 'proj', toolName: 'save_memory' });
    expect(dispositionOf(store, 'legacy')).toBeNull();
    expect((await restartAndReplay(store, db)).result.replayedToolUses).toBe(0);
  });

  it('adds the disposition column to an existing tool_uses table without touching its rows', () => {
    const old = new Database(':memory:');
    createToolUsesSchema(old);
    old.run(`INSERT INTO tool_uses (tool_use_id, content_session_id, project, tool_name, created_at, created_at_epoch)
             VALUES ('old', 'c', 'p', 'Read', 'x', 1)`);
    ensureToolUseDispositionColumns(old);
    ensureToolUseDispositionColumns(old); // idempotent
    expect(old.prepare('SELECT disposition FROM tool_uses').get()).toEqual({ disposition: null });
    old.close();
  });
});

describe('AMEM-41: recovery never re-sends work that was parked, sent or consumed', () => {
  function parkBatch(manager: SessionManager, sessionDbId: number, toolUseCount: number) {
    const session = (manager as unknown as { sessions: Map<number, { claimedMessageIds: number[]; paidSendBudget?: PaidSendBudget }> })
      .sessions.get(sessionDbId)!;
    const claimed: number[] = [];
    for (let i = 0; i < toolUseCount; i++) claimed.push(manager.claimNextObservation(sessionDbId, () => true)!._persistentId);
    const budget = new PaidSendBudget(claimed[0]!, 1);
    for (const id of claimed) budget.batchMessageIds.add(id);
    budget.recordPaidSend();
    session.paidSendBudget = budget;
    return manager.parkBatchOnSpentPaidSendBudget(session as never);
  }

  it('a parked batch is not re-fed by the restart replay', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    ingest(store, manager, sessionDbId, 't2');
    expect(parkBatch(manager, sessionDbId, 2)).toHaveLength(2);
    expect(['t1', 't2'].map(id => dispositionOf(store, id))).toEqual(['parked', 'parked']);

    // The old shape: neither row ever linked to an observation.
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM tool_uses WHERE observation_id IS NULL').get()).toEqual({ n: 2 });

    const { result, manager: restarted } = await restartAndReplay(store, db);
    expect(result.replayedToolUses).toBe(0);
    expect(restarted.getMessageBuffer().getPendingCount(sessionDbId)).toBe(0);
  });

  it('only an operator resend returns a parked batch to the queue, and that survives a restart', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    parkBatch(manager, sessionDbId, 1);
    manager.setGeneratorStarter(() => {});
    expect(manager.resendParkedBatch(sessionDbId)).toHaveLength(1);
    expect(dispositionOf(store, 't1')).toBe('pending');

    expect((await restartAndReplay(store, db)).result.replayedToolUses).toBe(1);
  });

  it('a batch that made a paid send and was never confirmed is not re-sent after a restart', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    const claimed = manager.claimNextObservation(sessionDbId, () => true)!;
    const session = (manager as unknown as { sessions: Map<number, { paidSendBudget?: PaidSendBudget }> }).sessions.get(sessionDbId)!;
    session.paidSendBudget = new PaidSendBudget(claimed._persistentId);
    session.paidSendBudget.recordPaidSend(); // an ambiguous failure: it may have been billed

    await manager.resetProcessingToPending(sessionDbId); // the generator died and released its claim
    expect(dispositionOf(store, 't1')).toBe('sent');

    expect((await restartAndReplay(store, db)).result.replayedToolUses).toBe(0);
  });

  it('a consumed batch stays done when its row is written again, and is not replayed without an observation', async () => {
    const { store, db, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    manager.claimNextObservation(sessionDbId, () => true);
    await manager.confirmClaimedMessages(sessionDbId); // the observer stored nothing for it
    expect(dispositionOf(store, 't1')).toBe('done');

    // A hook retry or transcript re-scan upserts the same row again.
    store.upsertToolUse({ toolUseId: 't1', contentSessionId: 'content-session-1', sessionDbId, project: 'proj', toolName: 'Read', toolResponse: '"ok again"' });
    expect(dispositionOf(store, 't1')).toBe('done');
    expect(store.db.prepare('SELECT observation_id FROM tool_uses WHERE tool_use_id = ?').get('t1')).toEqual({ observation_id: null });

    expect((await restartAndReplay(store, db)).result.replayedToolUses).toBe(0);
  });

  it('nothing moves a done row, even when a caller lists done among the dispositions to leave', () => {
    const { store, sessionDbId, manager } = boot();
    ingest(store, manager, sessionDbId, 't1');
    store.setToolUseDisposition({ contentSessionId: 'content-session-1', toolUseIds: ['t1'], to: 'done', from: ['pending'] });
    const moved = store.setToolUseDisposition({
      contentSessionId: 'content-session-1', toolUseIds: ['t1'], to: 'pending', from: ['done', 'pending', 'sent', 'parked', null],
    });
    expect(moved).toBe(0);
    expect(dispositionOf(store, 't1')).toBe('done');
  });
});
