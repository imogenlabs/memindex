import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { createServer, type Server, type Socket } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { SPOOL_NUDGE_TIMEOUT_MS } from '../../../src/cli/spool-hook-event.js';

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
  nudgePendingAtHandlerReturn: boolean;
  nudgeSettledBeforeExit: boolean;
  nudgeMs: number;
  throughNudgeSettleMs: number;
  spooledToolUseIds: string[];
}

async function timeObservationHookInChild(workerPort: number): Promise<HookTiming> {
  const dataDir = mkdtempSync(join(tmpdir(), 'memindex-hook-spool-timing-'));
  tempDataDirs.push(dataDir);
  const source = `
    const { observationHandler } = await import(${JSON.stringify(moduleUrl('src/cli/handlers/observation.ts'))});
    const { settleHookSpoolNudges } = await import(${JSON.stringify(moduleUrl('src/cli/spool-hook-event.ts'))});
    const { HookSpool } = await import(${JSON.stringify(moduleUrl('src/shared/hook-spool.ts'))});
    const realFetch = globalThis.fetch;
    let nudgeStarted = false;
    let nudgeSettled = false;
    let nudgeMs = 0;
    globalThis.fetch = (input, init) => {
      const request = realFetch(input, init);
      if (String(input) !== 'http://127.0.0.1:${workerPort}/api/spool/nudge') return request;
      nudgeStarted = true;
      const startedAt = performance.now();
      return request.finally(() => {
        nudgeSettled = true;
        nudgeMs = performance.now() - startedAt;
      });
    };
    const startedAt = performance.now();
    const result = await observationHandler.execute({
      sessionId: 'timing-session',
      cwd: '/tmp/timing-project',
      platform: 'claude-code',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolResponse: { stdout: '' },
      toolUseId: 'toolu_timing_1',
    });
    const nudgePendingAtHandlerReturn = nudgeStarted && !nudgeSettled;
    await settleHookSpoolNudges();
    const throughNudgeSettleMs = performance.now() - startedAt;
    const nudgeSettledBeforeExit = nudgeSettled;
    if (result.continue !== true) throw new Error('handler did not continue: ' + JSON.stringify(result));
    const spooledToolUseIds = new HookSpool().entries()
      .filter(entry => entry.kind === 'observation')
      .map(entry => entry.payload.toolUseId);
    console.log(JSON.stringify({ nudgePendingAtHandlerReturn, nudgeSettledBeforeExit, nudgeMs, throughNudgeSettleMs, spooledToolUseIds }));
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

describe('observation hook with the worker unavailable', () => {
  it('returns before the refused worker nudge settles, and the event is spooled', async () => {
    const timing = await timeObservationHookInChild(await closedPort());

    expect(timing.nudgePendingAtHandlerReturn).toBe(true);
    expect(timing.spooledToolUseIds).toEqual(['toolu_timing_1']);
  });

  it('returns before the wedged worker nudge settles, and the event is spooled', async () => {
    const timing = await timeObservationHookInChild(await blackHolePort());

    expect(timing.nudgePendingAtHandlerReturn).toBe(true);
    expect(timing.spooledToolUseIds).toEqual(['toolu_timing_1']);
  });

  it(`settles the nudge before exit within ${HOOK_SETTLE_SLACK_MS}ms when refused and within the nudge timeout plus ${HOOK_SETTLE_SLACK_MS}ms when wedged`, async () => {
    const refused = await timeObservationHookInChild(await closedPort());
    expect(refused.nudgeSettledBeforeExit).toBe(true);
    expect(refused.throughNudgeSettleMs).toBeLessThan(HOOK_SETTLE_SLACK_MS);

    const wedged = await timeObservationHookInChild(await blackHolePort());
    expect(wedged.nudgeSettledBeforeExit).toBe(true);
    expect(wedged.nudgeMs).toBeGreaterThanOrEqual(SPOOL_NUDGE_TIMEOUT_MS - 50);
    expect(wedged.throughNudgeSettleMs).toBeLessThan(SPOOL_NUDGE_TIMEOUT_MS + HOOK_SETTLE_SLACK_MS);
  });
});
