import { describe, it, expect, afterEach } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  snapshotDescendants,
  survivingProcesses,
  describeProcesses,
  type ProcessIdentity,
} from './helpers/process-tree.js';

const RUN_GATE = process.env.MEMINDEX_TEST_CHROMA === '1';

function assertIsolatedDataDir(): void {
  const dataDir = process.env.MEMINDEX_DATA_DIR;
  if (!dataDir) {
    throw new Error(
      'MEMINDEX_DATA_DIR must be set before starting this process — refusing to run the recycle gate against the default data dir'
    );
  }
  fs.mkdirSync(dataDir, { recursive: true });
}

const FIXTURE_READY_TIMEOUT_MS = 600_000;
const RECYCLE_TIMEOUT_MS = 600_000;
const ORPHAN_SETTLE_TIMEOUT_MS = 30_000;

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures', 'stale-worker-host.ts');

interface FixtureHandle {
  child: ChildProcess;
  pid: number;
  port: number;
  chromaRootPid: number;
}

let active: FixtureHandle | null = null;

function bunExecutable(): string {
  return process.env.BUN_EXECUTABLE || process.execPath;
}

async function startFixture(): Promise<FixtureHandle> {
  const child = spawn(bunExecutable(), ['run', FIXTURE], {
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderr = '';
  child.stderr?.on('data', chunk => { stderr += String(chunk); });

  const ready = await new Promise<FixtureHandle>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`fixture did not become ready in ${FIXTURE_READY_TIMEOUT_MS}ms\n${stderr}`)),
      FIXTURE_READY_TIMEOUT_MS
    );
    let buffered = '';

    child.stdout?.on('data', chunk => {
      buffered += String(chunk);
      let newline: number;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line.startsWith('{')) continue;

        const payload = JSON.parse(line) as Record<string, unknown>;
        if (payload.event === 'ready') {
          clearTimeout(timer);
          resolve({
            child,
            pid: payload.pid as number,
            port: payload.port as number,
            chromaRootPid: payload.chromaRootPid as number,
          });
          return;
        }
        if (payload.event === 'error') {
          clearTimeout(timer);
          reject(new Error(`fixture failed: ${String(payload.message)}\n${stderr}`));
          return;
        }
      }
    });

    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`fixture exited early with code ${code}\n${stderr}`));
    });
  });

  active = ready;
  return ready;
}

async function waitForOrphansToClear(
  snapshot: ProcessIdentity[],
  timeoutMs: number
): Promise<ProcessIdentity[]> {
  const deadline = Date.now() + timeoutMs;
  let survivors = survivingProcesses(snapshot);
  while (survivors.length > 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    survivors = survivingProcesses(snapshot);
  }
  return survivors;
}

afterEach(async () => {
  const handle = active;
  active = null;
  if (!handle) return;

  const { killProcessTree } = await import('../../src/shared/kill-process-tree.js');
  await killProcessTree(handle.pid).catch(() => {});
  await killProcessTree(handle.chromaRootPid).catch(() => {});

  const { paths } = await import('../../src/shared/paths.js');
  const pidFile = paths.workerPid();
  if (fs.existsSync(pidFile)) {
    const info = JSON.parse(fs.readFileSync(pidFile, 'utf-8')) as { pid?: number };
    if (typeof info.pid === 'number' && info.pid !== handle.pid) {
      await killProcessTree(info.pid).catch(() => {});
    }
    fs.rmSync(pidFile, { force: true });
  }
});

describe.if(RUN_GATE)('worker recycle tears down the whole Chroma tree (#3482)', () => {
  it('leaves no orphaned uv/python descendants after the production recycle', async () => {
    assertIsolatedDataDir();
    const fixture = await startFixture();

    const snapshot = snapshotDescendants(fixture.pid);

    expect(snapshot.length).toBeGreaterThan(0);
    const names = snapshot.map(p => p.name.toLowerCase()).join(' ');
    expect(names).toMatch(/uv|python/);

    const { ensureWorkerRunning } = await import('../../src/shared/worker-utils.js');
    await ensureWorkerRunning();

    const survivors = await waitForOrphansToClear(snapshot, ORPHAN_SETTLE_TIMEOUT_MS);

    expect(
      survivors.length === 0,
      `orphaned descendants survived the worker recycle: ${describeProcesses(survivors)}`
    ).toBe(true);
  }, RECYCLE_TIMEOUT_MS);
});
