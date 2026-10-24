import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'fs';
import { join, relative } from 'path';
import { createCliFixture } from './data-cli-fixture.js';
import { captureProcessStartToken } from '../../src/supervisor/process-registry.js';

let fixture: ReturnType<typeof createCliFixture>;
beforeEach(() => { fixture = createCliFixture({ sourceWorker: true }); });
afterEach(() => { fixture.dispose(); });

describe('snapshot CLI', () => {
  it('takes, lists and restores a file relative to the calling directory, keeping the old database', async () => {
    const path = join(fixture.data, 'memindex.db');
    const db = new Database(path);
    for (const table of ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts']) {
      db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY); INSERT INTO ${table} VALUES (1)`);
    }
    db.close();

    const saved = await fixture.run(['snapshot']);
    expect({ code: saved.code, stderr: saved.stderr }).toEqual({ code: 0, stderr: '' });
    expect(saved.stdout).toContain('Snapshot saved: ');
    expect(existsSync(join(fixture.data, 'settings.json'))).toBe(false);
    const listed = await fixture.run(['snapshot', 'list']);
    expect({ code: listed.code, stderr: listed.stderr }).toEqual({ code: 0, stderr: '' });
    const snapshot = listed.stdout.trim();
    expect(existsSync(snapshot)).toBe(true);

    const current = new Database(path);
    current.exec('INSERT INTO observations VALUES (2)');
    current.close();
    const restored = await fixture.run(['snapshot', 'restore', relative(realpathSync(fixture.cwd), snapshot)]);
    expect({ code: restored.code, stderr: restored.stderr }).toEqual({ code: 0, stderr: '' });
    const oldPath = restored.stdout.split('Previous database kept: ')[1].trim();
    const count = (file: string) => {
      const copy = new Database(file, { readonly: true });
      try { return copy.query('SELECT COUNT(*) AS n FROM observations').get(); }
      finally { copy.close(); }
    };
    expect(count(path)).toEqual({ n: 1 });
    expect(count(oldPath)).toEqual({ n: 2 });
    expect(existsSync(snapshot)).toBe(true);
  }, 30000);

  it('reports worker-running, corrupt-snapshot and usage failures with a failing exit status', async () => {
    const corrupt = join(fixture.cwd, 'corrupt.db');
    writeFileSync(corrupt, 'corrupt snapshot');
    const pid = join(fixture.data, 'worker.pid');
    writeFileSync(pid, JSON.stringify({ pid: process.pid, startToken: captureProcessStartToken(process.pid) }));
    const running = await fixture.run(['snapshot', 'restore', corrupt]);
    expect(running.code).toBe(1);
    expect(running.stderr).toMatch(/worker.*running|stop.*worker/i);
    writeFileSync(pid, JSON.stringify({ pid: 0 }));
    // A fresh data folder has no worker marker and allows snapshot validation.
    const invalid = await fixture.run(['snapshot', 'restore', corrupt], { MEMINDEX_DATA_DIR: join(fixture.root, 'other-data') });
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain('Snapshot command stopped:');
    expect(readFileSync(corrupt, 'utf8')).toBe('corrupt snapshot');
    const usage = await fixture.run(['snapshot', 'restore']);
    expect(usage.code).toBe(1);
    expect(usage.stderr).toContain('Usage: memindex snapshot');
  }, 30000);
});
