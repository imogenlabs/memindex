import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

let root: string | undefined;
afterEach(() => { if (root) removeTree(root, tmpdir()); root = undefined; });

test('the packaged npm CLI runs the bundled read-only planner without an installed worker', () => {
  root = mkdtempSync(join(tmpdir(), 'project-move-cli-'));
  const pkg = join(root, 'package');
  const data = join(root, 'data');
  mkdirSync(join(pkg, 'dist', 'npx-cli'), { recursive: true });
  mkdirSync(join(pkg, 'plugin', 'scripts'), { recursive: true });
  mkdirSync(data);
  writeFileSync(join(pkg, 'package.json'), '{"type":"module"}');
  const store = new SessionStore(join(data, 'memindex.db')); store.close();
  const db = new Database(join(data, 'memindex.db'));
  db.exec('PRAGMA journal_mode = DELETE');
  db.query(`INSERT INTO sdk_sessions(content_session_id,memory_session_id,project,user_prompt,started_at,started_at_epoch)
    VALUES ('content-demo','demo',' source ','CAT-12 Catalog /repos/catalog/src/a.ts','2026-01-01',1767225600000)`).run();
  db.close();
  const cli = join(pkg, 'dist', 'npx-cli', 'index.js');
  buildSync({ entryPoints: [resolve('src/npx-cli/index.ts')], outfile: cli,
    bundle: true, platform: 'node', format: 'esm', external: ['bun:sqlite'] });
  buildSync({ entryPoints: [resolve('src/services/infrastructure/project-plan-move-cli.ts')],
    outfile: join(pkg, 'plugin', 'scripts', 'project-plan-move.cjs'),
    bundle: true, platform: 'node', format: 'cjs', external: ['bun:sqlite'] });
  const before = readFileSync(join(data, 'memindex.db'));
  const entries = readdirSync(data).sort();
  for (const command of ['projects', 'project']) {
    const child = Bun.spawnSync(['node', cli, command, 'plan-move', '--from', ' source ', '--to', 'target',
      '--target-key', 'CAT', '--target-word', 'Catalog', '--target-path', 'repos/catalog*', '--json'], {
      cwd: root, env: { ...process.env, MEMINDEX_DATA_DIR: data },
    });
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toMatchObject({ dryRun: true, from: ' source ',
      totals: { move: { sessions: 1, notes: 0 } }, sessions: [{ sessionId: 'demo', classification: 'move' }] });
    expect(readFileSync(join(data, 'memindex.db')).equals(before)).toBe(true);
    expect(readdirSync(data).sort()).toEqual(entries);
  }
});
