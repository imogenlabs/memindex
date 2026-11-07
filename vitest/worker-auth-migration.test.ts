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
let received: { url?: string; secret?: string };

beforeEach(async () => {
  mkdirSync(fixtureRoot, { recursive: true });
  dataDir = mkdtempSync(path.join(fixtureRoot, 'migration-'));
  vi.stubEnv('MEMINDEX_DATA_DIR', dataDir);
  vi.stubEnv('MEMINDEX_WORKER_HOST', '127.0.0.1');
  received = {};
  server = createServer((req, res) => {
    received = { url: req.url, secret: req.headers['x-memindex-secret'] as string | undefined };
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
  it.each(['stop', 'restart'] as const)('keeps native %s working before a secret exists, for the worker the PID file names', async reason => {
    expect(existsSync(path.join(dataDir, 'worker-secret'))).toBe(false);
    expect(await httpShutdown(port, reason, () => ({ port }))).toBe(true);
    expect(received.url).toBe(reason === 'restart' ? '/api/admin/shutdown?reason=restart' : '/api/admin/shutdown');
    expect(received.secret).toBe(readWorkerSecret(dataDir));
  });

  it('sends no shutdown and no secret to a listener that neither the PID file names nor proves itself', async () => {
    expect(await httpShutdown(port, 'stop', () => null)).toBe(false);
    expect(received.url?.startsWith('/api/health?challenge=')).toBe(true);
    expect(received.secret).toBeUndefined();
  });

  it('lets the installer stop the old worker before overwriting its files', async () => {
    expect(existsSync(path.join(dataDir, 'worker-secret'))).toBe(false);
    const result = await shutdownWorkerAndWait(port, 0, {
      readOwnedWorker: () => ({ pid: 4242, port, startedAt: new Date().toISOString() }),
      readAnsweringWorkerPid: async () => null,
      isOwnedWorkerAlive: () => false,
      probePort: async () => 'refused',
    });
    expect(result).toEqual({ workerWasRunning: true, stopped: true });
    expect(received.url).toBe('/api/admin/shutdown');
    expect(received.secret).toBe(readWorkerSecret(dataDir));
  });
});
