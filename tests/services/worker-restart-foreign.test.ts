import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';
import { stopForeignWorker, stopStaleUnlabelledWorker } from '../../src/services/restart-verify.js';
import { removeTree } from '../../src/shared/safe-remove.js';

let root: string;
let fixtureHome: string;
let previousHome: string | undefined;
let child: ChildProcess | null = null;

// Stands in for a stray worker: answers /api/health on a free port, naming its folder if it has one.
async function startWorkerLookalike(dataDir: string | undefined, version = '0.0.1-old'): Promise<{ port: number; pid: number }> {
  const script = `
    const server = require('http').createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', pid: process.pid, version: ${JSON.stringify(version)}, dataDir: ${JSON.stringify(dataDir ?? null)} ?? undefined }));
    });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `;
  child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
  const port = await new Promise<number>((resolve, reject) => {
    child!.stdout!.once('data', chunk => resolve(Number(String(chunk).trim())));
    child!.once('exit', code => reject(new Error(`lookalike exited early (${code})`)));
  });
  return { port, pid: child.pid! };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'restart-foreign-'));
  // The persistent-folder case needs a disposable home outside the OS temp root.
  fixtureHome = mkdtempSync(join(import.meta.dir, '../..', '.restart-home-'));
  previousHome = process.env.HOME;
  process.env.HOME = fixtureHome;
});

afterEach(() => {
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  child = null;
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  removeTree(fixtureHome, join(import.meta.dir, '../..'));
  rmSync(root, { recursive: true, force: true });
});

describe('restart replaces a worker that writes to another data folder', () => {
  it('stops the foreign worker by pid and frees the port, whatever its version', async () => {
    const foreignDir = join(root, 'grok-live', '.memindex');
    const { port, pid } = await startWorkerLookalike(foreignDir);
    const exited = new Promise(resolve => child!.once('exit', resolve));

    const result = await stopForeignWorker(port, join(root, '.memindex'), { portFreeTimeoutMs: 5000 });

    expect(result).toEqual({ foreign: true, pid, dataDir: foreignDir, stopped: true });
    await exited;
  });

  it('kills only the process it read from health, checked by its start token', async () => {
    const { port, pid } = await startWorkerLookalike(join(root, 'grok-live', '.memindex'));
    const seen: Array<{ pid: number; token: string | null }> = [];

    await stopForeignWorker(port, join(root, '.memindex'), {
      killTree: async (target, token) => { seen.push({ pid: target, token }); child!.kill('SIGKILL'); },
      portFreeTimeoutMs: 5000,
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]!.pid).toBe(pid);
    expect(typeof seen[0]!.token).toBe('string');
  });

  it('leaves a worker on a real folder running and says why', async () => {
    const customDir = join(homedir(), 'custom-memindex');
    const { port, pid } = await startWorkerLookalike(customDir);
    let killed = false;

    const result = await stopForeignWorker(port, join(root, '.memindex'), { killTree: async () => { killed = true; } });

    expect(result).toEqual({ foreign: true, pid, dataDir: customDir, stopped: false, reason: 'not-temporary' });
    expect(killed).toBe(false);
    expect(child!.exitCode).toBeNull();
  });

  it('leaves a worker on our own folder to the normal handoff', async () => {
    const ownDir = join(root, '.memindex');
    const { port } = await startWorkerLookalike(ownDir);
    let killed = false;

    const result = await stopForeignWorker(port, ownDir, { killTree: async () => { killed = true; } });

    expect(result).toEqual({ foreign: false });
    expect(killed).toBe(false);
    expect(child!.exitCode).toBeNull();
  });

  it('reports a foreign worker it cannot stop instead of claiming success', async () => {
    const { port } = await startWorkerLookalike(join(root, 'elsewhere'));

    const result = await stopForeignWorker(port, join(root, '.memindex'), {
      killTree: async () => {},
      portFreeTimeoutMs: 300,
    });

    expect(result).toMatchObject({ foreign: true, stopped: false });
  });
});

describe('restart replaces an older worker that cannot say where it writes', () => {
  it('stops one of another version that reports no data folder', async () => {
    const { port, pid } = await startWorkerLookalike(undefined, '0.0.1-old');
    const exited = new Promise(resolve => child!.once('exit', resolve));

    const result = await stopStaleUnlabelledWorker(port, '9.9.9', { portFreeTimeoutMs: 5000 });

    expect(result).toEqual({ stale: true, pid, version: '0.0.1-old', stopped: true });
    await exited;
  });

  it('leaves one of our own version, or one that names its folder, alone', async () => {
    let killed = false;
    const deps = { killTree: async () => { killed = true; } };

    const same = await startWorkerLookalike(undefined, '9.9.9');
    expect(await stopStaleUnlabelledWorker(same.port, '9.9.9', deps)).toEqual({ stale: false });
    child!.kill('SIGKILL');

    const labelled = await startWorkerLookalike(join(root, '.memindex'), '0.0.1-old');
    expect(await stopStaleUnlabelledWorker(labelled.port, '9.9.9', deps)).toEqual({ stale: false });
    expect(killed).toBe(false);
  });
});
