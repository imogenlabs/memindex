import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';

const projectNameModule = join(import.meta.dir, '../../src/utils/project-name.ts');
const processManagerModule = join(import.meta.dir, '../../src/services/infrastructure/ProcessManager.ts');
const posixOnly = it.skipIf(process.platform === 'win32');

interface HangRun { healthMs: number; worstGap: number; elapsed: number; result: string }

describe('worker with a git that never answers', () => {
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'memindex-hung-git-'));
    repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(dir, 'data'));
    const gitPath = join(dir, 'git');
    writeFileSync(gitPath, '#!/bin/sh\nexec sleep 120\n');
    chmodSync(gitPath, 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function runInWorker(setup: string, body: string): HangRun {
    const script = `
      import http from 'http';
      const server = http.createServer((req, res) => res.end('{"status":"ok"}')).listen(0);
      await new Promise(resolve => server.once('listening', resolve));
      const port = server.address().port;
      // Load the code under test first, so the work below starts on git at once.
      ${setup}
      let last = Date.now();
      let worstGap = 0;
      const ticker = setInterval(() => {
        const now = Date.now();
        worstGap = Math.max(worstGap, now - last);
        last = now;
      }, 20);
      const started = Date.now();
      // The health check's clock starts before the work does: a blocked loop
      // cannot even start the timer below until git gives up, and that wait
      // must count against the answer.
      const healthStarted = Date.now();
      const work = (async () => { ${body} })().catch(error => 'threw: ' + error.message);
      // Ask for a health check while git is hanging.
      await new Promise(resolve => setTimeout(resolve, 300));
      const health = await fetch('http://127.0.0.1:' + port + '/api/health');
      await health.text();
      const healthMs = Date.now() - healthStarted;
      const result = await work;
      clearInterval(ticker);
      worstGap = Math.max(worstGap, Date.now() - last);
      console.log(JSON.stringify({ healthMs, worstGap, elapsed: Date.now() - started, result: String(result) }));
      process.exit(0);
    `;
    const child = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH ?? ''}`,
        MEMINDEX_DATA_DIR: join(dir, 'data'),
      },
      timeout: 60_000,
    });
    const line = child.stdout.trim().split('\n').pop() ?? '';
    if (!line.startsWith('{')) throw new Error(`worker child printed no result: ${child.stdout} ${child.stderr}`);
    return JSON.parse(line) as HangRun;
  }

  posixOnly('answers /api/health while a project name is being resolved', () => {
    const out = runInWorker(`
      const { getProjectContextAsync } = await import(${JSON.stringify(projectNameModule)});
    `, `
      const context = await getProjectContextAsync(${JSON.stringify(repo)});
      return context.primary;
    `);

    expect(out.elapsed).toBeGreaterThanOrEqual(4500);
    expect(out.elapsed).toBeLessThan(9000);
    expect(out.result).toBe('repo');
    expect(out.healthMs).toBeLessThan(1000);
    expect(out.worstGap).toBeLessThan(500);
  }, 30_000);

  posixOnly('answers /api/health during the startup remap', () => {
    const data = join(dir, 'data');
    const seed = spawnSync(process.execPath, ['-e', `
      const { Database } = require('bun:sqlite');
      const db = new Database(${JSON.stringify(join(data, 'memindex.db'))});
      db.run('CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT)');
      db.run('CREATE TABLE pending_messages (id INTEGER PRIMARY KEY, session_db_id INTEGER, cwd TEXT)');
      db.run('CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT)');
      db.run('CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT)');
      db.run("INSERT INTO sdk_sessions VALUES (1, 'm1', 'old')");
      db.run("INSERT INTO pending_messages VALUES (1, 1, ?)", [${JSON.stringify(repo)}]);
      db.close();
    `], { encoding: 'utf8' });
    expect(seed.status).toBe(0);

    const out = runInWorker(`
      const { runOneTimeCwdRemap } = await import(${JSON.stringify(processManagerModule)});
    `, `
      await runOneTimeCwdRemap(${JSON.stringify(data)});
      return 'remap returned';
    `);

    expect(out.elapsed).toBeGreaterThanOrEqual(4500);
    expect(out.result).toBe('remap returned');
    expect(out.healthMs).toBeLessThan(1000);
    expect(out.worstGap).toBeLessThan(500);

    const files = spawnSync('ls', ['-A', data], { encoding: 'utf8' }).stdout.split('\n');
    expect(files).not.toContain('.cwd-remap-applied-v1');
    expect(files.some(name => name.includes('.bak-cwd-remap-'))).toBe(false);
  }, 30_000);
});
