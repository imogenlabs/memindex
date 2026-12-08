import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { ChromaSyncState } from '../../../../src/services/sync/ChromaSyncState.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';

test('imported observations remain eligible for backfill while their vector write fails', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'import-pending-'));
  const saved = process.env.MEMINDEX_DATA_DIR;
  process.env.MEMINDEX_DATA_DIR = directory;
  ChromaSyncState.resetCacheForTests();
  const store = new SessionStore(':memory:');
  try {
    const session = store.createSDKSession('import-content', 'project', 'test');
    store.ensureMemorySessionIdRegistered(session, 'import-memory');
    const routes = new DataRoutes({} as any, { getSessionStore: () => store, getChromaSync: () => ({
      syncObservation: async () => { throw new Error('Fixture vector write refused'); },
    }) } as any, {} as any, {} as any, {} as any, Date.now());
    let result: any;
    (routes as any).handleImport({ body: { observations: [{ memory_session_id: 'import-memory', project: 'project',
      type: 'discovery', text: 'Imported evidence', title: null, subtitle: null, facts: null, narrative: null,
      concepts: null, files_read: null, files_modified: null, prompt_number: 1, discovery_tokens: 0,
      created_at: '2026-01-01T00:00:00Z', created_at_epoch: 1767225600000 }] } },
    { json: (value: unknown) => { result = value; }, status() { return this; } });
    expect(result.stats.observationsImported).toBe(1);
    await Promise.resolve();
    const id = (store.db.query('SELECT id FROM observations').get() as { id: number }).id;
    expect(ChromaSyncState.getPending('project', 'observations')).toEqual([id]);
  } finally {
    store.close(); ChromaSyncState.resetCacheForTests();
    if (saved === undefined) delete process.env.MEMINDEX_DATA_DIR; else process.env.MEMINDEX_DATA_DIR = saved;
    removeTree(directory, tmpdir());
  }
});
