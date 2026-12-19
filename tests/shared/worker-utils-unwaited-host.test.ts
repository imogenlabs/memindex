import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';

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
