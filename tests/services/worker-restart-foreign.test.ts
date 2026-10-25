import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { stopForeignWorker } from '../../src/services/restart-verify.js';

let root: string;
let child: ChildProcess | null = null;

// Stands in for a stray test worker: answers /api/health on a free port with its own folder.
async function startWorkerLookalike(dataDir: string): Promise<{ port: number; pid: number }> {
  const script = `
    const server = require('http').createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', pid: process.pid, version: '0.0.1-old', dataDir: ${JSON.stringify(dataDir)} }));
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
});

afterEach(() => {
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  child = null;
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
