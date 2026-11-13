import { expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { logger } from '../../src/utils/logger.js';

it('retires pending and parked tool uses durably when an exhausted stall discards its buffer', () => {
  const store = new SessionStore(new Database(':memory:'));
  try {
    const sessionId = store.createSDKSession('discard-content', 'project', 'prompt');
    const manager = new SessionManager({ getSessionById: (id: number) => store.getSessionById(id), getSessionStore: () => store } as any);
    const session = manager.initializeSession(sessionId, 'prompt', 1);
    const buffer = manager.getMessageBuffer();
    for (const toolUseId of ['pending-tool', 'parked-tool']) {
      store.upsertToolUse({ contentSessionId: 'discard-content', sessionDbId: sessionId, project: 'project', toolName: 'Read', toolUseId });
    }
    store.setToolUseDisposition({ contentSessionId: 'discard-content', toolUseIds: ['pending-tool'], to: 'pending', from: [null] });
    store.setToolUseDisposition({ contentSessionId: 'discard-content', toolUseIds: ['parked-tool'], to: 'parked', from: [null] });
    const claimed = buffer.enqueue(sessionId, { type: 'observation', tool_name: 'Read', toolUseId: 'pending-tool' });
    const parked = buffer.enqueue(sessionId, { type: 'observation', tool_name: 'Read', toolUseId: 'parked-tool' });
    buffer.park(sessionId, [parked], 'spent-budget');
    const summary = buffer.enqueue(sessionId, { type: 'summarize' });
    session.claimedMessageIds = [claimed];
    session.earliestPendingTimestamp = 123;
    expect(manager.discardBufferedWork(sessionId)).toBe(3);
    expect(store.queryToolUses({ contentSessionId: 'discard-content' }).map(row => row.disposition)).toEqual(['done', 'done']);
    expect(store.findSessionsWithPendingToolUses(10)).toEqual([]);
    expect(buffer.getMessagesByIds(sessionId, [claimed, parked, summary])).toEqual([]);
    expect(buffer.enqueue(sessionId, { type: 'observation', toolUseId: 'pending-tool' })).toBe(0);
    expect(session.claimedMessageIds).toEqual([]);
    expect(session.earliestPendingTimestamp).toBeNull();
  } finally { store.close(); }
});

it('keeps an exhausted batch visible without automatic retries when terminal disposition cannot be written', () => {
  const store = new SessionStore(new Database(':memory:'));
  const warning = spyOn(logger, 'warn').mockImplementation(() => {});
  try {
    const sessionId = store.createSDKSession('refused-discard', 'project', 'prompt');
    const manager = new SessionManager({ getSessionById: (id: number) => store.getSessionById(id), getSessionStore: () => store } as any);
    const session = manager.initializeSession(sessionId, 'prompt', 1);
    session.pausedReason = 'transport';
    session.stallResumesExhaustedAt = 123;
    store.upsertToolUse({ contentSessionId: 'refused-discard', sessionDbId: sessionId, project: 'project', toolName: 'Read', toolUseId: 'held-tool' });
    store.setToolUseDisposition({ contentSessionId: 'refused-discard', toolUseIds: ['held-tool'], to: 'pending', from: [null] });
    const buffer = manager.getMessageBuffer();
    buffer.enqueue(sessionId, { type: 'observation', toolUseId: 'held-tool' });
    store.db.run("CREATE TRIGGER refuse_terminal BEFORE UPDATE OF disposition ON tool_uses WHEN NEW.disposition = 'done' BEGIN SELECT RAISE(ABORT, 'synthetic terminal refusal'); END");
    expect(manager.discardBufferedWork(sessionId)).toBe(0);
    expect(warning.mock.calls.find(([, message]) => message === 'Could not record tool use disposition')?.[3]?.message)
      .toContain('synthetic terminal refusal');
    expect(buffer.getPendingCount(sessionId)).toBe(1);
    expect(store.queryToolUses({ contentSessionId: 'refused-discard' })[0].disposition).toBe('pending');
    expect(manager.getAbandonedStallSessions()).toEqual([{ sessionDbId: sessionId, pendingCount: 1 }]);
    expect(manager.getResumableSessionIds()).toEqual([]);
    store.db.run('DROP TRIGGER refuse_terminal');
    expect(manager.discardBufferedWork(sessionId)).toBe(1);
    expect(buffer.getPendingCount(sessionId)).toBe(0);
  } finally { warning.mockRestore(); store.close(); }
});
