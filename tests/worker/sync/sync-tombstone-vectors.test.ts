import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SyncApply, type SyncOp } from '../../../src/services/sync/SyncApply.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

describe('remote tombstone vectors', () => {
  for (const kind of ['observation', 'summary', 'prompt'] as const) {
    it(`deletes ${kind} fragments after earlier vector writes finish`, async () => {
      const store = new SessionStore(':memory:');
      const events: string[] = [];
      let release!: () => void;
      const blocked = new Promise<void>(resolve => { release = resolve; });
      const chroma = {
        syncObservation: async () => { await blocked; events.push('write'); },
        syncSummary: async () => { await blocked; events.push('write'); },
        syncUserPrompt: async () => { await blocked; events.push('write'); },
        deleteDocuments: async (docType: string, id: number) => { events.push(`delete:${docType}:${id}`); },
      };
      const apply = new SyncApply(store.db, { deviceId: 'local', chromaSync: chroma });
      const now = Date.now();
      const op: SyncOp = {
        seq: '1', rev: '1', kind, origin_device: 'remote', origin_id: '123', server_ts: now,
        entity_id: `entity:${kind}`, entity_rev: '1', operation_sha256: 'first',
        body: JSON.stringify({ memory_session_id: 'memory', content_session_id: 'content', project: 'project',
          type: 'discovery', title: 'title', narrative: 'note', request: 'request', prompt_text: 'prompt',
          prompt_number: 1, created_at_epoch: now }),
      };
      try {
        expect(apply.applyOps([op]).applied).toBe(1);
        await tick();
        expect(apply.applyOps([{ ...op, seq: '2', rev: '2', entity_rev: '2', operation_sha256: 'delete', deleted: true, body: '{}' }]).applied).toBe(1);
        await tick();
        expect(events).toEqual([]);
        release();
        await tick();
        expect(events).toEqual(['write', `delete:${kind === 'prompt' ? 'user_prompt' : kind}:1`]);
      } finally { release(); await tick(); store.close(); }
    });
  }

  for (const kind of ['observation', 'summary', 'user_prompt'] as const) {
    it(`deletes only ${kind} fragments using production document metadata`, async () => {
      const sync = new ChromaSync('memindex');
      const row = { id: 1, memory_session_id: 'memory', project: 'project', created_at_epoch: 1,
        narrative: 'note', facts: '[]', concepts: '[]', files_read: '[]', files_modified: '[]',
        request: 'request', prompt_text: 'prompt', prompt_number: 1 };
      const documents = [
        ...(sync as any).formatObservationDocs(row),
        ...(sync as any).formatSummaryDocs(row),
        (sync as any).formatUserPromptDoc(row),
      ];
      const manager = ChromaMcpManager.getInstance();
      const original = manager.callTool;
      const removed: string[] = [];
      manager.callTool = async (tool: string, args: any) => {
        if (tool === 'chroma_get_documents') return {
          ids: documents.map(doc => doc.id), metadatas: documents.map(doc => doc.metadata),
        };
        if (tool === 'chroma_delete_documents') removed.push(...args.ids);
        return {};
      };
      try {
        await sync.deleteDocuments(kind, 1);
        expect(removed).toEqual([kind === 'observation' ? 'obs_1_narrative'
          : kind === 'summary' ? 'summary_1_request' : 'prompt_1']);
      } finally { manager.callTool = original; }
    });
  }
});
