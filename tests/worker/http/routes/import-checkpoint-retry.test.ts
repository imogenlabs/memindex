import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { ChromaSyncState } from '../../../../src/services/sync/ChromaSyncState.js';
import * as atomicJson from '../../../../src/shared/atomic-json.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';

test('retrying an import checkpoints and indexes rows committed before a checkpoint failure', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'import-checkpoint-retry-'));
  const previous = process.env.MEMINDEX_DATA_DIR;
  process.env.MEMINDEX_DATA_DIR = directory;
  ChromaSyncState.resetCacheForTests();
  const store = new SessionStore(':memory:');
  const session = store.createSDKSession('content', 'project', 'test');
  store.ensureMemorySessionIdRegistered(session, 'memory');
  const synced: number[] = [];
  const routes = new DataRoutes({} as any, { getSessionStore: () => store, getChromaSync: () => ({
    syncObservation: async (id: number) => { synced.push(id); },
  }) } as any, {} as any, {} as any, {} as any, Date.now());
  const body = { observations: [{ memory_session_id: 'memory', project: 'project', type: 'discovery',
    text: 'Evidence', title: null, subtitle: null, facts: null, narrative: null, concepts: null,
    files_read: null, files_modified: null, prompt_number: 1, discovery_tokens: 0,
    created_at: '2026-01-01T00:00:00Z', created_at_epoch: 1767225600000 }] };
  const response = () => ({ code: 200, body: null as any, json(value: unknown) { this.body = value; }, status(code: number) { this.code = code; return this; } });
  const write = spyOn(atomicJson, 'writeJsonFileAtomic').mockImplementation(() => { throw new Error('checkpoint unavailable'); });
  try {
    const failed = response();
    await (routes as any).handleImport({ body }, failed);
    expect(failed.code).toBe(500);
    expect(synced).toEqual([]);
    write.mockRestore();
    const retry = response();
    await (routes as any).handleImport({ body }, retry);
    await Promise.resolve();
    expect(retry.body.stats.observationsSkipped).toBe(1);
    const id = (store.db.query('SELECT id FROM observations').get() as { id: number }).id;
    expect(synced).toEqual([id]);
    ChromaSyncState.resetCacheForTests();
    expect(ChromaSyncState.getPending('project', 'observations')).toEqual([id]);
  } finally {
    write.mockRestore(); store.close(); ChromaSyncState.resetCacheForTests();
    if (previous === undefined) delete process.env.MEMINDEX_DATA_DIR; else process.env.MEMINDEX_DATA_DIR = previous;
    removeTree(directory, tmpdir());
  }
});
