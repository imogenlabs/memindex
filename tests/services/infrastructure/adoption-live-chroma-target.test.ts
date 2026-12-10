import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { adoptMergedWorktrees } from '../../../src/services/infrastructure/WorktreeAdoption.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

const gitLocation = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'];
let savedGit: Record<string, string | undefined>;
beforeEach(() => {
  savedGit = Object.fromEntries(gitLocation.map(name => [name, process.env[name]]));
  for (const name of gitLocation) delete process.env[name];
});
afterEach(() => {
  for (const [name, value] of Object.entries(savedGit)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

test('adoption does not request a Chroma connection when search is disabled', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'adoption-disabled-target-'));
  const repository = join(directory, 'parent');
  mkdirSync(repository);
  execFileSync('git', ['init', '-q', repository]);
  const saved = process.env.MEMINDEX_CHROMA_ENABLED;
  process.env.MEMINDEX_CHROMA_ENABLED = 'false';
  const store = new SessionStore(join(directory, 'memindex.db'));
  const transport = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({} as any);
  try {
    await adoptMergedWorktrees({ repoPath: repository, dataDirectory: directory });
    expect(transport).not.toHaveBeenCalled();
  } finally {
    transport.mockRestore(); store.close();
    if (saved === undefined) delete process.env.MEMINDEX_CHROMA_ENABLED; else process.env.MEMINDEX_CHROMA_ENABLED = saved;
    removeTree(directory, tmpdir());
  }
});

test('adoption verification follows the live Chroma target across settings changes and reconnects', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'adoption-live-target-'));
  const repository = join(directory, 'parent');
  const dataDirectory = join(directory, 'data');
  mkdirSync(repository); mkdirSync(dataDirectory);
  execFileSync('git', ['init', '-q', repository]);
  writeFileSync(join(dataDirectory, 'settings.json'), JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'true' }));
  const saved = { MEMINDEX_DATA_DIR: process.env.MEMINDEX_DATA_DIR, MEMINDEX_CHROMA_DATABASE: process.env.MEMINDEX_CHROMA_DATABASE };
  process.env.MEMINDEX_DATA_DIR = dataDirectory;
  process.env.MEMINDEX_CHROMA_DATABASE = 'database-a';
  ChromaSyncState.resetCacheForTests();
  const store = new SessionStore(join(dataDirectory, 'memindex.db'));
  let liveTarget = 'database-a';
  const reads: string[] = [];
  const transport = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
    getTargetScope: () => liveTarget,
    callTool: async (name: string) => {
      if (name === 'chroma_get_documents') {
        reads.push(liveTarget);
        return { ids: ['obs_1'], metadatas: [{ sqlite_id: 1, doc_type: 'observation' }] };
      }
      return {};
    },
  } as any);
  try {
    const session = store.createSDKSession('content', 'parent/branch', 'test');
    store.ensureMemorySessionIdRegistered(session, 'memory');
    const id = store.storeObservation('memory', 'parent/branch', { type: 'discovery', title: 'Adopted', subtitle: null,
      narrative: 'Evidence', facts: [], concepts: [], files_read: [], files_modified: [] }, 1, 0).id;
    store.db.query("UPDATE observations SET merged_into_project='parent' WHERE id=?").run(id);
    ChromaSyncState.bump('parent', 'observations', id);
    await adoptMergedWorktrees({ repoPath: repository, dataDirectory });
    process.env.MEMINDEX_CHROMA_DATABASE = 'database-b';
    await adoptMergedWorktrees({ repoPath: repository, dataDirectory });
    const beforeReconnect = reads.length;
    liveTarget = 'database-b';
    await adoptMergedWorktrees({ repoPath: repository, dataDirectory });
    expect(reads.length).toBe(beforeReconnect + 1);
    expect(reads.at(-1)).toBe('database-b');
    await adoptMergedWorktrees({ repoPath: repository, dataDirectory });
    expect(reads.length).toBe(beforeReconnect + 1);
  } finally {
    transport.mockRestore(); store.close(); ChromaSyncState.resetCacheForTests();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    removeTree(directory, tmpdir());
  }
});
