import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getObservationsByFilePath } from '../../src/services/sqlite/observations/get.js';
import { saveMemory } from '../../src/services/memory/save-memory.js';

let dir: string;
let store: SessionStore;
let dbManager: any;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'memindex-review-save-'));
  store = new SessionStore(join(dir, 'memindex.db'));
  dbManager = { getConnection: () => store.db, getSessionStore: () => store, getCloudSync: () => null, getChromaSync: () => null };
});
afterEach(() => {
  store.close();
  removeTree(dir, tmpdir());
});

const ruling = (thread: string, text = 'We never cache a panel after a failed git call.', extra: Record<string, unknown> = {}) => ({
  text, title: 'Review ruling on src/a.ts: same words (PR #1)', project: 'demo/app', upsert: true, type: 'decision' as const, files: ['src/a.ts'],
  metadata: { source: 'github-review', sourceFingerprint: `github-review:demo/app:${thread}`, ...extra },
});

describe('saveMemory for review rulings', () => {
  it('stores a decision that the file lookup finds by the reviewed file', () => {
    const saved = saveMemory(dbManager, 'main', ruling('T1'));
    const row = store.db.query('SELECT type, files_modified FROM observations WHERE id = ?').get(saved.id) as { type: string; files_modified: string };
    expect(row).toEqual({ type: 'decision', files_modified: '["src/a.ts"]' });
    expect(getObservationsByFilePath(store.db, ['src/a.ts'], { projects: ['demo/app'] }).map(o => o.id)).toEqual([saved.id]);
    expect(getObservationsByFilePath(store.db, ['src/a.ts'], { projects: ['other'] })).toEqual([]);
  });
  it('keeps two rulings with the same title apart, because each has its own source', () => {
    const one = saveMemory(dbManager, 'main', ruling('T1', 'First ruling text about caching.'));
    const two = saveMemory(dbManager, 'main', ruling('T2', 'Second ruling text about retries.'));
    expect(two.id).not.toBe(one.id);
    expect(getObservationsByFilePath(store.db, ['src/a.ts'], { projects: ['demo/app'] }).length).toBe(2);
  });
  it('rewrites a changed ruling in place, kind and file included', () => {
    const first = saveMemory(dbManager, 'main', ruling('T1'));
    const second = saveMemory(dbManager, 'main', { ...ruling('T1', 'The ruling after more discussion.'), files: ['src/b.ts'] });
    expect(second).toMatchObject({ id: first.id, updated: true });
    const row = store.db.query('SELECT type, files_modified, narrative FROM observations WHERE id = ?').get(first.id) as { type: string; files_modified: string; narrative: string };
    expect(row).toMatchObject({ type: 'decision', files_modified: '["src/b.ts"]' });
    expect(row.narrative).toContain('after more discussion');
  });
  it('leaves ordinary manual notes as discoveries with no files', () => {
    const saved = saveMemory(dbManager, 'main', { text: 'Just a note' });
    expect(store.db.query('SELECT type, files_modified FROM observations WHERE id = ?').get(saved.id)).toEqual({ type: 'discovery', files_modified: '[]' });
  });
});
