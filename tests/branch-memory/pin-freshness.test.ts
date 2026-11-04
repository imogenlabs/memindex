import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';

const script = `
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { addPin, promoteBranchPins, unpromotePins } from './src/services/sqlite/branch-memory.ts';
  import { currentContextFreshness } from './src/shared/context-freshness.ts';
  const store = new SessionStore(process.env.MEMINDEX_DATA_DIR + '/memindex.db');
  const session = store.createSDKSession('c', 'shop', 'prompt');
  store.ensureMemorySessionIdRegistered(session, 'm');
  const id = store.storeObservation('m', 'shop', {
    type: 'decision', title: 'A decision', subtitle: null, facts: [], narrative: 'n', concepts: [], files_read: [], files_modified: [],
  }, 1, 0, 1000, undefined, { branch: 'feat/x' }).id;
  const seen = [currentContextFreshness(['shop'])];
  addPin(store.db, { observationId: id, branch: 'feat/x', repoId: 'r' });
  seen.push(currentContextFreshness(['shop']));
  addPin(store.db, { observationId: id, branch: 'feat/x', why: 'because' });
  seen.push(currentContextFreshness(['shop']));
  promoteBranchPins(store.db, ['shop'], ['feat/x'], 'r');
  seen.push(currentContextFreshness(['shop']));
  unpromotePins(store.db, ['shop']);
  seen.push(currentContextFreshness(['shop']));
  store.db.run('DELETE FROM memory_pins');
  seen.push(currentContextFreshness(['shop']));
  console.log(JSON.stringify(seen));
  store.close();
`;

describe('the session-start cache and pins', () => {
  it('sees a pin added, its reason edited, its branch promoted and restored, and the pin removed', () => {
    const dataDir = mkdtempSync(join(import.meta.dir, '.pin-freshness-'));
    try {
      const child = Bun.spawnSync([process.execPath, '-e', script], {
        cwd: process.cwd(),
        env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: dataDir },
      });
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      const seen = JSON.parse(child.stdout.toString().trim().split('\n').pop()!) as string[];
      for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1]);
      // Promoted, then restored: the pin rows look as they did before, yet a panel rendered in between must not be served.
      expect(seen[4]).not.toBe(seen[2]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 30_000);
});
