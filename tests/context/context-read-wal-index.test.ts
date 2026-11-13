import { expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

it('generates context from a WAL database whose journal and index are missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'memindex-context-wal-'));
  const data = join(root, 'data');
  mkdirSync(data);
  const run = (source: string) => {
    const child = Bun.spawnSync([process.execPath, '-e', source], {
      cwd: process.cwd(), env: { ...process.env, MEMINDEX_DATA_DIR: data, CLAUDE_CONFIG_DIR: join(root, 'config'), MEMINDEX_MODES_DIR: join(process.cwd(), 'plugin', 'modes') },
      stdout: 'pipe', stderr: 'pipe',
    });
    if (child.exitCode !== 0) throw new Error(new TextDecoder().decode(child.stderr));
    return JSON.parse(new TextDecoder().decode(child.stdout).trim().split('\n').at(-1)!);
  };
  try {
    run(`
      import { SessionStore } from './src/services/sqlite/SessionStore.ts';
      import { unlinkSync, existsSync } from 'node:fs';
      import { generateContext } from './src/services/context/ContextBuilder.ts';
      import { ModeManager } from './src/services/domain/ModeManager.ts';
      ModeManager.getInstance().loadMode('code');
      const file = process.env.MEMINDEX_DATA_DIR + '/memindex.db';
      const store = new SessionStore(file);
      const session = store.createSDKSession('wal-host', 'wal-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'wal-observer');
      store.storeObservation('wal-observer', 'wal-project', { type: 'discovery', title: 'JOURNAL_RECOVERED_NOTE', subtitle: null, narrative: 'Journal recovery evidence', facts: [], concepts: ['how-it-works'], files_read: [], files_modified: [] }, 1);
      const healthy = await generateContext({ projects: ['wal-project'], cwd: process.cwd(), branch: null });
      if (!healthy.includes('JOURNAL_RECOVERED_NOTE')) throw new Error('Healthy context fixture missed its seeded observation');
      store.db.run('PRAGMA wal_checkpoint(TRUNCATE)');
      store.close();
      for (const suffix of ['-wal', '-shm']) if (existsSync(file + suffix)) unlinkSync(file + suffix);
      console.log('{}');
    `);
    const result = run(`
      import { generateContext } from './src/services/context/ContextBuilder.ts';
      import { ModeManager } from './src/services/domain/ModeManager.ts';
      ModeManager.getInstance().loadMode('code');
      try {
        const text = await generateContext({ projects: ['wal-project'], cwd: process.cwd(), branch: null });
        console.log(JSON.stringify({ text }));
      } catch (error) { console.log(JSON.stringify({ error: error.message })); }
    `);
    expect(result.error).toBeUndefined();
    expect(result.text).toContain('JOURNAL_RECOVERED_NOTE');
  } finally { removeTree(root, tmpdir()); }
}, 30_000);
