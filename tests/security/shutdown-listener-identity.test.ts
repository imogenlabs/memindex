import { afterEach, describe, expect, it } from 'bun:test';
import { unlinkSync } from 'node:fs';
import { paths } from '../../src/shared/paths.js';
import { getOrCreateWorkerSecret, workerIdentityProof, forgetVerifiedWorker, recordVerifiedWorker } from '../../src/shared/worker-auth.js';
import { httpShutdown } from '../../src/services/infrastructure/HealthMonitor.js';
import { shutdownWorkerAndWait } from '../../src/services/install/shutdown-helper.js';

const originalFetch = globalThis.fetch;
const port = 39991;
const secret = getOrCreateWorkerSecret();
let ours = false;
let owned = true;
let received: Array<{ path: string; secret: string | null }>;
let signalled: number[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  forgetVerifiedWorker();
  try { unlinkSync(paths.workerPid()); } catch {}
});

function listener() {
  received = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    received.push({ path: url.pathname, secret: new Headers(init?.headers).get('X-Memindex-Secret') });
    if (url.pathname === '/api/health') {
      const challenge = url.searchParams.get('challenge');
      return Response.json(ours && challenge ? { proof: workerIdentityProof(secret, challenge) } : {});
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
}

for (const command of ['worker stop/restart', 'installer/uninstaller']) describe(command, () => {
  async function stop() {
    signalled = [];
    const ownedWorker = () => owned ? { pid: process.pid, port, startedAt: 'fixture' } : null;
    const stopOwnedWorker = (worker: { pid: number }) => { signalled.push(worker.pid); return true; };
    if (command === 'worker stop/restart') return httpShutdown(port, 'stop', ownedWorker, stopOwnedWorker);
    return shutdownWorkerAndWait(port, 0, {
      readOwnedWorker: ownedWorker,
      isOwnedWorkerAlive: () => false,
      probePort: async () => 'open',
      readAnsweringWorkerPid: async () => owned ? process.pid : null,
      stopOwnedWorker,
    });
  }

  it('checks the listener again after a recently verified worker loses the port', async () => {
    owned = false;
    ours = false;
    listener();
    recordVerifiedWorker(`http://127.0.0.1:${port}`);
    recordVerifiedWorker(`http://localhost:${port}`);
    await stop();
    expect(received.length).toBeGreaterThan(0);
    expect(received.every(request => request.path === '/api/health' && request.secret === null)).toBe(true);
  });

  it('still shuts down a worker that answers a fresh challenge', async () => {
    owned = false;
    ours = true;
    listener();
    await stop();
    expect(received).toContainEqual({ path: '/api/admin/shutdown', secret });
    expect(received[0]).toEqual({ path: '/api/health', secret: null });
  });

  it('sends no secret to a listener that took the port from our own worker, and stops our worker by its PID', async () => {
    owned = true;
    ours = false;
    listener();
    await stop();
    expect(received.length).toBeGreaterThan(0);
    expect(received.every(request => request.path === '/api/health' && request.secret === null)).toBe(true);
    expect(signalled).toEqual([process.pid]);
  });

  it('shuts our own worker down over HTTP when it answers the challenge, without signalling it', async () => {
    owned = true;
    ours = true;
    listener();
    await stop();
    expect(received).toContainEqual({ path: '/api/admin/shutdown', secret });
    expect(signalled).toEqual([]);
  });
});
