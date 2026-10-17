import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { importExistingMemory } from '../../src/services/import/memory-import.js';
import { readExportFile } from '../../src/services/import/export-file.js';
import { ExportSourceError, openMemoryExport } from '../../src/services/import/memory-export.js';
import { defaultExportFileName } from '../../src/services/import/export-file-name.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../src/shared/paths.js';
import { buildOldPluginDatabase, makeTempDir, removeTempDir, T } from './fixtures.js';

// AMEM-70: an export of a MemIndex database, imported into an empty MemIndex,
// gives back the same memory; imported again it adds nothing. Fixture
// databases in temp folders only.

const NOW = new Date('2026-10-16T12:00:00.000Z');
const KINDS = ['sessions', 'prompts', 'observations', 'summaries'] as const;

let root: string;
let sourcePath: string;

beforeEach(() => {
  root = makeTempDir('memindex-export-round-trip-');
  // The current-schema fixture: two sessions (claude and cursor), two
  // prompts, three observations (one whose session row is gone, one folded
  // into another project) and a summary.
  sourcePath = buildOldPluginDatabase(join(root, 'source'), 66);
});

afterEach(() => {
  removeTempDir(root);
});

function exportToFile(dbPath: string, file: string, project?: string): ReturnType<typeof openMemoryExport>['header'] {
  const exported = openMemoryExport(dbPath, { project, now: NOW });
  try {
    writeFileSync(file, [...exported.lines()].join('\n') + '\n');
    return exported.header;
  } finally {
    exported.close();
  }
}

function emptyMemIndex(name: string): { store: SessionStore; dbPath: string } {
  mkdirSync(join(root, name));
  const dbPath = join(root, name, 'memindex.db');
  return { store: new SessionStore(dbPath), dbPath };
}

function tableCounts(dbPath: string): { sessions: number; prompts: number; observations: number; summaries: number } {
  const db = new Database(dbPath);
  try {
    const n = (table: string) => (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    return { sessions: n('sdk_sessions'), prompts: n('user_prompts'), observations: n('observations'), summaries: n('session_summaries') };
  } finally {
    db.close();
  }
}

describe('memindex export round-trips through memindex import', () => {
  it('writes the versioned format with its counts, and the import reads it', () => {
    const file = join(root, 'all.memindex.jsonl');
    const header = exportToFile(sourcePath, file);
    expect(header).toEqual({
      format: 'memindex-export',
      version: 1,
      exported_at: NOW.toISOString(),
      project: null,
      // The observation whose session is gone gets a minimal session of its own.
      counts: { sessions: 3, prompts: 2, observations: 3, summaries: 1 },
    });
    const { payload, exportVersion } = readExportFile(file);
    expect(exportVersion).toBe(1);
    expect(payload.sessions.length).toBe(3);
    expect(payload.prompts.length).toBe(2);
    expect(payload.observations.length).toBe(3);
    expect(payload.summaries.length).toBe(1);
    // JSON-text columns go out as arrays when nothing is lost.
    const firstObservation = readFileSync(file, 'utf8').split('\n').find(line => line.includes('"kind":"observation"'))!;
    expect(JSON.parse(firstObservation).row.facts).toEqual(['Cache fills at boot']);
  });

  it('imports into an empty MemIndex with identical counts and rows, and adds nothing the second time', async () => {
    const file = join(root, 'all.memindex.jsonl');
    const header = exportToFile(sourcePath, file);
    const target = emptyMemIndex('target');
    try {
      const first = await importExistingMemory({ from: file, store: target.store, dbPath: target.dbPath });
      for (const kind of KINDS) {
        expect(first[kind]).toEqual({ found: header.counts[kind], imported: header.counts[kind], alreadyPresent: 0, rejected: 0 });
      }
      expect(tableCounts(target.dbPath)).toEqual(header.counts);

      // Row for row: the target's export is the source's export.
      const again = join(root, 'again.memindex.jsonl');
      exportToFile(target.dbPath, again);
      expect(readFileSync(again, 'utf8')).toBe(readFileSync(file, 'utf8'));

      const second = await importExistingMemory({ from: file, store: target.store, dbPath: target.dbPath });
      for (const kind of KINDS) {
        expect(second[kind]).toEqual({ found: header.counts[kind], imported: 0, alreadyPresent: header.counts[kind], rejected: 0 });
      }
      expect(tableCounts(target.dbPath)).toEqual(header.counts);
    } finally {
      target.store.close();
    }
  });

  for (const [project, expected] of [
    ['alpha', { sessions: 1, prompts: 1, observations: 1, summaries: 1 }],
    // beta's observation was folded into beta-root: it comes with the session it hangs off.
    ['beta-root', { sessions: 1, prompts: 0, observations: 1, summaries: 0 }],
    // gamma holds only the observation whose session is gone.
    ['gamma', { sessions: 1, prompts: 0, observations: 1, summaries: 0 }],
    ['ALPHA', { sessions: 1, prompts: 1, observations: 1, summaries: 1 }],
    ['nobody', { sessions: 0, prompts: 0, observations: 0, summaries: 0 }],
  ] as const) {
    it(`exports one project (${project}) with every session its rows need, and it imports whole`, async () => {
      const file = join(root, `${project}.memindex.jsonl`);
      const header = exportToFile(sourcePath, file, project);
      expect(header.project).toBe(project);
      expect(header.counts).toEqual(expected);
      const target = emptyMemIndex(`target-${project}`);
      try {
        const result = await importExistingMemory({ from: file, store: target.store, dbPath: target.dbPath });
        for (const kind of KINDS) {
          expect(result[kind]).toEqual({ found: expected[kind], imported: expected[kind], alreadyPresent: 0, rejected: 0 });
        }
      } finally {
        target.store.close();
      }
    });
  }

  it('leaves out the observer\'s own working sessions, as the viewer does', () => {
    const db = new Database(sourcePath);
    db.prepare(`INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, platform_source, started_at, started_at_epoch, status)
                VALUES ('observer-1', 'observer-memory-1', ?, 'claude', ?, ?, 'completed')`).run(OBSERVER_SESSIONS_PROJECT, T.sessionA.iso, T.sessionA.epoch);
    db.close();
    const header = exportToFile(sourcePath, join(root, 'all.memindex.jsonl'));
    expect(header.counts.sessions).toBe(3);
    expect(readFileSync(join(root, 'all.memindex.jsonl'), 'utf8')).not.toContain('observer-1');
  });

  it('reads without changing the database it exports', () => {
    const before = tableCounts(sourcePath);
    exportToFile(sourcePath, join(root, 'all.memindex.jsonl'));
    expect(tableCounts(sourcePath)).toEqual(before);
  });

  it('refuses a database that is not there, and does not create one', () => {
    const missing = join(root, 'nowhere', 'memindex.db');
    expect(() => openMemoryExport(missing)).toThrow(ExportSourceError);
    expect(existsSync(missing)).toBe(false);
  });

  it('names the file after the project and the day', () => {
    expect(defaultExportFileName(null, NOW)).toBe('memindex-export-all-2026-10-16.memindex.jsonl');
    expect(defaultExportFileName('my app/../x', NOW)).toBe('memindex-export-my-app-..-x-2026-10-16.memindex.jsonl');
  });
});
