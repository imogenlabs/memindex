import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { createServer, type Server, type Socket } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { SPOOL_NUDGE_TIMEOUT_MS } from '../../../src/cli/spool-hook-event.js';

// Wall time includes filesystem and scheduler stalls. Check nonblocking worker
// behavior separately below, so this allowance cannot hide an awaited nudge.
const HOOK_WALL_TIME_BUDGET_MS = 1000;
const HOOK_SETTLE_SLACK_MS = 5000;

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const moduleUrl = (relativePath: string) => pathToFileURL(join(REPO_ROOT, relativePath)).href;

const tempDataDirs: string[] = [];
let blackHole: { server: Server; sockets: Socket[] } | null = null;

async function listen(server: Server): Promise<number> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port bound');
  return address.port;
}

async function closedPort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

async function blackHolePort(): Promise<number> {
  const sockets: Socket[] = [];
  const server = createServer(socket => { sockets.push(socket); });
  blackHole = { server, sockets };
  return listen(server);
}

interface HookTiming {
  handlerMs: number;
  throughNudgeSettleMs: number;
  workerRequestsPendingAtReturn: number;
  spooledToolUseIds: string[];
}

async function timeObservationHookInChild(workerPort: number, kind: 'observation' | 'summarize' = 'observation'): Promise<HookTiming> {
  const dataDir = mkdtempSync(join(tmpdir(), 'memindex-hook-spool-timing-'));
  tempDataDirs.push(dataDir);
  const source = `
    const { ${kind}Handler: observationHandler } = await import(${JSON.stringify(moduleUrl(`src/cli/handlers/${kind}.ts`))});
    const { settleHookSpoolNudges } = await import(${JSON.stringify(moduleUrl('src/cli/spool-hook-event.ts'))});
    const { HookSpool } = await import(${JSON.stringify(moduleUrl('src/shared/hook-spool.ts'))});
    // Observe the real network request, including its timeout/rejection, without
    // replacing the worker transport. Its settlement must follow hook return.
    const realFetch = globalThis.fetch;
    let workerRequestsPending = 0;
    globalThis.fetch = async (...args) => {
      if (!String(args[0]).startsWith('http://127.0.0.1:${workerPort}/')) return realFetch(...args);
      workerRequestsPending++;
      try { return await realFetch(...args); }
      finally { workerRequestsPending--; }
    };
    // The first call pays one-time startup work that a busy runner stretches past the
    // budget. Warm up once, untimed, so the timed call measures only whether the hook
    // waits on the worker.
    await observationHandler.execute({
      sessionId: 'timing-session',
      cwd: '/tmp/timing-project',
      platform: 'claude-code',
      toolName: 'Bash',
      toolInput: { command: 'pwd' },
      toolResponse: { stdout: '' },
      toolUseId: 'toolu_timing_warmup',
      turnId: 'toolu_timing_warmup',
      lastAssistantMessage: 'Warm up',
    });
    await settleHookSpoolNudges();
    const startedAt = performance.now();
    const result = await observationHandler.execute({
      sessionId: 'timing-session',
      cwd: '/tmp/timing-project',
      platform: 'claude-code',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolResponse: { stdout: '' },
      toolUseId: 'toolu_timing_1',
      turnId: 'toolu_timing_1',
      lastAssistantMessage: 'Finished task',
    });
    const handlerMs = performance.now() - startedAt;
    const workerRequestsPendingAtReturn = workerRequestsPending;
    await settleHookSpoolNudges();
    const throughNudgeSettleMs = performance.now() - startedAt;
    if (result.continue !== true) throw new Error('handler did not continue: ' + JSON.stringify(result));
    const spooledToolUseIds = new HookSpool().entries()
      .filter(entry => entry.kind === ${JSON.stringify(kind)})
      .map(entry => entry.payload.toolUseId ?? entry.payload.turnId)
      .filter(id => id !== 'toolu_timing_warmup');
    console.log(JSON.stringify({ handlerMs, throughNudgeSettleMs, workerRequestsPendingAtReturn, spooledToolUseIds }));
  `;
  const child = Bun.spawn([process.execPath, '-e', source], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      MEMINDEX_DATA_DIR: dataDir,
      MEMINDEX_WORKER_PORT: String(workerPort),
      MEMINDEX_WORKER_HOST: '127.0.0.1',
      MEMINDEX_TELEMETRY: '0',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`timing child exited ${exitCode}: ${stderr}`);
  const resultLine = stdout.trim().split('\n').pop() ?? '';
  return JSON.parse(resultLine) as HookTiming;
}

afterEach(async () => {
  if (blackHole) {
    blackHole.sockets.forEach(socket => socket.destroy());
    await new Promise<void>(resolve => blackHole!.server.close(() => resolve()));
    blackHole = null;
  }
  for (const dataDir of tempDataDirs.splice(0)) rmSync(dataDir, { recursive: true, force: true });
});

describe('observation hook wall time with the worker unavailable', () => {
  it(`returns in < ${HOOK_WALL_TIME_BUDGET_MS}ms when the worker port refuses connections, and the event is spooled`, async () => {
    const timing = await timeObservationHookInChild(await closedPort());

    expect(timing.handlerMs).toBeLessThan(HOOK_WALL_TIME_BUDGET_MS);
    expect(timing.spooledToolUseIds).toEqual(['toolu_timing_1']);
  });

  it(`returns in < ${HOOK_WALL_TIME_BUDGET_MS}ms when the worker accepts but never answers (wedged)`, async () => {
    const timing = await timeObservationHookInChild(await blackHolePort());

    expect(timing.workerRequestsPendingAtReturn).toBeGreaterThan(0);
    expect(timing.handlerMs).toBeLessThan(HOOK_WALL_TIME_BUDGET_MS);
    expect(timing.spooledToolUseIds).toEqual(['toolu_timing_1']);
  });

  it(`settles the nudge before exit within ${HOOK_SETTLE_SLACK_MS}ms when refused and within the nudge timeout plus ${HOOK_SETTLE_SLACK_MS}ms when wedged`, async () => {
    const refused = await timeObservationHookInChild(await closedPort());
    expect(refused.throughNudgeSettleMs).toBeLessThan(HOOK_SETTLE_SLACK_MS);

    const wedged = await timeObservationHookInChild(await blackHolePort());
    expect(wedged.throughNudgeSettleMs).toBeGreaterThanOrEqual(SPOOL_NUDGE_TIMEOUT_MS - 50);
    expect(wedged.throughNudgeSettleMs).toBeLessThan(SPOOL_NUDGE_TIMEOUT_MS + HOOK_SETTLE_SLACK_MS);
  });
});

describe('summary hook wall time with the worker unavailable', () => {
  for (const state of ['refused', 'wedged']) {
    it(`spools and returns in < ${HOOK_WALL_TIME_BUDGET_MS}ms when ${state}`, async () => {
      const timing = await timeObservationHookInChild(state === 'refused' ? await closedPort() : await blackHolePort(), 'summarize');
      if (state === 'wedged') expect(timing.workerRequestsPendingAtReturn).toBeGreaterThan(0);
      expect(timing.handlerMs).toBeLessThan(HOOK_WALL_TIME_BUDGET_MS);
      expect(timing.spooledToolUseIds).toEqual(['toolu_timing_1']);
      expect(timing.throughNudgeSettleMs).toBeLessThan(SPOOL_NUDGE_TIMEOUT_MS + HOOK_SETTLE_SLACK_MS);
    });
  }
});
