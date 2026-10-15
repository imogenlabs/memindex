import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { createToolUsesSchema, ensureToolUseDispositionColumns } from '../../src/services/sqlite/tool-uses.js';
import { SessionManager, type TransportResumeClock } from '../../src/services/worker/SessionManager.js';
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
async function restartAndReplay(store: SessionStore, db: never) {
  const manager = new SessionManager(db, noTimers);
  const started: Array<[number, string]> = [];
  const result = await replayPendingToolUses(
    { store, sessionManager: manager, ensureGeneratorRunning: (id, source) => { started.push([id, source]); } },
    'startup',
  );
  return { manager, started, result };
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

    // A second round while the replayed session is live queues nothing more.
    const again = await replayPendingToolUses(
      { store, sessionManager: restarted, ensureGeneratorRunning: () => {} }, 'startup',
    );
    expect(again.replayedToolUses).toBe(0);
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
    manager.claimNextObservation(sessionDbId, () => true);
    expect(dispositionOf(store, 't1')).toBe('sent');

    // A quota refusal records no paid send; the generator resets the claim.
    await manager.resetProcessingToPending(sessionDbId);
    expect(dispositionOf(store, 't1')).toBe('pending');

    const { result } = await restartAndReplay(store, db);
    expect(result.replayedToolUses).toBe(1);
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
