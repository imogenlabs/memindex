import { expect, it, spyOn } from 'bun:test';
import { setImmediate } from 'node:timers/promises';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SyncApply, type SyncOp } from '../../../src/services/sync/SyncApply.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';

it('retains a remapped prompt below the watermark after a collection transport error, then clears it on retry', async () => {
  const store = new SessionStore(':memory:');
  const docs = new Map<string, Record<string, unknown>>();
  let unavailable = false;
  let failed = false;
  const transport = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
    callTool: async (tool: string, args: any) => {
      if (unavailable) {
        failed = true;
        throw new Error('collection transport retry failed');
      }
      if (tool === 'chroma_add_documents') {
        args.ids.forEach((id: string, i: number) => docs.set(id, { ...args.metadatas[i] }));
      }
      return {};
    },
  } as any);
  try {
    const sessionId = store.createSDKSession('refresh-content', 'refresh-source', 'prompt');
    store.ensureMemorySessionIdRegistered(sessionId, 'refresh-session');
    const { id } = store.db.query(`INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (?, 'refresh-content', 1, 'Indexed prompt', '2026-01-01', 1) RETURNING id`).get(sessionId) as { id: number };
    await new ChromaSync('memindex').syncUserPrompt(id, 'refresh-session', 'refresh-source', 'Indexed prompt', 1, 1);
    ChromaSyncState.bump('refresh-destination', 'prompts', id + 100);
    unavailable = true;
    const op: SyncOp = {
      seq: '1', kind: 'mutation', origin_device: 'remote', origin_id: 'refresh-remap', rev: '1', server_ts: 1,
      body: JSON.stringify({ op: 'remap_project', where: { project: 'refresh-source', memory_session_id: 'refresh-session' }, fields: { project: 'refresh-destination' } }),
    };
    expect(new SyncApply(store.db, { deviceId: 'local', chromaSync: new ChromaSync('memindex') }).applyOps([op]).applied).toBe(1);
    for (let i = 0; i < 20; i++) await setImmediate();
    expect(failed).toBe(true);
    expect(docs.get(`prompt_${id}`)?.project).toBe('refresh-source');
    expect(store.db.query('SELECT project FROM sdk_sessions WHERE id = ?').get(sessionId)).toEqual({ project: 'refresh-destination' });
    ChromaSyncState.resetCacheForTests();
    expect(ChromaSyncState.getPending('refresh-destination', 'prompts')).toContain(id);
    unavailable = false;
    await new ChromaSync('memindex').syncUserPrompt(id, 'refresh-session', 'refresh-destination', 'Indexed prompt', 1, 1);
    ChromaSyncState.flush();
    ChromaSyncState.resetCacheForTests();
    expect(ChromaSyncState.getPending('refresh-destination', 'prompts')).not.toContain(id);
    expect(docs.get(`prompt_${id}`)?.project).toBe('refresh-destination');
  } finally {
    transport.mockRestore();
    store.close();
  }
});
