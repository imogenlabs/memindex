import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { removeTree } from '../../src/shared/safe-remove.js';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { onContextInvalidation } from '../../src/shared/context-invalidation.js';
import { saveMemory } from '../../src/services/memory/save-memory.js';

let dir: string;
let store: SessionStore;
let search: SessionSearch;
let resync: ReturnType<typeof mock>;
let dbManager: any;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'memindex-upsert-'));
  store = new SessionStore(join(dir, 'memindex.db'));
  search = new SessionSearch(store.db);
  resync = mock(async () => {});
  dbManager = { getConnection: () => store.db, getSessionStore: () => store, getCloudSync: () => null, getChromaSync: () => ({ syncObservation: resync }) };
});
afterEach(() => {
  store.close();
  removeTree(dir, tmpdir());
});

const note = (text: string, extra: Record<string, unknown> = {}) => ({
  text, title: 'DEMO-1: Ticket', project: 'jira-demo', upsert: true,
  metadata: { sourceFingerprint: 'jira:example.atlassian.net:DEMO-1', ...extra },
});

describe('saveMemory with upsert (the Jira import)', () => {
  it('rewrites the note in place: same id, new text, searchable, re-indexed, pins kept', () => {
    const first = saveMemory(dbManager, 'main', note('The harbour lighthouse keeper'));
    expect(first.success).toBe(true);
    store.db.run("INSERT INTO memory_pins (project, observation_id, branch, why, created_at_epoch) VALUES ('jira-demo', ?, NULL, 'keep', 1)", [first.id]);

    const second = saveMemory(dbManager, 'main', note('Replacement text about the quarry elevator'));
    expect(second).toMatchObject({ success: true, id: first.id, updated: true });
    expect((store.db.query('SELECT COUNT(*) AS n FROM observations').get() as { n: number }).n).toBe(1);
    expect((store.db.query('SELECT narrative FROM observations WHERE id = ?').get(first.id) as { narrative: string }).narrative).toContain('quarry elevator');
    expect(search.searchObservations('quarry', { project: 'jira-demo' }).length).toBe(1);
    expect(search.searchObservations('lighthouse', { project: 'jira-demo' }).length).toBe(0);
    expect((store.db.query('SELECT COUNT(*) AS n FROM memory_pins WHERE observation_id = ?').get(first.id) as { n: number }).n).toBe(1);
    expect(resync).toHaveBeenCalled();
  });

  it('queues the rewrite for cloud sync: revision up, synced_at cleared', () => {
    const first = saveMemory(dbManager, 'main', note('Before'));
    store.db.run("UPDATE observations SET synced_at = 'then' WHERE id = ?", [first.id]);
    const before = (store.db.query('SELECT CAST(sync_rev AS TEXT) AS rev FROM observations WHERE id = ?').get(first.id) as { rev: string }).rev;
    saveMemory(dbManager, 'main', note('After'));
    const row = store.db.query('SELECT CAST(sync_rev AS TEXT) AS rev, synced_at FROM observations WHERE id = ?').get(first.id) as { rev: string; synced_at: string | null };
    expect(Number(row.rev)).toBe(Number(before) + 1);
    expect(row.synced_at).toBeNull();
  });

  it('tells cached session-start panels for the project that the note changed', () => {
    const seen: Array<{ scope: unknown; reason: string }> = [];
    const stop = onContextInvalidation(event => seen.push({ scope: event.scope, reason: event.reason }));
    try {
      saveMemory(dbManager, 'main', note('One'));
      seen.length = 0;
      saveMemory(dbManager, 'main', note('Two'));
    } finally { stop(); }
    expect(seen).toEqual([{ scope: { projects: ['jira-demo'] }, reason: 'rewriteManualMemory' }]);
  });

  it('without upsert it still reports a duplicate and changes nothing', () => {
    const first = saveMemory(dbManager, 'main', note('Original'));
    const again = saveMemory(dbManager, 'main', { ...note('Different'), upsert: false });
    expect(again).toMatchObject({ id: first.id, duplicate: true });
    expect((store.db.query('SELECT narrative FROM observations WHERE id = ?').get(first.id) as { narrative: string }).narrative).toBe('Original');
  });

  it('leaves a note that came from another device alone and says so', () => {
    const first = saveMemory(dbManager, 'main', note('Synced from a laptop'));
    store.db.run("UPDATE observations SET origin_device_id = 'laptop' WHERE id = ?", [first.id]);
    const result = saveMemory(dbManager, 'main', note('New text')) as any;
    expect(result).toMatchObject({ id: first.id, duplicate: true, foreign: true });
    expect((store.db.query('SELECT narrative FROM observations WHERE id = ?').get(first.id) as { narrative: string }).narrative).toBe('Synced from a laptop');
  });
});
