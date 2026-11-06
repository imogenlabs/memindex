import { afterEach, describe, expect, it } from 'bun:test';
import { spawn } from 'child_process';
import { createServer, type Server } from 'http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { resolveStatusEndpoint } from '../../src/shared/status-endpoint.js';
import { isolatedWorkerPort, userWorkerPort } from '../../src/shared/worker-isolation.js';

const ENTRY = resolve(import.meta.dir, '../../src/build/statusline-entry.ts');
const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const server of servers.splice(0)) server.close();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'memindex-statusline-'));
  dirs.push(dir);
  return dir;
}

async function fakeWorker(status: number, body: unknown): Promise<number> {
  const server = createServer((_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return (server.address() as { port: number }).port;
}

function runStatusLine(dataDir: string, port: number): Promise<{ out: string; ms: number }> {
  return new Promise((done, fail) => {
    const started = performance.now();
    const child = spawn(process.execPath, [ENTRY], {
      env: { ...process.env, HOME: dataDir, USERPROFILE: dataDir, MEMINDEX_DATA_DIR: dataDir, MEMINDEX_WORKER_PORT: String(port) },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', fail);
    child.on('close', () => done({ out, ms: performance.now() - started }));
    child.stdin.end('{}');
  });
}

describe('status line script', () => {
  it('shows "memory: saved N min ago" when the worker is ready', async () => {
    const port = await fakeWorker(200, { status: 'ready', lastSavedAt: Date.now() - 5 * 60_000 - 5_000 });
    const { out } = await runStatusLine(tempDir(), port);
    expect(plain(out)).toBe('memory: saved 5 min ago');
  });

  it('shows the red line with the update command when the database is newer than the plugin', async () => {
    const reason = 'Your memory database is newer than this MemIndex (schema v68, this plugin knows v66), so memory is not being saved. Update the plugin: npx memindex@latest update';
    const port = await fakeWorker(503, { status: 'failed', reason });
    const { out } = await runStatusLine(tempDir(), port);
    expect(plain(out)).toContain('MEMORY NOT SAVING');
    expect(plain(out)).toContain('npx memindex@latest update');
  });

  it('shows the red line when the worker is not running', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    const { out } = await runStatusLine(tempDir(), port);
    expect(plain(out)).toContain('MEMORY NOT SAVING');
  });

  it('shows the red line when saves failed in the last 15 minutes', async () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'state'));
    writeFileSync(join(dir, 'state', 'hook-failures.json'), JSON.stringify({ consecutiveFailures: 2, lastFailureAt: Date.now() - 60_000 }));
    const port = await fakeWorker(200, { status: 'ready', lastSavedAt: Date.now() });
    const { out } = await runStatusLine(dir, port);
    expect(plain(out)).toContain('MEMORY NOT SAVING');
    expect(plain(out)).toContain('2 saves have failed');
  });

  it('answers quickly (warm, with slack for a busy runner) and never touches the database', async () => {
    const dir = tempDir();
    const port = await fakeWorker(200, { status: 'ready', lastSavedAt: Date.now() });
    await runStatusLine(dir, port);
    const timings: number[] = [];
    for (let i = 0; i < 5; i++) timings.push((await runStatusLine(dir, port)).ms);
    expect(Math.min(...timings)).toBeLessThan(400);
    expect(await Bun.file(join(dir, 'memindex.db')).exists()).toBe(false);
  });
});

describe('resolveStatusEndpoint', () => {
  it('uses the port and data folder from the environment first', () => {
    const home = tempDir();
    const endpoint = resolveStatusEndpoint({ MEMINDEX_DATA_DIR: join(home, 'data'), MEMINDEX_WORKER_PORT: '39216' }, home);
    expect(endpoint).toEqual({ dataDir: join(home, 'data'), host: '127.0.0.1', port: 39216 });
  });

  it('reads the data folder and port from settings.json like the worker does', () => {
    const home = tempDir();
    const dataDir = join(home, 'elsewhere');
    mkdirSync(join(home, '.memindex'), { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(home, '.memindex', 'settings.json'), JSON.stringify({ MEMINDEX_DATA_DIR: dataDir }));
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '38811', MEMINDEX_WORKER_HOST: '0.0.0.0' }));
    const endpoint = resolveStatusEndpoint({}, home);
    expect(endpoint).toEqual({ dataDir, host: '127.0.0.1', port: 38811 });
  });

  it('moves a throwaway home off the user port, as the worker does', () => {
    const home = tempDir();
    const dataDir = join(home, '.memindex');
    const endpoint = resolveStatusEndpoint({ MEMINDEX_WORKER_PORT: String(userWorkerPort()) }, home);
    expect(endpoint.dataDir).toBe(dataDir);
    expect(endpoint.port).toBe(isolatedWorkerPort(dataDir));
  });
});
