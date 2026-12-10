// SPDX-License-Identifier: Apache-2.0
import { expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { adoptMergedWorktrees } from '../../../src/services/infrastructure/WorktreeAdoption.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

test('connects a cold vector target before hashing adopted rows so the next start reuses verification', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'adoption-digest-'));
  const repository = join(directory, 'parent');
  const dataDirectory = join(directory, 'data');
  mkdirSync(repository); mkdirSync(dataDirectory);
  const gitLocation = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'];
  const savedGit = Object.fromEntries(gitLocation.map(name => [name, process.env[name]]));
  for (const name of gitLocation) delete process.env[name];
  execFileSync('git', ['init', '-q', repository]);
  const saved = process.env.MEMINDEX_DATA_DIR;
  process.env.MEMINDEX_DATA_DIR = dataDirectory;
  ChromaSyncState.resetCacheForTests();
  const store = new SessionStore(join(dataDirectory, 'memindex.db'));
  let reads = 0;
  let scope: string | null = null;
  const transport = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
    usesBuiltInSearch: () => false,
    getTargetScope: () => scope,
    ensureConnected: async () => { scope = 'connected-database'; },
    callTool: async (name: string) => {
    scope = 'connected-database';
    if (name === 'chroma_get_documents') { reads++; return { ids: ['obs_1_narrative'], metadatas: [{ sqlite_id: 1, doc_type: 'observation' }] }; }
    return {};
  } } as any);
  try {
    const session = store.createSDKSession('adopted-content', 'parent/old-worktree', 'test');
    store.ensureMemorySessionIdRegistered(session, 'adopted-memory');
    const id = store.storeObservation('adopted-memory', 'parent/old-worktree', { type: 'discovery', title: 'Adopted', subtitle: null,
      narrative: 'Existing adoption', facts: [], concepts: [], files_read: [], files_modified: [] }, 1, 0).id;
    store.db.query("UPDATE observations SET merged_into_project='parent' WHERE id=?").run(id);
    ChromaSyncState.bump('parent', 'observations', id);
    const first = await adoptMergedWorktrees({ repoPath: repository, dataDirectory });
    const second = await adoptMergedWorktrees({ repoPath: repository, dataDirectory });
    expect(first.chromaUpdates).toBe(1);
    expect(second.chromaUpdates).toBe(0);
    expect(reads).toBe(1);
  } finally {
    transport.mockRestore(); store.close(); ChromaSyncState.resetCacheForTests();
    for (const name of gitLocation) { if (savedGit[name] === undefined) delete process.env[name]; else process.env[name] = savedGit[name]; }
    if (saved === undefined) delete process.env.MEMINDEX_DATA_DIR; else process.env.MEMINDEX_DATA_DIR = saved;
    removeTree(directory, tmpdir());
  }
});
