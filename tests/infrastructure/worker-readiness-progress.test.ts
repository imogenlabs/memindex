import { describe, expect, it } from 'bun:test';
import { waitForReadiness } from '../../src/services/infrastructure/HealthMonitor.js';
import { verifyRestartedWorker } from '../../src/services/restart-verify.js';
import { writePidFile } from '../../src/services/infrastructure/ProcessManager.js';
import { paths } from '../../src/shared/paths.js';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const waitOptions = { waitWhileInitializing: true, pollIntervalMs: 10 };

describe('worker initialization progress', () => {
  it('waits past the startup budget while initialization reports progress', async () => {
    let polls = 0;
    const messages: string[] = [];
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => {
      polls++;
      return polls < 12
        ? Response.json({ status: 'initializing' }, { status: 503 })
        : Response.json({ status: 'ready' });
    } });
    try {
      expect(await waitForReadiness(worker.port, 60, {
        ...waitOptions, onProgress: message => messages.push(message),
      })).toBe(true);
      expect(polls).toBe(12);
      expect(messages).toEqual(['Preparing your memory...']);
    } finally { worker.stop(true); }
  });

  it('reports an initialization failure after slow progress instead of waiting forever', async () => {
    let polls = 0;
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => {
      polls++;
      return Response.json(polls < 12
        ? { status: 'initializing' }
        : { status: 'failed', message: 'Could not upgrade memory' }, { status: 503 });
    } });
    try {
      // Twelve 100 ms polls run past the 1 s budget, so only the progress reports keep the wait
      // alive; each poll still has most of a second to answer on a slow test machine.
      await expect(waitForReadiness(worker.port, 1000, { ...waitOptions, pollIntervalMs: 100 }))
        .rejects.toThrow('Could not upgrade memory');
      expect(polls).toBe(12);
    } finally { worker.stop(true); }
  });

  it('bounds an unresponsive worker when no live process is known', async () => {
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('unavailable', { status: 503 }) });
    try {
      expect(await waitForReadiness(worker.port, 60, waitOptions)).toBe(false);
    } finally { worker.stop(true); }
  });

  it('waits through blocked HTTP while the owned worker process is alive', async () => {
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async () => {
      await sleep(180);
      return Response.json({ status: 'ready' });
    } });
    try {
      expect(await waitForReadiness(worker.port, 60, {
        ...waitOptions, isWorkerAlive: () => true,
      })).toBe(true);
    } finally { worker.stop(true); }
  });

  it('stops waiting when a previously live process exits without answering', async () => {
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('unavailable', { status: 503 }) });
    const started = Date.now();
    try {
      expect(await waitForReadiness(worker.port, 60, {
        ...waitOptions, isWorkerAlive: () => Date.now() - started < 180,
      })).toBe(false);
      expect(Date.now() - started).toBeLessThan(1000);
    } finally { worker.stop(true); }
  });

  it('keeps hook readiness calls bounded even when initialization continues', async () => {
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0,
      fetch: () => Response.json({ status: 'initializing' }, { status: 503 }),
    });
    try {
      expect(await waitForReadiness(worker.port, 60)).toBe(false);
    } finally { worker.stop(true); }
  });

  for (const fails of [false, true]) {
    it(`restart survives blocked HTTP before its first health response, then ${fails ? 'fails' : 'finishes'}`, async () => {
      const started = Date.now();
      const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async req => {
        if (Date.now() - started < 180) await sleep(180);
        if (new URL(req.url).pathname === '/api/health') return Response.json({ pid: process.pid, version: 'test' });
        return fails
          ? Response.json({ status: 'failed', message: 'Upgrade failed' }, { status: 503 })
          : Response.json({ status: 'ready' });
      } });
      const pidPath = paths.workerPid();
      const previous = existsSync(pidPath) ? readFileSync(pidPath) : null;
      writePidFile({ pid: process.pid, port: worker.port, startedAt: new Date().toISOString() });
      try {
        const result = await verifyRestartedWorker(worker.port, 11111, 'test', 60, {
          pollIntervalMs: 10, requestTimeoutMs: 50,
        });
        expect(result.ok).toBe(!fails);
        expect(Date.now() - started).toBeGreaterThanOrEqual(180);
        if (!result.ok) expect(result.lastObserved).toContain('Upgrade failed');
      } finally {
        if (previous) writeFileSync(pidPath, previous);
        else unlinkSync(pidPath);
        worker.stop(true);
      }
    });

    it(`restart waits for slow initialization to ${fails ? 'fail' : 'finish'} after proving the new process`, async () => {
      let polls = 0;
      const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => {
        if (new URL(req.url).pathname === '/api/health') return Response.json({ pid: 22222, version: 'test' });
        polls++;
        if (polls < 12) return Response.json({ status: 'initializing' }, { status: 503 });
        return fails
          ? Response.json({ status: 'failed', message: 'Upgrade failed' }, { status: 503 })
          : Response.json({ status: 'ready' });
      } });
      try {
        const result = await verifyRestartedWorker(worker.port, 11111, 'test', 60, {
          pollIntervalMs: 10, requestTimeoutMs: 50,
        });
        expect(result.ok).toBe(!fails);
        expect(polls).toBe(12);
        if (!result.ok) expect(result.lastObserved).toContain('Upgrade failed');
      } finally { worker.stop(true); }
    });
  }

  it('rejects a ready owned replacement that reports the wrong version', async () => {
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req =>
      new URL(req.url).pathname === '/api/health'
        ? Response.json({ pid: process.pid, version: 'wrong', initialized: true })
        : Response.json({ status: 'ready' }),
    });
    const pidPath = paths.workerPid();
    const previous = existsSync(pidPath) ? readFileSync(pidPath) : null;
    writePidFile({ pid: process.pid, port: worker.port, startedAt: new Date().toISOString() });
    try {
      const result = await verifyRestartedWorker(worker.port, 11111, 'test', 60, {
        pollIntervalMs: 10, requestTimeoutMs: 50,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.lastObserved).toContain('wrong');
    } finally {
      if (previous) writeFileSync(pidPath, previous);
      else unlinkSync(pidPath);
      worker.stop(true);
    }
  }, 2000);
});
