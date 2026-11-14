import { afterEach, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const script = join(import.meta.dir, '../../scripts/memindex-sync');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, dirname(root)); });

function fixture(direction: string) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'memindex-stream-test-'));
  roots.push(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const command = join(root, 'command');
  const capture = join(root, 'capture');
  const payload = join(root, 'payload');
  const legacy = join(root, 'legacy');
  writeFileSync(payload, '{"observations":[],"summaries":[]}');
  // These executables record SSH/SCP calls; they never connect or run their arguments.
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\nprintf "%s" "$*" > "$SYNC_COMMAND"\nif [ "$SYNC_DIRECTION" = push ]; then cat > "$SYNC_CAPTURE"; else cat "$SYNC_PAYLOAD"; fi\n');
  writeFileSync(join(bin, 'scp'), '#!/bin/sh\nprintf legacy > "$SYNC_LEGACY"\nexit 0\n');
  chmodSync(join(bin, 'ssh'), 0o755);
  chmodSync(join(bin, 'scp'), 0o755);
  const dbPath = join(root, 'memory.db');
  const db = new Database(dbPath);
  const source = readFileSync(script, 'utf8');
  for (const [name, variable] of [['observations', 'OBS_COLS'], ['session_summaries', 'SUM_COLS']]) {
    const columns = source.match(new RegExp(`^${variable}="([^"]+)"`, 'm'))![1].split(',');
    db.exec(`CREATE TABLE ${name} (${columns.map(column => `"${column}" TEXT`).join(',')})`);
  }
  db.exec("INSERT INTO observations (memory_session_id, project, created_at, title) VALUES ('fixture-session', 'fixture-project', '2026-01-01', 'fixture memory')");
  db.close();
  const run = () => {
    // Refuse the old disk-staging implementation before running its cleanup.
    expect(source).not.toContain('/tmp/mem-import.json');
    expect(source).not.toContain('/tmp/mem-export.json');
    return spawnSync('bash', [script, direction, 'fixture.invalid'], {
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, TMPDIR: root, MEMINDEX_DB: dbPath, MEMINDEX_REMOTE_DB: '/fixture/memory.db', SYNC_COMMAND: command, SYNC_CAPTURE: capture, SYNC_PAYLOAD: payload, SYNC_LEGACY: legacy, SYNC_DIRECTION: direction },
      cwd: root, encoding: 'utf8', timeout: 10_000,
    });
  };
  return { root, command, capture, legacy, run };
}

it('push streams the memory JSON to SSH stdin without staging remote files', () => {
  const { command, capture, legacy, run } = fixture('push');
  const result = run();
  expect(result.status).toBe(0);
  expect(readFileSync(capture, 'utf8')).toContain('fixture memory');
  expect(JSON.parse(readFileSync(capture, 'utf8')).observations).toHaveLength(1);
  expect(readFileSync(command, 'utf8')).toContain('json.load(sys.stdin)');
  expect(readFileSync(command, 'utf8')).not.toContain('/tmp/mem-import.json');
  expect(existsSync(legacy)).toBe(false);
});

it('pull imports memory JSON from SSH stdout without staging remote files', () => {
  const { command, legacy, run } = fixture('pull');
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stderr).toContain('0 new obs, 0 new sums imported');
  expect(readFileSync(command, 'utf8')).toContain('sys.stdout');
  expect(readFileSync(command, 'utf8')).not.toContain('/tmp/mem-export.json');
  expect(existsSync(legacy)).toBe(false);
});
