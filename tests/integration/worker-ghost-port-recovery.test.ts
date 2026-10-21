import { describe, it, expect, afterEach } from 'bun:test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  snapshotDescendants,
  survivingProcesses,
  describeProcesses,
  reapSnapshottedDescendants,
  reapOwnedLiveTree,
  runForMatchingProcess,
  type ProcessIdentity,
} from './helpers/process-tree.js';
import { classifyPostKillState } from './helpers/ghost-state.js';

const RUN_GATE = process.env.MEMINDEX_TEST_CHROMA === '1';

const IS_WINDOWS = process.platform === 'win32';

const FIXTURE_READY_TIMEOUT_MS = 240_000;
const RECOVERY_TIMEOUT_MS = 600_000;
const GHOST_SETTLE_TIMEOUT_MS = 30_000;
const ORPHAN_SETTLE_TIMEOUT_MS = 30_000;

const ENSURE_STARTED_DEADLINE_MS = 300_000;

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures', 'ghost-worker-host.ts');

interface FixtureHandle {
  pid: number;
  startToken: string;
  port: number;
  chromaRootPid: number;
}

let active: FixtureHandle | null = null;
let spawnedFixturePid: number | null = null;
let spawnedFixtureToken: string | null = null;
let reportedPort: number | null = null;
let inflightEnsureStarted: Promise<unknown> | null = null;
let descendantSnapshot: ProcessIdentity[] = [];

function retainDescendants(target: ProcessIdentity[], entries: ProcessIdentity[]): void {
  for (const entry of entries) {
    if (!target.some(saved => saved.pid === entry.pid && saved.startToken === entry.startToken)) {
      target.push(entry);
    }
  }
}

function bunExecutable(): string {
  return process.env.BUN_EXECUTABLE || process.execPath;
}

function killProcessOnly(pid: number): void {
  try {
    execFileSync('taskkill', ['/F', '/PID', String(pid)], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 30_000,
    });
  } catch (error) {
    if ((error as { status?: number }).status !== 128) throw error;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function listeningOwnerPids(port: number): number[] {
  const stdout = execFileSync('netstat', ['-ano'], {
    encoding: 'utf-8',
    timeout: 15_000,
    windowsHide: true,
  });
  const owners = new Set<number>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    const fields = line.split(/\s+/);
    if (/^TCP\b/i.test(fields[0] ?? '')
      && (fields[1] ?? '').endsWith(`:${port}`)
      && fields[3] === 'LISTENING') {
      const pid = Number.parseInt(fields[4] ?? '', 10);
      if (Number.isInteger(pid) && pid > 0) owners.add(pid);
    }
  }
  return [...owners];
}

async function withDeadline<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out waiting for: ${label}`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for: ${label}`);
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

function readJsonLines(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf-8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('{'));
}

function readFileOrEmpty(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '(missing)';
}

async function startFixture(): Promise<FixtureHandle> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-fixture-'));
  const stdoutFile = path.join(dir, 'out.txt');
  const stderrFile = path.join(dir, 'err.txt');
  const eventsFile = path.join(dir, 'events.jsonl');
  const pidFile = path.join(dir, 'fixture.pid');

  const command =
    `$p = Start-Process -FilePath '${bunExecutable().replace(/'/g, "''")}' ` +
    `-ArgumentList @('run', '${FIXTURE.replace(/'/g, "''")}', '${eventsFile.replace(/'/g, "''")}') ` +
    `-WorkingDirectory '${process.cwd().replace(/'/g, "''")}' ` +
    `-RedirectStandardOutput '${stdoutFile.replace(/'/g, "''")}' ` +
    `-RedirectStandardError '${stderrFile.replace(/'/g, "''")}' -PassThru; ` +
    `Set-Content -Path '${pidFile.replace(/'/g, "''")}' -Value $p.Id`;

  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    stdio: 'ignore',
    windowsHide: true,
  });

  const spawnedPid = Number.parseInt(readFileOrEmpty(pidFile).trim(), 10);
  if (!Number.isInteger(spawnedPid) || spawnedPid <= 0) {
    throw new Error(`fixture Start-Process returned an invalid pid: ${spawnedPid}`);
  }
  spawnedFixturePid = spawnedPid;

  const startedAt = Date.now();
  const deadline = startedAt + FIXTURE_READY_TIMEOUT_MS;
  let lastStage = '(none)';
  let lastReportAt = startedAt;
  let processedEventLines = 0;

  while (Date.now() < deadline) {
    const eventLines = readJsonLines(eventsFile);
    for (const line of eventLines.slice(processedEventLines)) {
      const payload = JSON.parse(line) as Record<string, unknown>;
      if (payload.event === 'progress') {
        lastStage = `${String(payload.stage)}@${String(payload.elapsedMs)}ms`;
        if (typeof payload.port === 'number') reportedPort = payload.port;
        if (spawnedFixtureToken) {
          retainDescendants(descendantSnapshot, snapshotDescendants(spawnedPid, spawnedFixtureToken));
        }
        continue;
      }
      if (payload.event === 'spawned') {
        if (payload.pid !== spawnedPid || typeof payload.startToken !== 'string' || !payload.startToken) {
          throw new Error('fixture spawned event has an invalid pid or start token');
        }
        spawnedFixtureToken = payload.startToken;
        continue;
      }
      if (payload.event === 'ready') {
        if (payload.pid !== spawnedPid || typeof payload.startToken !== 'string' || !payload.startToken) {
          throw new Error('fixture ready event has an invalid pid or start token');
        }
        if (spawnedFixtureToken && spawnedFixtureToken !== payload.startToken) {
          throw new Error('fixture start token changed between spawned and ready');
        }
        spawnedFixtureToken = payload.startToken;
        const handle: FixtureHandle = {
          pid: spawnedPid,
          startToken: payload.startToken,
          port: payload.port as number,
          chromaRootPid: payload.chromaRootPid as number,
        };
        active = handle;
        retainDescendants(descendantSnapshot, snapshotDescendants(handle.pid, handle.startToken));
        console.log(`[ghost-gate] fixture ready after ${Date.now() - startedAt}ms: ${JSON.stringify(handle)}`);
        return handle;
      }
      if (payload.event === 'error') {
        throw new Error(`fixture failed: ${String(payload.message)}`);
      }
    }
    processedEventLines = eventLines.length;

    if (!processExists(spawnedPid)) {
      throw new Error(
        `fixture exited early (pid ${spawnedPid})\n--- events ---\n${readFileOrEmpty(eventsFile)}\n--- stderr ---\n${readFileOrEmpty(stderrFile)}`
      );
    }

    if (Date.now() - lastReportAt >= 15_000) {
      lastReportAt = Date.now();
      console.log(
        `[ghost-gate] waiting for fixture ready: elapsed=${Date.now() - startedAt}ms lastStage=${lastStage}`
      );
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(
    `fixture did not become ready in ${FIXTURE_READY_TIMEOUT_MS}ms (lastStage=${lastStage})\n` +
      `--- events ---\n${readFileOrEmpty(eventsFile)}\n` +
      `--- stdout ---\n${readFileOrEmpty(stdoutFile)}\n` +
      `--- stderr ---\n${readFileOrEmpty(stderrFile)}`
  );
}

function assertIsolatedDataDir(): void {  const dataDir = process.env.MEMINDEX_DATA_DIR;
  if (!dataDir) {
    throw new Error(
      'MEMINDEX_DATA_DIR must be set before starting this process — refusing to run the ghost recovery gate against the default data dir'
    );
  }
  fs.mkdirSync(dataDir, { recursive: true });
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
  if (inflightEnsureStarted) {
    await Promise.race([
      inflightEnsureStarted.catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 15_000)),
    ]);
    inflightEnsureStarted = null;
  }

  const handle = active;
  active = null;
  const detachedPid = spawnedFixturePid;
  spawnedFixturePid = null;
  const detachedToken = spawnedFixtureToken;
  spawnedFixtureToken = null;
  const fixturePort = handle?.port ?? reportedPort;
  reportedPort = null;
  const snapshot = descendantSnapshot;
  descendantSnapshot = [];
  if (!handle && detachedPid === null) return;

  const cleanupErrors: string[] = [];
  const cleanupSnapshots = [...snapshot];
  const retainCleanupDescendants = (children: ProcessIdentity[]): void => {
    retainDescendants(cleanupSnapshots, children);
  };
  const recordError = (stage: string, error: unknown): void => {
    cleanupErrors.push(`${stage}: ${error instanceof Error ? error.message : String(error)}`);
  };
  if (handle && processExists(handle.pid)) {
    try {
      if (reapOwnedLiveTree(handle.pid, handle.startToken, killProcessOnly, undefined, undefined, retainCleanupDescendants) === null) {
        cleanupErrors.push(`fixture pid ${handle.pid} is alive without a matching start token`);
      }
    } catch (error) {
      recordError('fixture root', error);
    }
  } else if (detachedPid !== null && processExists(detachedPid)) {
    try {
      if (reapOwnedLiveTree(detachedPid, detachedToken, killProcessOnly, undefined, undefined, retainCleanupDescendants) === null) {
        cleanupErrors.push(`failed-readiness fixture pid ${detachedPid} is alive without a matching start token`);
      }
    } catch (error) {
      recordError('failed-readiness fixture root', error);
    }
  }

  const { paths } = await import('../../src/shared/paths.js');

  const killPidFileWorker = async (): Promise<void> => {
    const pidFile = paths.workerPid();
    if (!fs.existsSync(pidFile)) return;
    try {
      const info = JSON.parse(fs.readFileSync(pidFile, 'utf-8')) as { pid?: number; startToken?: string };
      if (typeof info.pid === 'number' && info.pid !== handle?.pid && info.pid !== detachedPid && processExists(info.pid)) {
        if (reapOwnedLiveTree(info.pid, info.startToken, killProcessOnly, undefined, undefined, retainCleanupDescendants) === null) {
          cleanupErrors.push(`pid-file worker ${info.pid} is alive without a matching start token`);
        }
      }
    } catch (error) {
      recordError('pid-file worker', error);
    } finally {
      fs.rmSync(pidFile, { force: true });
    }
  };
  await killPidFileWorker();

  try {
    reapSnapshottedDescendants(snapshot);
  } catch (error) {
    recordError('snapshotted descendants', error);
  }

  if (fixturePort !== null) {
    const { reclaimGhostListeningPort } = await import('../../src/shared/port-reclaim.js');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (listeningOwnerPids(fixturePort).length === 0) break;
        await reclaimGhostListeningPort(fixturePort);
        await new Promise(resolve => setTimeout(resolve, 2_000));
        await killPidFileWorker();
      } catch (error) {
        recordError('port sweep', error);
      }
    }
  }

  const remaining = await waitForOrphansToClear(cleanupSnapshots, 5_000);
  if (remaining.length > 0) {
    cleanupErrors.push(`fixture or replacement sidecars survived teardown: ${describeProcesses(remaining)}`);
  }
  if (cleanupErrors.length > 0) throw new Error(cleanupErrors.join('\n'));
});

describe.if(RUN_GATE && IS_WINDOWS)('worker recovers from a ghost listener left by an out-of-band kill', () => {
  it('reclaims the dead worker\'s sidecar chain and starts a new worker', async () => {
    assertIsolatedDataDir();
    const fixture = await startFixture();

    const snapshot = descendantSnapshot;
    expect(snapshot.length).toBeGreaterThan(0);
    const names = snapshot.map(p => p.name.toLowerCase()).join(' ');
    expect(names).toMatch(/uv|python/);

    const killStartedAt = Date.now();
    console.log(`[ghost-gate] killing fixture pid=${fixture.pid} out-of-band (taskkill /F /PID, no /T)`);
    expect(
      await runForMatchingProcess(fixture.pid, fixture.startToken, killProcessOnly),
      'fixture PID must still carry its recorded start token before taskkill'
    ).toBe(true);
    console.log(`[ghost-gate] taskkill returned after ${Date.now() - killStartedAt}ms`);
    await waitFor(
      () => !processExists(fixture.pid),
      30_000,
      `fixture process ${fixture.pid} to die`
    );
    console.log(`[ghost-gate] fixture pid=${fixture.pid} is gone ${Date.now() - killStartedAt}ms after the kill`);

    let ownerUnderDeadPid = false;
    let reportedOwners = false;
    const settleDeadline = Date.now() + GHOST_SETTLE_TIMEOUT_MS;
    while (Date.now() < settleDeadline) {
      const owners = listeningOwnerPids(fixture.port);
      if (!reportedOwners && owners.length > 0) {
        reportedOwners = true;
        console.log(`[ghost-gate] port ${fixture.port} owners after the kill: [${owners.join(',')}] (fixture was ${fixture.pid})`);
      }
      if (owners.length > 0 && owners.every(owner => owner === fixture.pid) && !processExists(fixture.pid)) {
        ownerUnderDeadPid = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const survivorsAfterKill = survivingProcesses(snapshot);
    const finalOwners = listeningOwnerPids(fixture.port);
    const state = classifyPostKillState({
      fixturePid: fixture.pid,
      fixtureAlive: processExists(fixture.pid),
      portOwners: finalOwners,
      chainSurvived: survivorsAfterKill.length > 0,
    });
    if (state.kind === 'runtime-capability-skip') {
      console.log(
        `[ghost-gate] no ghost after the out-of-band kill: port ${fixture.port} is free and the verified sidecar chain ` +
          `survived (${describeProcesses(survivorsAfterKill)}). This runtime does not inherit the listening socket into ` +
          'sidecar children (bun >= 1.4), so the ghost-listener scenario cannot be constructed here — skipping the ' +
          'recovery assertions. On bun <= 1.3 the scenario does form and the assertions below run.'
      );
      return;
    }
    if (state.kind === 'malformed') {
      const describeOwner = (pid: number) => `${pid}${processExists(pid) ? ' (alive)' : ' (dead)'}`;
      expect(
        state.kind,
        `post-kill state is malformed (${state.reason}): port ${fixture.port} owners=` +
          `[${finalOwners.map(describeOwner).join(',')}] (fixture was ${fixture.pid}), sidecar chain ` +
          `${survivorsAfterKill.length > 0 ? 'survived' : 'died'} ` +
          `(${describeProcesses(survivorsAfterKill.length > 0 ? survivorsAfterKill : snapshot)}). ` +
          'Not the bun >= 1.4 capability signature — failing instead of skipping, because these ' +
          'states would pass the gate without exercising recovery.'
      ).toBe('ghost');
    }
    expect(ownerUnderDeadPid, 'port must be LISTENING under the dead fixture PID (ghost)').toBe(true);
    expect(processExists(fixture.pid)).toBe(false);
    expect(
      survivorsAfterKill.length > 0,
      `sidecar chain must survive the out-of-band kill: ${describeProcesses(snapshot)}`
    ).toBe(true);
    console.log(`[ghost-gate] ghost confirmed: port LISTENING under dead pid=${fixture.pid}; survivors: ${describeProcesses(survivorsAfterKill)}`);

    const { ensureWorkerStarted } = await import('../../src/services/worker-spawner.js');
    const { resolveWorkerScriptPath } = await import('../../src/shared/worker-utils.js');
    const scriptPath = resolveWorkerScriptPath();
    expect(scriptPath).not.toBeNull();
    console.log(`[ghost-gate] driving production ensureWorkerStarted() on port ${fixture.port}`);
    const startedAt = Date.now();
    inflightEnsureStarted = ensureWorkerStarted(fixture.port, scriptPath!);
    const result = await withDeadline(inflightEnsureStarted, ENSURE_STARTED_DEADLINE_MS, 'ensureWorkerStarted');
    inflightEnsureStarted = null;
    console.log(`[ghost-gate] ensureWorkerStarted returned '${result}' after ${Date.now() - startedAt}ms`);
    expect(result, `ensureWorkerStarted must not give up on a reclaimable ghost (was: ${result})`).not.toBe('dead');

    const orphans = await waitForOrphansToClear(snapshot, ORPHAN_SETTLE_TIMEOUT_MS);
    expect(
      orphans.length === 0,
      `sidecar descendants survived the ghost reclaim: ${describeProcesses(orphans)}`
    ).toBe(true);

    const { waitForHealth } = await import('../../src/services/infrastructure/HealthMonitor.js');
    expect(await waitForHealth(fixture.port, 90_000), 'replacement worker must answer health').toBe(true);
  }, RECOVERY_TIMEOUT_MS);
});
