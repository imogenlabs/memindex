import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { runOneTimeCwdRemap } from '../../src/services/infrastructure/ProcessManager.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('the pre-remap snapshot includes committed rows still in the live WAL', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cwd-remap-wal-'));
  const store = new SessionStore(join(directory, 'memindex.db'));
  try {
    const session = store.createSDKSession('snapshot-content', 'project', 'test');
    store.ensureMemorySessionIdRegistered(session, 'snapshot-memory');
    store.db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    store.db.run('PRAGMA wal_autocheckpoint=0');
    store.storeObservation('snapshot-memory', 'project', { type: 'discovery', title: 'Committed WAL evidence',
      subtitle: null, narrative: 'Must survive a remap rollback', facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0);
    await runOneTimeCwdRemap(directory);
    const backups = readdirSync(directory).filter(name => name.includes('.bak-cwd-remap-'));
    expect(backups).toHaveLength(1);
    const snapshot = new Database(join(directory, backups[0]), { readonly: true });
    try { expect(snapshot.query('SELECT title FROM observations').all()).toEqual([{ title: 'Committed WAL evidence' }]); }
    finally { snapshot.close(); }
  } finally { store.close(); removeTree(directory, tmpdir()); }
});
