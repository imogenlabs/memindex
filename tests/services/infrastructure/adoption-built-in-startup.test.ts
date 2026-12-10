import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../../src/shared/safe-remove.js';

test('cold adoption selects built-in search without starting Python', () => {
  const root = mkdtempSync(join(tmpdir(), 'adopt-built-in-'));
  try {
    const repository = join(root, 'parent'), data = join(root, 'data');
    mkdirSync(repository); mkdirSync(data);
    const env = { ...process.env, MEMINDEX_DATA_DIR: data, MEMINDEX_CHROMA_MODE: 'local', MEMINDEX_CHROMA_ENABLED: 'true' };
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[name];
    expect(Bun.spawnSync(['git', 'init', '-q', repository], { env }).exitCode).toBe(0);
    const child = Bun.spawnSync([process.execPath, '--eval', `
      import { SessionStore } from './src/services/sqlite/SessionStore.ts';
      import { ChromaMcpManager } from './src/services/sync/ChromaMcpManager.ts';
      import { adoptMergedWorktrees } from './src/services/infrastructure/WorktreeAdoption.ts';
      const store = new SessionStore(${JSON.stringify(join(data, 'memindex.db'))});
      const manager = ChromaMcpManager.getInstance();
      let pythonStarts = 0;
      manager.ensureConnected = async () => { pythonStarts++; throw new Error('Python must not start'); };
      await adoptMergedWorktrees({repoPath:${JSON.stringify(repository)},dataDirectory:${JSON.stringify(data)}});
      console.log(JSON.stringify({pythonStarts,scope:manager.getTargetScope()}));
      await manager.stop(); store.close();
    `], { env, stdout: 'pipe', stderr: 'pipe' });
    expect({ code: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({ code: 0 });
    const result = JSON.parse(child.stdout.toString().trim().split('\n').at(-1)!);
    expect(result.pythonStarts).toBe(0);
    expect(result.scope).toContain('built-in');
  } finally { removeTree(root, tmpdir()); }
});
