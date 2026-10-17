import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { importExistingMemory } from '../../src/services/import/memory-import.js';
import { EXPORT_FORMAT, EXPORT_FORMAT_VERSION, readExportFile } from '../../src/services/import/export-file.js';
import { ImportSourceError } from '../../src/services/import/import-payload.js';
import { formatImportReport } from '../../src/services/import/import-report.js';
import { makeTempDir, removeTempDir, SEARCH_WORD, T, writeExportFile } from './fixtures.js';

let root: string;
let targetPath: string;
let store: SessionStore;

beforeEach(() => {
  root = makeTempDir('memindex-export-import-test-');
  mkdirSync(join(root, 'memindex'));
  targetPath = join(root, 'memindex', 'memindex.db');
  store = new SessionStore(targetPath);
  new SessionSearch(store.db);
});

afterEach(() => {
  store.close();
  removeTempDir(root);
});

describe('importing a MemIndex export file', () => {
  it('pins the format name and version the export side must write', () => {
    expect(EXPORT_FORMAT).toBe('memindex-export');
    expect(EXPORT_FORMAT_VERSION).toBe(1);
  });

  it('previews, imports with original dates, and adds nothing the second time', async () => {
    const file = writeExportFile(join(root, 'memory.memindex.jsonl'));
    const run = (dryRun = false) => importExistingMemory({ from: file, dryRun, store, dbPath: targetPath });

    const preview = await run(true);
    expect(preview.sourceKind).toBe('export-file');
    expect(preview.sourceVersion).toBe(1);
    expect(preview.observations).toEqual({ found: 1, imported: 1, alreadyPresent: 0, rejected: 0 });
    expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 0 });

    const first = await run();
    for (const kind of ['sessions', 'prompts', 'observations', 'summaries'] as const) {
      expect(first[kind]).toEqual({ found: 1, imported: 1, alreadyPresent: 0, rejected: 0 });
    }
    const observation = store.db.query('SELECT project, facts, concepts, created_at_epoch FROM observations').get();
    // Arrays in the file are stored the way MemIndex stores them: JSON text.
    expect(observation).toEqual({ project: 'alpha', facts: '["Cache fills at boot"]', concepts: '["how-it-works"]', created_at_epoch: T.obsA.epoch });
    expect(new SessionSearch(store.db).searchObservations(SEARCH_WORD, {}).map(row => row.project)).toEqual(['alpha']);

    const second = await run();
    for (const kind of ['sessions', 'prompts', 'observations', 'summaries'] as const) {
      expect(second[kind]).toEqual({ found: 1, imported: 0, alreadyPresent: 1, rejected: 0 });
    }
  });

  it('fills optional fields a row leaves out', async () => {
    const file = join(root, 'minimal.jsonl');
    writeFileSync(file, [
      JSON.stringify({ format: 'memindex-export', version: 1 }),
      JSON.stringify({ kind: 'session', row: { content_session_id: 'c-min', memory_session_id: 'm-min', project: 'alpha', started_at: T.sessionA.iso, started_at_epoch: T.sessionA.epoch } }),
      JSON.stringify({ kind: 'observation', row: { memory_session_id: 'm-min', project: 'alpha', type: 'discovery', title: 'Minimal row', created_at: T.obsA.iso, created_at_epoch: T.obsA.epoch } }),
      JSON.stringify({ kind: 'summary', row: { memory_session_id: 'm-min', project: 'alpha', learned: 'Defaults work', created_at: T.summaryA.iso, created_at_epoch: T.summaryA.epoch } }),
      JSON.stringify({ kind: 'prompt', row: { content_session_id: 'c-min', prompt_number: 1, prompt_text: 'Hello', created_at: T.promptA.iso, created_at_epoch: T.promptA.epoch } }),
    ].join('\n'));
    const result = await importExistingMemory({ from: file, store, dbPath: targetPath });
    for (const kind of ['sessions', 'prompts', 'observations', 'summaries'] as const) {
      expect(result[kind]).toEqual({ found: 1, imported: 1, alreadyPresent: 0, rejected: 0 });
    }
    expect(store.db.query(`SELECT status, platform_source FROM sdk_sessions WHERE content_session_id = 'c-min'`).get())
      .toEqual({ status: 'completed', platform_source: 'claude' });
    expect((await importExistingMemory({ from: file, store, dbPath: targetPath })).observations.imported).toBe(0);
  });

  it('reports a row it cannot use instead of dropping it silently', async () => {
    const file = join(root, 'partial.jsonl');
    writeFileSync(file, [
      JSON.stringify({ format: 'memindex-export', version: 1 }),
      JSON.stringify({ kind: 'observation', row: { memory_session_id: 'nobody', project: 'alpha', type: 'discovery', title: 'No session', created_at: T.obsA.iso, created_at_epoch: T.obsA.epoch } }),
    ].join('\n'));
    const result = await importExistingMemory({ from: file, store, dbPath: targetPath });
    expect(result.observations).toEqual({ found: 1, imported: 0, alreadyPresent: 0, rejected: 1 });
    expect(result.rejectedExamples[0]).toMatchObject({ kind: 'observations' });
    const report = formatImportReport(result).join('\n');
    expect(report).toContain('1 could not be copied');
    expect(report).not.toContain('already had all of it');
  });
});

describe('export files that are refused', () => {
  function refusal(lines: string[]): string {
    const file = join(root, 'bad.jsonl');
    writeFileSync(file, lines.join('\n'));
    try {
      readExportFile(file);
    } catch (error) {
      expect(error).toBeInstanceOf(ImportSourceError);
      return (error as Error).message;
    }
    throw new Error('expected the file to be refused');
  }

  it('refuses a newer format version by number', () => {
    const message = refusal([JSON.stringify({ format: 'memindex-export', version: 2 })]);
    expect(message).toContain('export format version 2');
    expect(message).toContain('reads version 1');
  });

  it('refuses a file that is not an export', () => {
    expect(refusal([JSON.stringify({ hello: 'world' })])).toContain('not a MemIndex export');
    expect(refusal(['not json at all'])).toContain('Line 1');
    expect(refusal([''])).toContain('empty');
  });

  it('refuses the whole file on a broken or unknown row, naming the line', () => {
    const header = JSON.stringify({ format: 'memindex-export', version: 1 });
    expect(refusal([header, '{"kind":"observation","row":'])).toContain('Line 2');
    expect(refusal([header, '', JSON.stringify({ kind: 'tool_use', row: {} })])).toContain('Line 3');
  });

  it('accepts a header with fields it does not know', () => {
    const file = join(root, 'extra.jsonl');
    writeFileSync(file, JSON.stringify({ format: 'memindex-export', version: 1, app_version: '13.37.0', counts: {} }));
    expect(readExportFile(file).exportVersion).toBe(1);
  });
});
