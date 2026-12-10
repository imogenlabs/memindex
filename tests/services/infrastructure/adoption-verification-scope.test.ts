// SPDX-License-Identifier: Apache-2.0
import { expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { adoptMergedWorktrees } from '../../../src/services/infrastructure/WorktreeAdoption.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

// Only the external Chroma transport is replaced: SQLite, adoption, and the
// process-wide checkpoint cache all run as they do in the worker.
for (const scenario of ['another data folder', 'a rebuilt collection', 'another Chroma database'] as const) {
  test(`adoption verifies identical row IDs again for ${scenario}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'adoption-verification-scope-'));
    const repository = join(root, 'parent');
    const checkpointDirectory = join(root, 'worker-data');
    mkdirSync(repository);
    mkdirSync(checkpointDirectory);
    execFileSync('git', ['init', '-q', repository]);
    const savedData = process.env.MEMINDEX_DATA_DIR;
    const savedEnabled = process.env.MEMINDEX_CHROMA_ENABLED;
    const savedDatabase = process.env.MEMINDEX_CHROMA_DATABASE;
    const savedMode = process.env.MEMINDEX_CHROMA_MODE;
    process.env.MEMINDEX_DATA_DIR = checkpointDirectory;
    process.env.MEMINDEX_CHROMA_ENABLED = 'true';
    process.env.MEMINDEX_CHROMA_DATABASE = 'first-database';
    process.env.MEMINDEX_CHROMA_MODE = 'remote';
    ChromaSyncState.resetCacheForTests();
    // Mimic sync leaving a populated checkpoint in the worker's data folder.
    ChromaSyncState.bump('parent', 'observations', 1);
    const documents = new Map<string, Record<string, unknown>>();
    let reads = 0;
    const transport = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
      callTool: async (name: string, args: Record<string, any>) => {
        if (name === 'chroma_get_documents') {
          reads++;
          return { ids: [...documents.keys()], metadatas: [...documents.values()] };
        }
        if (name === 'chroma_update_documents') {
          args.ids.forEach((id: string, i: number) => {
            documents.set(id, { ...documents.get(id), ...args.metadatas[i] });
          });
        }
        return {};
      },
    } as any);
    const seed = (name: string): string => {
      const dataDirectory = join(root, name);
      mkdirSync(dataDirectory);
      writeFileSync(join(dataDirectory, 'settings.json'), JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'true' }));
      const store = new SessionStore(join(dataDirectory, 'memindex.db'));
      try {
        const session = store.createSDKSession('adopted-content', 'parent/old-worktree', 'test');
        store.ensureMemorySessionIdRegistered(session, 'adopted-memory');
        store.storeObservation('adopted-memory', 'parent/old-worktree', {
          type: 'discovery', title: 'Adopted', subtitle: null, narrative: 'Existing adoption',
          facts: [], concepts: [], files_read: [], files_modified: [],
        }, 1, 0);
        store.db.query("UPDATE observations SET merged_into_project = 'parent'").run();
      } finally {
        store.close();
      }
      return dataDirectory;
    };
    const staleDocument = () => {
      documents.set('obs_1', { sqlite_id: 1, doc_type: 'observation' });
    };
    try {
      const firstDirectory = seed('first');
      staleDocument();
      await adoptMergedWorktrees({ repoPath: repository, dataDirectory: firstDirectory });
      expect(documents.get('obs_1')?.merged_into_project).toBe('parent');
      const initialReads = reads;
      await adoptMergedWorktrees({ repoPath: repository, dataDirectory: firstDirectory });
      expect(reads).toBe(initialReads);

      let nextDirectory = firstDirectory;
      if (scenario === 'another data folder') nextDirectory = seed('second');
      if (scenario === 'a rebuilt collection') {
        ChromaSyncState.markAllForRebuild();
        ChromaSyncState.resetForRebuild('parent');
        ChromaSyncState.finishRebuild('parent');
      }
      if (scenario === 'another Chroma database') process.env.MEMINDEX_CHROMA_DATABASE = 'second-database';
      staleDocument();
      const next = await adoptMergedWorktrees({ repoPath: repository, dataDirectory: nextDirectory });
      expect(next.chromaUpdates).toBe(1);
      expect(documents.get('obs_1')?.merged_into_project).toBe('parent');
      expect(reads).toBe(initialReads + 1);
      await adoptMergedWorktrees({ repoPath: repository, dataDirectory: nextDirectory });
      expect(reads).toBe(initialReads + 1);
    } finally {
      transport.mockRestore();
      ChromaSyncState.resetCacheForTests();
      for (const [key, value] of Object.entries({
        MEMINDEX_DATA_DIR: savedData, MEMINDEX_CHROMA_ENABLED: savedEnabled, MEMINDEX_CHROMA_DATABASE: savedDatabase,
        MEMINDEX_CHROMA_MODE: savedMode,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      removeTree(root, tmpdir());
    }
  });
}
