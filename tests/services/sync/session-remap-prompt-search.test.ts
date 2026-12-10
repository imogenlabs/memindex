import { expect, it, spyOn } from 'bun:test';
import { setImmediate } from 'node:timers/promises';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SyncApply, type SyncOp } from '../../../src/services/sync/SyncApply.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';

it('refreshes indexed prompts through the canonical session when a session-only remap arrives', async () => {
  const store = new SessionStore(':memory:');
  const docs = new Map<string, Record<string, unknown>>();
  const transport = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
    callTool: async (tool: string, args: any) => {
      expect(store.db.inTransaction).toBe(false);
      if (tool === 'chroma_add_documents') {
        args.ids.forEach((id: string, i: number) => docs.set(id, { ...args.metadatas[i] }));
      }
      return {};
    },
  } as any);
  try {
    const chroma = new ChromaSync('memindex');
    const prompts: number[] = [];
    for (const [memoryId, platform] of [['selected', 'claude'], ['other', 'codex']]) {
      const sessionId = store.createSDKSession('shared-content-id', 'source', 'prompt', undefined, platform);
      store.ensureMemorySessionIdRegistered(sessionId, memoryId);
      const prompt = store.db.query(`INSERT INTO user_prompts
        (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
        VALUES (?, 'shared-content-id', 1, 'An indexed prompt', '2026-01-01', 1) RETURNING id`).get(sessionId) as { id: number };
      prompts.push(prompt.id);
      await chroma.syncUserPrompt(prompt.id, memoryId, 'source', 'An indexed prompt', 1, 1, platform);
    }
    ChromaSyncState.bump('destination', 'prompts', 10000);
    expect(ChromaSyncState.getPending('destination', 'prompts')).not.toContain(prompts[0]);
    const op: SyncOp = {
      seq: '1', kind: 'mutation', origin_device: 'another-device', origin_id: 'session-only-remap', rev: '1', server_ts: 1,
      body: JSON.stringify({ op: 'remap_project', where: { project: 'source', memory_session_id: 'selected' }, fields: { project: 'destination' } }),
    };
    const apply = new SyncApply(store.db, { deviceId: 'this-device', chromaSync: chroma });
    expect(apply.applyOps([op]).applied).toBe(1);
    for (let i = 0; i < 20; i++) await setImmediate();
    expect(store.db.query("SELECT project FROM sdk_sessions WHERE memory_session_id = 'selected'").get()).toEqual({ project: 'destination' });
    expect(docs.get(`prompt_${prompts[0]}`)?.project).toBe('destination');
    expect(docs.get(`prompt_${prompts[1]}`)?.project).toBe('source');
    expect(docs.get(`prompt_${prompts[0]}`)?.platform_source).toBe('claude');
  } finally {
    transport.mockRestore();
    store.close();
  }
});
