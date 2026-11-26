import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, tmpdir()); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'project-move-plan-'));
  roots.push(root);
  const dbPath = join(root, 'memindex.db');
  const store = new SessionStore(dbPath);
  store.close();
  const db = new Database(dbPath);
  db.exec('PRAGMA journal_mode = DELETE');
  return { root, dbPath, db };
}
function session(db: Database, id: string, text: string, project = 'source') {
  db.query(`INSERT INTO sdk_sessions(content_session_id,memory_session_id,project,user_prompt,started_at,started_at_epoch)
    VALUES (?,?,?,?,?,?)`).run(`content-${id}`, id, project, text, '2026-01-01T00:00:00.000Z', 1767225600000);
  db.query(`INSERT INTO observations(memory_session_id,project,type,title,created_at,created_at_epoch)
    VALUES (?,?,?,?,?,?)`).run(id, project, 'discovery', text, '2026-01-02T00:00:00.000Z', 1767312000000);
}
const rules = {
  target: { paths: ['repos/catalog*'], keys: ['CAT'], words: ['Catalog'] },
  source: { keys: ['SRC'], words: ['SourceApp', 'Legacy'] },
};
async function planner() { return import('../../../src/services/infrastructure/ProjectMovePlan.js'); }

describe('read-only session move planning', () => {
  test('classifies whole sessions, counts notes and includes summaries and prompts in evidence and dates', async () => {
    const { db, dbPath } = fixture();
    session(db, 'target', 'CAT-12');
    session(db, 'source', 'SRC-2 SourceApp Legacy');
    session(db, 'mixed', 'CAT-3 Catalog /home/owner/repos/catalog/src/index.ts SRC-3 SourceApp Legacy');
    session(db, 'thin', 'Catalog');
    session(db, 'empty', 'nothing relevant');
    session(db, 'elsewhere', 'CAT-4 Catalog /repos/catalog/a.ts', 'other');
    db.query(`INSERT INTO session_summaries(memory_session_id,project,request,created_at,created_at_epoch)
      VALUES (?,?,?,?,?)`).run('target', 'source', 'Catalog', '2026-01-03T00:00:00.000Z', 1767398400000);
    db.query(`INSERT INTO user_prompts(content_session_id,prompt_number,prompt_text,created_at,created_at_epoch)
      VALUES (?,?,?,?,?)`).run('content-target', 1, '/home/owner/repos/catalog/src/main.ts', '2026-01-04T00:00:00.000Z', 1767484800000);
    db.close();
    const { planProjectMove } = await planner();
    const report = planProjectMove({ from: 'source', to: 'target', dbPath, rules });
    expect(report.totals).toEqual({ move: { sessions: 1, notes: 1 }, stay: { sessions: 1, notes: 1 }, undecided: { sessions: 3, notes: 3 } });
    expect(report.sessions.map(s => [s.sessionId, s.classification])).toEqual([
      ['target', 'move'], ['source', 'stay'], ['mixed', 'undecided'], ['thin', 'undecided'], ['empty', 'undecided'],
    ]);
    expect(report.sessions[0]).toMatchObject({ targetScore: 3, sourceScore: 0, noteCount: 1, summaryCount: 1, promptCount: 1,
      dateRange: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-04T00:00:00.000Z' } });
    expect(report.sessions[0].targetEvidence.map(e => e.kind).sort()).toEqual(['key', 'path', 'word']);
  });

  test('does not promote repeated words, partial words, or ticket prefixes to sufficient evidence', async () => {
    const { db, dbPath } = fixture();
    session(db, 'repeat', 'Catalog Catalog Catalog CAT-1 CAT-1 CAT-1');
    session(db, 'boundaries', 'Catalogues XCAT-22 CAT-foo /otherrepos/catalogue/file.ts');
    db.close();
    const report = (await planner()).planProjectMove({ from: 'source', to: 'target', dbPath, rules });
    expect(report.sessions.map(s => [s.targetScore, s.classification])).toEqual([[2, 'undecided'], [0, 'undecided']]);
  });

  test('lets the share decide when both sides reach the minimum score', async () => {
    const { db, dbPath } = fixture();
    const target = Array.from({ length: 12 }, (_, i) => `CAT-${i + 1}`).join(' ');
    session(db, 'lopsided', `${target} SRC-1 SRC-2 SRC-3`);
    session(db, 'even', 'CAT-1 CAT-2 CAT-3 SRC-1 SRC-2 SRC-3');
    db.close();
    const { planProjectMove } = await planner();
    const at = (minShare: number) => planProjectMove({ from: 'source', to: 'target', dbPath, rules: { ...rules, minShare } })
      .sessions.map(s => [s.sessionId, s.targetScore, s.sourceScore, s.classification]);
    expect(at(0.8)).toEqual([['lopsided', 12, 3, 'move'], ['even', 3, 3, 'undecided']]);
    expect(at(0.9)).toEqual([['lopsided', 12, 3, 'undecided'], ['even', 3, 3, 'undecided']]);
  });

  test('opens read-only and leaves database bytes and store entries identical in text and JSON runs', async () => {
    const { db, dbPath, root } = fixture();
    session(db, 'target', 'CAT-1 Catalog /repos/catalog/src/a.ts');
    db.close();
    const before = readFileSync(dbPath);
    const entries = readdirSync(root).sort();
    const cli = resolve('src/npx-cli/commands/project-plan-move.ts');
    const rulesPath = join(root, 'rules.json');
    writeFileSync(rulesPath, JSON.stringify(rules));
    const beforeRunEntries = readdirSync(root).sort();
    for (const flags of [[], ['--json']]) {
      const child = Bun.spawnSync([process.execPath, '--no-install', cli, '--from', 'source', '--to', 'target', '--rules', rulesPath, ...flags], {
        env: { ...process.env, MEMINDEX_DATA_DIR: root },
      });
      expect(child.exitCode).toBe(0);
      const output = child.stdout.toString();
      if (flags.length) expect(JSON.parse(output).totals.move).toEqual({ sessions: 1, notes: 1 });
      else { expect(output).toContain('DRY RUN'); expect(output).toContain('target'); expect(output).toContain('minScore'); }
      expect(readFileSync(dbPath).equals(before)).toBe(true);
      expect(readdirSync(root).sort()).toEqual(beforeRunEntries);
    }
    expect(entries).toContain('memindex.db');
  });

  test('parses rule files and repeatable CLI signals, with explicit threshold overrides and literal names', async () => {
    const { root, db } = fixture(); db.close();
    const file = join(root, 'rules.json');
    writeFileSync(file, JSON.stringify({ ...rules, minScore: 4, minShare: 0.95 }));
    const { parseProjectMoveArgs } = await planner();
    const opts = parseProjectMoveArgs(['--from', ' source ', '--to', 'target', '--rules', file,
      '--target-word', 'extra', '--target-key', 'MORE', '--source-path', 'repos/legacy*', '--min-score', '2', '--min-share', '0.8', '--json']);
    expect(opts).toMatchObject({ from: ' source ', to: 'target', json: true, rules: {
      target: { ...rules.target, keys: ['CAT', 'MORE'], words: ['Catalog', 'extra'] },
      source: { ...rules.source, paths: ['repos/legacy*'] }, minScore: 2, minShare: 0.8,
    } });
  });

  test('rejects invalid rules, thresholds, unknown flags and same project without opening a database', async () => {
    const { parseProjectMoveArgs, planProjectMove } = await planner();
    for (const flags of [['--apply'], ['--min-score', '0'], ['--min-score', '2.5'], ['--min-share', '0.5'], ['--min-share', 'NaN'], ['--target-key', 'bad-key']]) {
      expect(() => parseProjectMoveArgs(['--from', 'a', '--to', 'b', '--target-word', 'Widget', ...flags])).toThrow();
    }
    expect(() => parseProjectMoveArgs(['--from', 'a', '--to', 'b'])).toThrow();
    expect(() => planProjectMove({ from: 'a', to: 'a', dbPath: '/does/not/exist', rules })).toThrow();
  });

  test('holds sessions with foreign or previously merged notes for manual review', async () => {
    const { db, dbPath } = fixture();
    session(db, 'merged', 'CAT-1 Catalog /repos/catalog/a.ts');
    db.query('UPDATE observations SET merged_into_project = ? WHERE memory_session_id = ?').run('elsewhere', 'merged');
    session(db, 'foreign', 'CAT-2 Catalog /repos/catalog/b.ts');
    db.query('UPDATE observations SET project = ? WHERE memory_session_id = ?').run('other', 'foreign');
    db.close();
    const report = (await planner()).planProjectMove({ from: 'source', to: 'target', dbPath, rules });
    expect(report.sessions.map(s => s.classification)).toEqual(['undecided', 'undecided']);
    expect(report.sessions.every(s => s.reason.includes('scope'))).toBe(true);
  });

  test('reads committed WAL content without checkpointing or changing database and WAL bytes', async () => {
    const { db, dbPath } = fixture();
    db.exec('PRAGMA journal_mode = WAL');
    session(db, 'wal', 'CAT-1 Catalog /repos/catalog/a.ts');
    const main = readFileSync(dbPath);
    const wal = readFileSync(`${dbPath}-wal`);
    try {
      const report = (await planner()).planProjectMove({ from: 'source', to: 'target', dbPath, rules });
      expect(report.totals.move).toEqual({ sessions: 1, notes: 1 });
      expect(readFileSync(dbPath).equals(main)).toBe(true);
      expect(readFileSync(`${dbPath}-wal`).equals(wal)).toBe(true);
    } finally { db.close(); }
  });
});
