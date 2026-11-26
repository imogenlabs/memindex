import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

let root: string | undefined;
afterEach(() => { if (root) removeTree(root, tmpdir()); root = undefined; });
function fixture() {
  root = mkdtempSync(join(tmpdir(), 'project-move-scope-'));
  const dbPath = join(root, 'memindex.db');
  const store = new SessionStore(dbPath); store.close();
  return { dbPath, db: new Database(dbPath) };
}
const rules = { target: { keys: ['CAT'], words: ['Catalog'], paths: ['repos/catalog*'] }, source: { keys: ['SRC'] } };

test('ambiguous legacy prompts shared with an unselected foreign parent require review', async () => {
  const { db, dbPath } = fixture();
  for (const [memory, project] of [['source-session', 'source'], ['foreign-session', 'foreign']]) {
    db.query(`INSERT INTO sdk_sessions(content_session_id,memory_session_id,project,platform_source,started_at,started_at_epoch)
      VALUES ('shared-content',?,?,?, '2026-01-01',1767225600000)`).run(memory, project, project === 'source' ? 'claude-code' : 'codex');
  }
  db.query(`INSERT INTO user_prompts(content_session_id,prompt_number,prompt_text,created_at,created_at_epoch)
    VALUES ('shared-content',1,'CAT-1 Catalog /repos/catalog/a.ts','2026-01-02',1767312000000)`).run();
  db.close();
  const { planProjectMove } = await import('../../../src/services/infrastructure/ProjectMovePlan.js');
  const report = planProjectMove({ from: 'source', to: 'target', dbPath, rules });
  expect(report.sessions).toHaveLength(1);
  expect(report.sessions[0]).toMatchObject({ sessionId: 'source-session', targetScore: 3, classification: 'undecided' });
  expect(report.sessions[0].reason).toContain('scope');
});

test('source notes without a parent are visible and cannot be proposed for a move', async () => {
  const { db, dbPath } = fixture();
  db.query(`INSERT INTO observations(memory_session_id,project,type,title,created_at,created_at_epoch)
    VALUES ('orphan','source','discovery','CAT-1 Catalog /repos/catalog/a.ts','2026-01-02',1767312000000)`).run();
  db.close();
  const { planProjectMove } = await import('../../../src/services/infrastructure/ProjectMovePlan.js');
  expect(planProjectMove({ from: 'source', to: 'target', dbPath, rules }).sessions).toMatchObject([
    { sessionId: 'orphan', sessionDbId: null, noteCount: 1, targetScore: 3, classification: 'undecided' },
  ]);
});

test('share thresholds control incidental source evidence and Windows paths are recognized', async () => {
  const { db, dbPath } = fixture();
  db.query(`INSERT INTO sdk_sessions(content_session_id,memory_session_id,project,user_prompt,started_at,started_at_epoch)
    VALUES ('content','memory','source',?,'2026-01-01',1767225600000)`)
    .run('CAT-1 Catalog C:\\repos\\catalog\\src\\a.ts SRC-1');
  db.close();
  const { planProjectMove } = await import('../../../src/services/infrastructure/ProjectMovePlan.js');
  expect(planProjectMove({ from: 'source', to: 'target', dbPath, rules }).sessions[0])
    .toMatchObject({ targetScore: 3, sourceScore: 1, targetShare: 0.75, classification: 'undecided' });
  expect(planProjectMove({ from: 'source', to: 'target', dbPath, rules: { ...rules, minShare: 0.75 } }).sessions[0])
    .toMatchObject({ targetScore: 3, sourceScore: 1, classification: 'move' });
});

test('a JSON file path containing spaces contributes once without a truncated duplicate', async () => {
  const { db, dbPath } = fixture();
  db.query(`INSERT INTO sdk_sessions(content_session_id,memory_session_id,project,started_at,started_at_epoch)
    VALUES ('content','memory','source','2026-01-01',1767225600000)`).run();
  db.query(`INSERT INTO observations(memory_session_id,project,type,title,files_read,created_at,created_at_epoch)
    VALUES ('memory','source','discovery','CAT-1 Catalog',?,'2026-01-02',1767312000000)`)
    .run(JSON.stringify(['/home/repos/catalog project/src/a.ts']));
  db.close();
  const { planProjectMove } = await import('../../../src/services/infrastructure/ProjectMovePlan.js');
  const report = planProjectMove({ from: 'source', to: 'target', dbPath, rules: { ...rules, minScore: 4 } });
  expect(report.sessions[0]).toMatchObject({ targetScore: 3, classification: 'undecided' });
  expect(report.sessions[0].targetEvidence.filter(e => e.kind === 'path').map(e => e.value))
    .toEqual(['/home/repos/catalog project/src/a.ts']);
});
