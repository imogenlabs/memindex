import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

import * as cliTelemetry from '../../src/services/telemetry/cli-telemetry.js';
import { resolveDataDir } from '../../src/shared/paths.js';
import {
  UNWAITED_HOOK_WORKER_BUDGET_MS,
  unwaitedHookDeadline,
  unwaitedHookWorkerOptions,
} from '../../src/shared/host-hook-limits.js';

const failuresPath = () => join(resolveDataDir(), 'state', 'hook-failures.json');

async function importWorkerUtilsFresh() {
  return import(`../../src/shared/worker-utils.js?worker-utils-unwaited-host=${Date.now()}-${Math.random()}`);
}

// A worker that answers health and opens the ready stream but never says "ready":
// the state a freshly rebooted machine is in while the worker boots.
function startBootingWorker(): { port: number; stop: () => void } {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === '/api/health') return Response.json({ status: 'ok', version: '0.0.0', initialized: false });
      if (path === '/api/ready') {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: phase\ndata: {"phase":"booting"}\n\n'));
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response('booting', { status: 503 });
    },
  });
  return { port: server.port as number, stop: () => { void server.stop(true); } };
}

describe('hosts that do not wait for hooks', () => {
  const savedPort = process.env.MEMINDEX_WORKER_PORT;
  const savedTelemetry = process.env.MEMINDEX_TELEMETRY;
  let worker: ReturnType<typeof startBootingWorker>;

  beforeEach(() => {
    process.env.MEMINDEX_TELEMETRY = '0';
    mkdirSync(join(resolveDataDir(), 'state'), { recursive: true });
    if (existsSync(failuresPath())) rmSync(failuresPath());
    worker = startBootingWorker();
    process.env.MEMINDEX_WORKER_PORT = String(worker.port);
  });

  afterEach(() => {
    worker.stop();
    if (savedPort === undefined) delete process.env.MEMINDEX_WORKER_PORT;
    else process.env.MEMINDEX_WORKER_PORT = savedPort;
    if (savedTelemetry === undefined) delete process.env.MEMINDEX_TELEMETRY;
    else process.env.MEMINDEX_TELEMETRY = savedTelemetry;
  });

  it('gives up on a booting worker within the short budget and counts the outage', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    workerUtils.resetWorkerUnreachableState();

    const startedAt = Date.now();
    const result = await workerUtils.executeWithWorkerFallback(
      '/api/sessions/init',
      'POST',
      {},
      unwaitedHookWorkerOptions(Date.now() + UNWAITED_HOOK_WORKER_BUDGET_MS),
    );
    const elapsedMs = Date.now() - startedAt;

    expect(workerUtils.isWorkerFallback(result)).toBe(true);
    expect(elapsedMs).toBeLessThan(UNWAITED_HOOK_WORKER_BUDGET_MS + 700);
    const state = JSON.parse(await Bun.file(failuresPath()).text());
    expect(state.consecutiveFailures).toBe(1);
  });

  it('keeps a bounded call silent when the caller did not ask for outage reporting', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    workerUtils.resetWorkerUnreachableState();

    const result = await workerUtils.executeWithWorkerFallback('/api/sessions/init', 'POST', {}, {
      workerStartupTimeoutMs: 400,
      timeoutMs: 400,
    });

    expect(workerUtils.isWorkerFallback(result)).toBe(true);
    expect(existsSync(failuresPath())).toBe(false);
  });

  it('counts a spent budget as an outage when outage reporting is on', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    workerUtils.resetWorkerUnreachableState();

    const result = await workerUtils.executeWithWorkerFallback('/api/context/inject', 'GET', undefined, {
      workerStartupTimeoutMs: 1000,
      timeoutMs: 1000,
      deadlineEpochMs: Date.now() - 1,
      reportOutage: true,
    });

    expect(result).toMatchObject({ reason: 'worker_budget_exhausted' });
    expect(JSON.parse(await Bun.file(failuresPath()).text()).consecutiveFailures).toBe(1);
  });

  it('gives legacy readiness polling only the budget the ready stream left', async () => {
    const legacy = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === '/api/ready') {
          await Bun.sleep(700);
          return new Response('not found', { status: 404 });
        }
        return new Response('booting', { status: 503 });
      },
    });
    process.env.MEMINDEX_WORKER_PORT = String(legacy.port);
    try {
      const workerUtils = await importWorkerUtilsFresh();
      workerUtils.resetWorkerUnreachableState();
      const startedAt = Date.now();
      const result = await workerUtils.executeWithWorkerFallback(
        '/api/sessions/init', 'POST', {}, unwaitedHookWorkerOptions(startedAt + UNWAITED_HOOK_WORKER_BUDGET_MS),
      );
      expect(workerUtils.isWorkerFallback(result)).toBe(true);
      // A second full budget after the 700 ms answer would end at 1900 ms.
      expect(Date.now() - startedAt).toBeLessThan(UNWAITED_HOOK_WORKER_BUDGET_MS + 450);
    } finally { void legacy.stop(true); }
  });

  it('counts an outage when the budget runs out right after the worker reports ready', async () => {
    const realNow = Date.now.bind(Date);
    let clockShiftMs = 0;
    let requestsAfterReady = 0;
    const readyWorker = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        if (new URL(req.url).pathname !== '/api/ready') {
          requestsAfterReady++;
          return Response.json({});
        }
        clockShiftMs = 60_000;
        return new Response('event: phase\ndata: {"phase":"ready"}\n\n', { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    process.env.MEMINDEX_WORKER_PORT = String(readyWorker.port);
    const workerUtils = await importWorkerUtilsFresh();
    workerUtils.resetWorkerUnreachableState();
    const clock = spyOn(Date, 'now').mockImplementation(() => realNow() + clockShiftMs);
    try {
      const result = await workerUtils.executeWithWorkerFallback(
        '/api/sessions/init', 'POST', {}, unwaitedHookWorkerOptions(Date.now() + UNWAITED_HOOK_WORKER_BUDGET_MS),
      );
      expect(result).toMatchObject({ reason: 'worker_budget_exhausted' });
      expect(requestsAfterReady).toBe(0);
      expect(JSON.parse(await Bun.file(failuresPath()).text()).consecutiveFailures).toBe(1);
    } finally { clock.mockRestore(); void readyWorker.stop(true); }
  });

  it('does not wait for telemetry when a call under a deadline trips the outage notice', async () => {
    const capture = spyOn(cliTelemetry, 'captureCliEvent').mockImplementation(() => new Promise<void>(() => {}));
    try {
      const startedAt = Date.now();
      for (let attempt = 0; attempt < 3; attempt++) {
        const workerUtils = await importWorkerUtilsFresh();
        workerUtils.resetWorkerUnreachableState();
        await workerUtils.executeWithWorkerFallback(
          '/api/sessions/init', 'POST', {}, unwaitedHookWorkerOptions(Date.now() - 1),
        );
      }
      expect(Date.now() - startedAt).toBeLessThan(2_000);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(JSON.parse(await Bun.file(failuresPath()).text())).toMatchObject({ consecutiveFailures: 3, thresholdTripped: true });
    } finally { capture.mockRestore(); }
  });

  it('does not wait out a failure lock another hook holds when under a deadline', async () => {
    const lockPath = join(resolveDataDir(), 'state', 'hook-failures.lock');
    writeFileSync(lockPath, JSON.stringify({ pid: 1, token: 'another-hook' }));
    const healthy = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: req => new URL(req.url).pathname === '/api/ready'
        ? new Response('event: phase\ndata: {"phase":"ready"}\n\n', { headers: { 'content-type': 'text/event-stream' } })
        : Response.json({ ok: true }),
    });
    try {
      const workerUtils = await importWorkerUtilsFresh();
      workerUtils.resetWorkerUnreachableState();
      const startedAt = Date.now();
      await workerUtils.executeWithWorkerFallback('/api/x', 'POST', {}, unwaitedHookWorkerOptions(Date.now() - 1));
      await workerUtils.consumeWorkerOutageNotice('locked-session', { bounded: true });
      expect(Date.now() - startedAt).toBeLessThan(700);

      process.env.MEMINDEX_WORKER_PORT = String(healthy.port);
      const fresh = await importWorkerUtilsFresh();
      const healthyStartedAt = Date.now();
      await fresh.executeWithWorkerFallback('/api/x', 'POST', {}, unwaitedHookWorkerOptions(Date.now() + UNWAITED_HOOK_WORKER_BUDGET_MS));
      expect(Date.now() - healthyStartedAt).toBeLessThan(UNWAITED_HOOK_WORKER_BUDGET_MS + 400);
      expect(existsSync(lockPath)).toBe(true);
    } finally {
      void healthy.stop(true);
      rmSync(lockPath, { force: true });
    }
  });
});

describe('unwaitedHookDeadline', () => {
  it('sets one short deadline for Antigravity and shares it across calls', () => {
    const input: { platform: string; hookDeadlineEpochMs?: number } = { platform: 'antigravity-cli' };
    const first = unwaitedHookDeadline(input, 10_000);
    expect(first).toBe(10_000 + UNWAITED_HOOK_WORKER_BUDGET_MS);
    expect(unwaitedHookDeadline(input, 99_999)).toBe(first);
  });

  it('leaves hosts that wait for their hooks alone', () => {
    for (const platform of ['claude-code', 'codex', 'gemini', undefined]) {
      expect(unwaitedHookDeadline({ platform })).toBeUndefined();
    }
  });

  it('keeps the whole worker budget under two seconds', () => {
    expect(UNWAITED_HOOK_WORKER_BUDGET_MS).toBeLessThanOrEqual(1500);
  });
});
