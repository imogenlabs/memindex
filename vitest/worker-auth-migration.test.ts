import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { httpShutdown } from '../src/services/infrastructure/HealthMonitor';
import { shutdownWorkerAndWait } from '../src/services/install/shutdown-helper';
import { readWorkerSecret } from '../src/shared/worker-auth';

const fixtureRoot = path.resolve('.scratch/auth-tests');
let dataDir: string;
let server: Server;
let port: number;
let received: Array<{ url?: string; secret?: string }>;
let stopped: number[];
const stopByPid = (worker: { pid: number }) => { stopped.push(worker.pid); return true; };
const oldWorker = () => ({ pid: 4242, port, startedAt: new Date().toISOString() });

beforeEach(async () => {
  mkdirSync(fixtureRoot, { recursive: true });
  dataDir = mkdtempSync(path.join(fixtureRoot, 'migration-'));
  vi.stubEnv('MEMINDEX_DATA_DIR', dataDir);
  vi.stubEnv('MEMINDEX_WORKER_HOST', '127.0.0.1');
  received = [];
  stopped = [];
  server = createServer((req, res) => {
    received.push({ url: req.url, secret: req.headers['x-memindex-secret'] as string | undefined });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  vi.unstubAllEnvs();
});

describe('shutdown during the first secret upgrade', () => {
  it.each(['stop', 'restart'] as const)('stops a worker from before the challenge by its PID for %s, and sends its port no secret', async reason => {
    expect(existsSync(path.join(dataDir, 'worker-secret'))).toBe(false);
    expect(await httpShutdown(port, reason, oldWorker, stopByPid)).toBe(false);
    expect(stopped).toEqual([4242]);
    expect(received.every(request => request.url?.startsWith('/api/health?challenge=') && request.secret === undefined)).toBe(true);
  });

  it('sends no shutdown and no secret to a listener that neither the PID file names nor proves itself', async () => {
    expect(await httpShutdown(port, 'stop', () => null, stopByPid)).toBe(false);
    expect(stopped).toEqual([]);
    expect(received.map(request => request.url?.startsWith('/api/health?challenge='))).toEqual([true]);
    expect(received[0].secret).toBeUndefined();
  });

  it('lets the installer stop the old worker before overwriting its files', async () => {
    expect(existsSync(path.join(dataDir, 'worker-secret'))).toBe(false);
    let alive = true;
    const result = await shutdownWorkerAndWait(port, 1000, {
      readOwnedWorker: oldWorker,
      readAnsweringWorkerPid: async () => alive ? 4242 : null,
      isOwnedWorkerAlive: () => alive,
      probePort: async () => alive ? 'open' : 'refused',
      stopOwnedWorker: worker => { alive = false; return stopByPid(worker); },
    });
    expect(result).toEqual({ workerWasRunning: true, stopped: true });
    expect(stopped).toEqual([4242]);
    expect(received.some(request => request.url === '/api/admin/shutdown' || request.secret !== undefined)).toBe(false);
  });

  it.each([
    ['nothing answers on its port', null],
    ['another process answers on its port', 5151],
  ])('leaves the recorded worker alone when %s', async (_case, answeringPid) => {
    const result = await shutdownWorkerAndWait(port, 0, {
      readOwnedWorker: oldWorker,
      readAnsweringWorkerPid: async () => answeringPid,
      isOwnedWorkerAlive: () => true,
      probePort: async () => 'open',
      stopOwnedWorker: stopByPid,
    });
    expect(result).toEqual({ workerWasRunning: true, stopped: false, blocker: { kind: 'worker-still-running', pid: 4242 } });
    expect(stopped).toEqual([]);
    expect(received.some(request => request.url === '/api/admin/shutdown' || request.secret !== undefined)).toBe(false);
  });
});
