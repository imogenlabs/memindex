import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { forceBuiltInVectorSearchForTesting } from '../../../src/services/sync/native-vector/backend.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

for (const failWrite of [false, true]) {
  test(`folder switches preserve dirty checkpoints and deletes${failWrite ? ' after a failed write' : ''}`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'checkpoint-folder-switch-'));
    const a = join(directory, 'a');
    const b = join(directory, 'b');
    mkdirSync(a); mkdirSync(b);
    const previous = process.env.MEMINDEX_DATA_DIR;
    forceBuiltInVectorSearchForTesting(false);
    ChromaSyncState.resetCacheForTests();
    try {
      process.env.MEMINDEX_DATA_DIR = a;
      ChromaSyncState.markPendingRowDeletes([{ docType: 'observation', sqliteId: 8 }]);
      ChromaSyncState.bump('first', 'observations', 7);
      process.env.MEMINDEX_DATA_DIR = b;
      if (failWrite) {
        renameSync(a, `${a}-saved`);
        writeFileSync(a, 'unwritable checkpoint parent');
        expect(() => ChromaSyncState.get('second')).toThrow();
        unlinkSync(a);
        renameSync(`${a}-saved`, a);
      }
      expect(ChromaSyncState.get('second').observations).toBe(0);
      ChromaSyncState.bump('second', 'observations', 3);
      ChromaSyncState.flush();
      const first = JSON.parse(readFileSync(join(a, 'chroma-sync-state.json'), 'utf8'));
      const second = JSON.parse(readFileSync(join(b, 'chroma-sync-state.json'), 'utf8'));
      expect(first.projects.first.observations).toBe(7);
      expect(first.pendingRowDeletes).toEqual([{ docType: 'observation', sqliteId: 8 }]);
      expect(second.second.observations).toBe(3);
      expect(second.first).toBeUndefined();
    } finally {
      ChromaSyncState.resetCacheForTests();
      forceBuiltInVectorSearchForTesting(null);
      if (previous === undefined) delete process.env.MEMINDEX_DATA_DIR; else process.env.MEMINDEX_DATA_DIR = previous;
      removeTree(directory, tmpdir());
    }
  });
}
