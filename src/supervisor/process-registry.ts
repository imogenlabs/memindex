import { ChildProcess, spawnSync } from 'child_process';
import { commandInvocation, spawnHidden } from '../shared/spawn.js';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { logger } from '../utils/logger.js';
import { writeJsonFileAtomic } from '../shared/atomic-json.js';
import { sanitizeEnv } from './env-sanitizer.js';
import { ensureDir, OBSERVER_SESSIONS_DIR, paths } from '../shared/paths.js';
import { captureProcessName, captureProcessStartToken, hasMatchingProcessStartToken, isSameProcess, isSameProcessName, normalizeProcessName } from '../shared/process-identity.js';
export { captureProcessName, captureProcessStartToken, isSameProcess, isSameProcessName, normalizeProcessName };
import { killProcessTree } from '../shared/kill-process-tree.js';

const REAP_SESSION_SIGTERM_TIMEOUT_MS = 5_000;
const REAP_SESSION_SIGKILL_TIMEOUT_MS = 1_000;

const DEFAULT_REGISTRY_PATH = paths.supervisorRegistry();

export interface ManagedProcessInfo {
  pid: number;
  type: string;
  sessionId?: string | number;
  startedAt: string;
  pgid?: number;
}

export interface ManagedProcessRecord extends ManagedProcessInfo {
  id: string;
}

interface PersistedRegistry {
  processes: Record<string, ManagedProcessInfo>;
}

export type RegistryDegradedReporter = (info: { errorCategory: string }) => void;
let degradedReporter: RegistryDegradedReporter | null = null;

export function setRegistryDegradedReporter(reporter: RegistryDegradedReporter | null): void {
  degradedReporter = reporter;
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid < 0) return false;
  if (pid === 0) return false;

  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    if (error instanceof Error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM') return true;
      logger.debug('SYSTEM', 'PID check failed', { pid, code });
      return false;
    }
    logger.warn('SYSTEM', 'PID check threw non-Error', { pid, error: String(error) });
    return false;
  }
}

export async function waitForExit(records: ManagedProcessRecord[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (records.every(record => !isPidAlive(record.pid))) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export interface PidInfo {
  pid: number;
  port: number;
  startedAt: string;
  startToken?: string;
}

export function verifyPidFileOwnership(info: PidInfo | null): info is PidInfo {
  if (!info) return false;
  if (!isPidAlive(info.pid)) return false;

  if (!info.startToken) return true;

  const match = isSameProcess(info.pid, info.startToken);
  if (!match) {
    logger.debug('SYSTEM', 'verifyPidFileOwnership: start-token mismatch (PID reused)', {
      pid: info.pid,
      stored: info.startToken,
    });
  }
  return match;
}

export interface WorkerCommandLineProbe {
  platform: NodeJS.Platform;
  readCommandLine(pid: number): string;
}

const LIVE_WORKER_COMMAND_LINE_PROBE: WorkerCommandLineProbe = {
  platform: process.platform,
  readCommandLine: pid => readFileSync(`/proc/${pid}/cmdline`, 'utf-8'),
};

export function verifyWorkerPidFileOwnership(
  info: PidInfo | null,
  probe: WorkerCommandLineProbe = LIVE_WORKER_COMMAND_LINE_PROBE
): info is PidInfo {
  if (!verifyPidFileOwnership(info)) return false;
  if (info.startToken || probe.platform !== 'linux') return true;

  let commandLine: string;
  try {
    commandLine = probe.readCommandLine(info.pid);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Could not read the command line of a token-less worker PID; trusting the live PID', {
      pid: info.pid,
      error: error instanceof Error ? error.message : String(error)
    });
    return true;
  }

  const namesWorker = commandLine.split('\0').some(argument => path.basename(argument) === 'worker-service.cjs');
  if (!namesWorker) {
    logger.debug('SYSTEM', 'Token-less worker PID now belongs to another program (PID reused)', { pid: info.pid });
  }
  return namesWorker;
}

export function readOwnedWorkerPidInfo(pidFilePath: string = paths.workerPid()): PidInfo | null {
  if (!existsSync(pidFilePath)) return null;
  let pidInfo: PidInfo | null;
  try {
    pidInfo = JSON.parse(readFileSync(pidFilePath, 'utf-8')) as PidInfo | null;
  } catch {
    return null;
  }
  return pidInfo !== null && verifyWorkerPidFileOwnership(pidInfo) ? pidInfo : null;
}

// Stops the worker the PID file names without sending anything to whatever answers on its port.
// Only a record whose start token still matches is acted on, so a reused PID is never touched.
export async function signalOwnedWorker(info: PidInfo): Promise<boolean> {
  if (!info.startToken || !hasMatchingProcessStartToken(info.pid, info.startToken)) return false;
  try {
    if (process.platform === 'win32') {
      // Windows has no catchable SIGTERM, so take the worker's child processes down with it.
      await killProcessTree(info.pid, { expectedStartToken: info.startToken });
    } else {
      process.kill(info.pid, 'SIGTERM');
    }
    return true;
  } catch {
    return false;
  }
}

export class ProcessRegistry {
  private readonly registryPath: string;
  private readonly entries = new Map<string, ManagedProcessInfo>();
  private readonly runtimeProcesses = new Map<string, ChildProcess>();
  private initialized = false;
  private persistDegraded = false;

  constructor(registryPath: string = DEFAULT_REGISTRY_PATH) {
    this.registryPath = registryPath;
  }

  initialize(): void {
    if (this.initialized) return;
    this.initialized = true;

    if (!existsSync(this.registryPath)) {
      this.persist();
      return;
    }

    try {
      const raw = JSON.parse(readFileSync(this.registryPath, 'utf-8')) as PersistedRegistry;
      const processes = raw.processes ?? {};
      for (const [id, info] of Object.entries(processes)) {
        this.entries.set(id, info);
      }
    } catch (error: unknown) {
      if (error instanceof Error) {
        logger.warn('SYSTEM', 'Failed to parse supervisor registry, rebuilding', {
          path: this.registryPath
        }, error);
      } else {
        logger.warn('SYSTEM', 'Failed to parse supervisor registry, rebuilding', {
          path: this.registryPath,
          error: String(error)
        });
      }
      this.entries.clear();
    }

    const removed = this.pruneDeadEntries();
    if (removed > 0) {
      logger.info('SYSTEM', 'Removed dead processes from supervisor registry', { removed });
    }
    this.persist();
  }

  private retainSupersededEntry(id: string, incomingPid: number): void {
    const superseded = this.entries.get(id);
    if (!superseded || superseded.pid === incomingPid || !isPidAlive(superseded.pid)) return;

    const supersededId = `${id}#superseded:${superseded.pid}`;
    this.entries.set(supersededId, superseded);

    const runtimeRef = this.runtimeProcesses.get(id);
    if (runtimeRef) {
      this.runtimeProcesses.set(supersededId, runtimeRef);
      this.runtimeProcesses.delete(id);
    }

    logger.warn('SYSTEM', 'Registry id reused while the previous process was still alive; kept it for reaping', {
      id,
      supersededId,
      supersededPid: superseded.pid,
      incomingPid,
    });
  }

  register(id: string, processInfo: ManagedProcessInfo, processRef?: ChildProcess): void {
    this.initialize();
    this.retainSupersededEntry(id, processInfo.pid);
    this.entries.set(id, processInfo);
    if (processRef) {
      this.runtimeProcesses.set(id, processRef);
    }
    this.persist();
  }

  unregister(id: string, expectedPid?: number): void {
    this.initialize();
    let targetId = id;
    let existing = this.entries.get(targetId);
    if (expectedPid !== undefined && existing?.pid !== expectedPid) {
      targetId = `${id}#superseded:${expectedPid}`;
      existing = this.entries.get(targetId);
      if (existing?.pid !== expectedPid) return;
    }
    if (!existing) return;
    this.entries.delete(targetId);
    this.runtimeProcesses.delete(targetId);
    this.persist();
    if (existing?.type === 'sdk') notifySlotAvailable();
  }

  clear(): void {
    this.entries.clear();
    this.runtimeProcesses.clear();
    this.persist();
  }

  getAll(): ManagedProcessRecord[] {
    this.initialize();
    return Array.from(this.entries.entries())
      .map(([id, info]) => ({ id, ...info }))
      .sort((a, b) => {
        const left = Date.parse(a.startedAt);
        const right = Date.parse(b.startedAt);
        return (Number.isNaN(left) ? 0 : left) - (Number.isNaN(right) ? 0 : right);
      });
  }

  getBySession(sessionId: string | number): ManagedProcessRecord[] {
    const normalized = String(sessionId);
    return this.getAll().filter(record => record.sessionId !== undefined && String(record.sessionId) === normalized);
  }

  getRuntimeProcess(id: string): ChildProcess | undefined {
    return this.runtimeProcesses.get(id);
  }

  pruneDeadEntries(): number {
    this.initialize();

    let removed = 0;
    let removedSdk = 0;
    for (const [id, info] of this.entries) {
      if (isPidAlive(info.pid)) continue;
      this.entries.delete(id);
      this.runtimeProcesses.delete(id);
      removed += 1;
      if (info.type === 'sdk') removedSdk += 1;
    }

    if (removed > 0) {
      this.persist();
    }
    for (let i = 0; i < removedSdk; i += 1) notifySlotAvailable();

    return removed;
  }

  async reapSession(sessionId: string | number): Promise<number> {
    this.initialize();

    const sessionRecords = this.getBySession(sessionId);
    if (sessionRecords.length === 0) {
      return 0;
    }

    const sessionIdNum = typeof sessionId === 'number' ? sessionId : Number(sessionId) || undefined;
    logger.info('SYSTEM', `Reaping ${sessionRecords.length} process(es) for session ${sessionId}`, {
      sessionId: sessionIdNum,
      pids: sessionRecords.map(r => r.pid)
    });

    const aliveRecords = sessionRecords.filter(r => isPidAlive(r.pid));
    const startTokens = new Map<number, string | null>(
      aliveRecords.map(r => [r.pid, captureProcessStartToken(r.pid)])
    );
    for (const record of aliveRecords) {
      try {
        if (process.platform === 'win32') {
          await killProcessTree(record.pid, {
            expectedStartToken: startTokens.get(record.pid) ?? null,
          });
        } else if (typeof record.pgid === 'number') {
          process.kill(-record.pgid, 'SIGTERM');
        } else {
          process.kill(record.pid, 'SIGTERM');
        }
      } catch (error: unknown) {
        if (error instanceof Error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'ESRCH') {
            logger.debug('SYSTEM', `Failed to SIGTERM session process PID ${record.pid}`, {
              pid: record.pid,
              pgid: record.pgid
            }, error);
          }
        } else {
          logger.warn('SYSTEM', `Failed to SIGTERM session process PID ${record.pid} (non-Error)`, {
            pid: record.pid,
            pgid: record.pgid,
            error: String(error)
          });
        }
      }
    }

    await waitForExit(aliveRecords, REAP_SESSION_SIGTERM_TIMEOUT_MS);

    const survivors = aliveRecords.filter(r => isPidAlive(r.pid));
    for (const record of survivors) {
      logger.warn('SYSTEM', `Session process PID ${record.pid} did not exit after SIGTERM, sending SIGKILL`, {
        pid: record.pid,
        pgid: record.pgid,
        sessionId: sessionIdNum
      });
      const expectedStartToken = startTokens.get(record.pid) ?? null;
      if (!isSameProcess(record.pid, expectedStartToken)) {
        logger.warn('SYSTEM', 'Skipping SIGKILL: session process PID was reused during the grace window', {
          pid: record.pid,
          sessionId: sessionIdNum,
        });
        continue;
      }

      try {
        if (process.platform === 'win32') {
          await killProcessTree(record.pid, { expectedStartToken });
        } else if (typeof record.pgid === 'number') {
          process.kill(-record.pgid, 'SIGKILL');
        } else {
          process.kill(record.pid, 'SIGKILL');
        }
      } catch (error: unknown) {
        if (error instanceof Error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'ESRCH') {
            logger.debug('SYSTEM', `Failed to SIGKILL session process PID ${record.pid}`, {
              pid: record.pid,
              pgid: record.pgid
            }, error);
          }
        } else {
          logger.warn('SYSTEM', `Failed to SIGKILL session process PID ${record.pid} (non-Error)`, {
            pid: record.pid,
            pgid: record.pgid,
            error: String(error)
          });
        }
      }
    }

    if (survivors.length > 0) {
      const sigkillDeadline = Date.now() + REAP_SESSION_SIGKILL_TIMEOUT_MS;
      while (Date.now() < sigkillDeadline) {
        const remaining = survivors.filter(r => isPidAlive(r.pid));
        if (remaining.length === 0) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    for (const record of sessionRecords) {
      this.entries.delete(record.id);
      this.runtimeProcesses.delete(record.id);
    }
    this.persist();
    for (const record of sessionRecords) {
      if (record.type === 'sdk') notifySlotAvailable();
    }

    logger.info('SYSTEM', `Reaped ${sessionRecords.length} process(es) for session ${sessionId}`, {
      sessionId: sessionIdNum,
      reaped: sessionRecords.length
    });

    return sessionRecords.length;
  }

  private persist(): void {
    const payload: PersistedRegistry = {
      processes: Object.fromEntries(this.entries.entries())
    };

    try {
      writeJsonFileAtomic(this.registryPath, payload);
      this.persistDegraded = false;
    } catch (error: unknown) {
      this.reportPersistFailure(error);
    }
  }

  private reportPersistFailure(error: unknown): void {
    if (this.persistDegraded) return;
    this.persistDegraded = true;

    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Failed to persist supervisor registry; keeping it in memory', {
      path: this.registryPath,
    }, err);
    try {
      degradedReporter?.({ errorCategory: (err as NodeJS.ErrnoException).code ?? 'unknown' });
    } catch {
    }
  }
}

let registrySingleton: ProcessRegistry | null = null;

export function getProcessRegistry(): ProcessRegistry {
  if (!registrySingleton) {
    registrySingleton = new ProcessRegistry();
  }
  return registrySingleton;
}

export function createProcessRegistry(registryPath: string): ProcessRegistry {
  return new ProcessRegistry(registryPath);
}

export interface TrackedSdkProcess {
  pid: number;
  pgid: number | undefined;
  sessionDbId: number;
  process: ChildProcess;
}

export function getSdkProcessForSession(sessionDbId: number): TrackedSdkProcess | undefined {
  const registry = getProcessRegistry();
  const matches = registry.getBySession(sessionDbId).filter(r => r.type === 'sdk');

  if (matches.length > 1) {
    logger.warn('PROCESS', `Multiple SDK processes found for session ${sessionDbId}`, {
      count: matches.length,
      pids: matches.map(m => m.pid),
    });
  }

  const record = matches[0];
  if (!record) return undefined;

  const processRef = registry.getRuntimeProcess(record.id);
  if (!processRef) return undefined;

  return {
    pid: record.pid,
    pgid: record.pgid,
    sessionDbId,
    process: processRef,
  };
}

export async function ensureSdkProcessExit(
  tracked: TrackedSdkProcess,
  timeoutMs: number = 5000
): Promise<void> {
  const { pid, pgid, process: proc } = tracked;

  if (proc.exitCode !== null) return;

  const expectedStartToken = captureProcessStartToken(pid);

  const exitPromise = new Promise<void>((resolve) => {
    proc.once('exit', () => resolve());
  });

  const timeoutPromise = new Promise<void>((resolve) => {
    setTimeout(resolve, timeoutMs);
  });

  await Promise.race([exitPromise, timeoutPromise]);

  if (proc.exitCode !== null) return;

  logger.warn('PROCESS', `PID ${pid} did not exit after ${timeoutMs}ms, sending SIGKILL to process group`, {
    pid, pgid, timeoutMs,
  });
  if (!isSameProcess(pid, expectedStartToken)) {
    logger.warn('PROCESS', 'Skipping force-kill: SDK process PID was reused while awaiting exit', {
      pid,
      pgid,
    });
    return;
  }

  try {
    if (process.platform === 'win32') {
      await killProcessTree(pid, { expectedStartToken });
    } else if (typeof pgid === 'number') {
      process.kill(-pgid, 'SIGKILL');
    } else {
      proc.kill('SIGKILL');
    }
  } catch (error: unknown) {
    const errno = (error as NodeJS.ErrnoException).code;
    if (errno !== 'ESRCH') {
      logger.warn('PROCESS', `Force-kill of SDK process PID ${pid} failed`, {
        pid,
        pgid,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const sigkillExit = new Promise<void>((resolve) => {
    proc.once('exit', () => resolve());
  });
  const sigkillTimeout = new Promise<void>((resolve) => {
    setTimeout(resolve, 1000);
  });
  await Promise.race([sigkillExit, sigkillTimeout]);
}

const TOTAL_PROCESS_HARD_CAP = 10;
const SLOT_RECHECK_INTERVAL_MS = 5_000;

const PARKED_WARN_THRESHOLD_MS = 3 * 60 * 1000;

interface SlotWaiterRecord {
  sessionId?: number | string;
  parkedSince: number;
  warnedParked: boolean;
  notify: () => void;
}

const slotWaiters: SlotWaiterRecord[] = [];

let reservedSlots = 0;

export interface SlotReservation {
  release(): void;
}

function takeSlotReservation(): SlotReservation {
  reservedSlots += 1;
  let released = false;
  return {
    release(): void {
      if (released) return;
      released = true;
      reservedSlots -= 1;
      notifySlotAvailable();
    },
  };
}

function getActiveSdkCount(): number {
  return getProcessRegistry().getAll().filter(record => record.type === 'sdk').length + reservedSlots;
}

function notifySlotAvailable(): void {
  const waiter = slotWaiters.shift();
  if (waiter) waiter.notify();
}

export function getParkedSlotWaiterCount(): number {
  return slotWaiters.length;
}

export function getReservedSlotCount(): number {
  return reservedSlots;
}

export function isSessionParkedForSlot(sessionId: number | string): boolean {
  const normalized = String(sessionId);
  return slotWaiters.some(w => w.sessionId !== undefined && String(w.sessionId) === normalized);
}

export async function waitForSlot(
  maxConcurrent: number | (() => number),
  signal?: AbortSignal,
  sessionId?: number | string
): Promise<SlotReservation> {
  const getConfiguredMax = typeof maxConcurrent === 'function' ? maxConcurrent : () => maxConcurrent;
  const getMax = () => Math.min(getConfiguredMax(), TOTAL_PROCESS_HARD_CAP);

  getProcessRegistry().pruneDeadEntries();
  const activeCount = getActiveSdkCount();
  if (activeCount > TOTAL_PROCESS_HARD_CAP) {
    throw new Error(`Hard cap exceeded: ${activeCount} processes in registry (cap=${TOTAL_PROCESS_HARD_CAP}). Refusing to spawn more.`);
  }

  if (activeCount < getMax()) return takeSlotReservation();

  if (signal?.aborted) {
    throw new Error('waitForSlot aborted before queuing');
  }

  logger.info('PROCESS', `Pool limit reached (${activeCount}/${getMax()}), waiting for slot...`);

  return new Promise<SlotReservation>((resolve, reject) => {
    let recheckTimer: ReturnType<typeof setInterval> | null = null;
    let abortHandler: (() => void) | null = null;
    const record: SlotWaiterRecord = {
      sessionId,
      parkedSince: Date.now(),
      warnedParked: false,
      notify: () => {},
    };
    const cleanup = () => {
      if (recheckTimer) clearInterval(recheckTimer);
      if (abortHandler && signal) signal.removeEventListener('abort', abortHandler);
      const idx = slotWaiters.indexOf(record);
      if (idx >= 0) slotWaiters.splice(idx, 1);
    };
    const onSlot = () => {
      const count = getActiveSdkCount();
      if (count > TOTAL_PROCESS_HARD_CAP) {
        cleanup();
        reject(new Error(`Hard cap exceeded: ${count} processes in registry (cap=${TOTAL_PROCESS_HARD_CAP}). Refusing to spawn more.`));
        return;
      }

      if (count < getMax()) {
        cleanup();
        resolve(takeSlotReservation());
      } else {
        slotWaiters.push(record);
      }
    };
    record.notify = onSlot;

    if (signal) {
      abortHandler = () => {
        cleanup();
        reject(new Error('waitForSlot aborted'));
      };
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    slotWaiters.push(record);
    recheckTimer = setInterval(() => {
      const removed = getProcessRegistry().pruneDeadEntries();
      if (removed > 0) {
        logger.info('PROCESS', 'Pruned stale process registry entries while waiting for agent slot', { removed });
      } else {
        notifySlotAvailable();
      }

      if (!record.warnedParked && Date.now() - record.parkedSince >= PARKED_WARN_THRESHOLD_MS) {
        record.warnedParked = true;
        logger.warn('PROCESS', `Session parked waiting for an agent slot for over ${Math.round(PARKED_WARN_THRESHOLD_MS / 1000)}s`, {
          sessionId: record.sessionId,
          parkedForMs: Date.now() - record.parkedSince,
        });
      }
    }, SLOT_RECHECK_INTERVAL_MS);
    recheckTimer.unref?.();
  });
}

export interface SpawnedSdkProcess {
  stdin: NonNullable<ChildProcess['stdin']>;
  stdout: NonNullable<ChildProcess['stdout']>;
  stderr: NonNullable<ChildProcess['stderr']>;
  readonly killed: boolean;
  readonly exitCode: number | null;
  kill: ChildProcess['kill'];
  on: ChildProcess['on'];
  once: ChildProcess['once'];
  off: ChildProcess['off'];
}

export interface SpawnSdkOptions {
  command: string;
  args: string[];
  extraArgs?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export function normalizeSpawnSdkArgs(args: string[], extraArgs: string[] = []): string[] {
  const filteredArgs: string[] = [];
  for (const arg of args) {
    if (arg === '') {
      const previousIndex = filteredArgs.length - 1;
      const previousArg = filteredArgs[previousIndex];
      if (previousArg !== undefined && previousArg.startsWith('--') && !previousArg.includes('=')) {
        filteredArgs[previousIndex] = `${previousArg}=`;
      }
      continue;
    }
    filteredArgs.push(arg);
  }

  for (const extraArg of extraArgs) {
    if (extraArg !== '') {
      filteredArgs.push(extraArg);
    }
  }

  return filteredArgs;
}

export function normalizeSpawnSdkCwd(sessionDbId: number): string {
  return path.join(OBSERVER_SESSIONS_DIR, String(sessionDbId));
}

export const STANDALONE_SDK_PROCESS_TYPE = 'sdk-standalone';

/**
 * How to start an SDK child. A `.cmd`/`.bat` shim cannot be spawned directly on
 * Windows, so it runs through cmd.exe with every argument quoted; a native
 * executable is spawned directly. Extracted so the quoting policy is testable.
 */
export function buildSdkSpawnInvocation(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[]; windowsVerbatimArguments: boolean } {
  return commandInvocation(command, args, platform);
}

export function spawnSdkProcess(
  sessionDbId: number,
  options: SpawnSdkOptions,
  recordType: 'sdk' | typeof STANDALONE_SDK_PROCESS_TYPE = 'sdk',
): { process: SpawnedSdkProcess; pid: number; pgid: number } | null {
  const registry = getProcessRegistry();

  const env = sanitizeEnv(options.env ?? process.env);
  const filteredArgs = normalizeSpawnSdkArgs(options.args, options.extraArgs);
  const cwd = normalizeSpawnSdkCwd(sessionDbId);
  try {
    ensureDir(cwd);
  } catch (error: unknown) {
    const cause = error instanceof Error ? error : new Error(String(error));
    logger.error('SDK_SPAWN', `[session-${sessionDbId}] failed to create observer session directory`, {
      sessionDbId,
      cwd,
    }, cause);
    return null;
  }

  const isWin = process.platform === 'win32';
  // commandInvocation() routes a .cmd/.bat shim through cmd.exe with per-arg
  // quoting (and windowsVerbatimArguments); a native binary spawns directly.
  const invocation = buildSdkSpawnInvocation(options.command, filteredArgs);
  const child = spawnHidden(invocation.command, invocation.args, {
    cwd,
    env,
    detached: !isWin,
    stdio: ['pipe', 'pipe', 'pipe'],
    signal: options.signal,
    windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  });

  child.on('error', (err: Error) => {
    logger.warn('SDK_SPAWN', `[session-${sessionDbId}] child emitted error event`, {
      sessionDbId,
      pid: child.pid,
      errorName: err.name,
      errorCode: (err as NodeJS.ErrnoException).code,
    }, err);
  });

  if (!child.pid) {
    logger.error('PROCESS', 'Spawn succeeded but produced no PID', { sessionDbId });
    return null;
  }

  const pid = child.pid;
  const pgid = pid; 

  const STDERR_TAIL_MAX_CHARS = 2048;
  let stderrTail = '';
  if (child.stderr) {
    child.stderr.on('data', (data: Buffer) => {
      const text = data.toString();
      stderrTail = (stderrTail + text).slice(-STDERR_TAIL_MAX_CHARS);
      logger.debug('SDK_SPAWN', `[session-${sessionDbId}] stderr: ${text.trim()}`);
    });
  }

  const recordId = `${recordType}:${sessionDbId}:${pid}`;
  registry.register(recordId, {
    pid,
    type: recordType,
    sessionId: sessionDbId,
    startedAt: new Date().toISOString(),
    pgid,
  }, child);

  child.on('exit', () => {
    registry.unregister(recordId);
  });

  child.on('close', (code: number | null, signal: string | null) => {
    if (code !== 0) {
      const tail = stderrTail.trim();
      logger.warn('SDK_SPAWN', `[session-${sessionDbId}] Claude process exited`, {
        code,
        signal,
        pid,
        ...(tail ? { stderrTail: tail } : {}),
      });
    }
  });

  if (!child.stdin || !child.stdout || !child.stderr) {
    logger.error('PROCESS', 'Spawned SDK child missing required stdio streams', {
      sessionDbId,
      pid,
      hasStdin: Boolean(child.stdin),
      hasStdout: Boolean(child.stdout),
      hasStderr: Boolean(child.stderr),
    });
    try { child.kill('SIGKILL'); } catch { }
    return null;
  }

  const spawned: SpawnedSdkProcess = {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    get killed() { return child.killed; },
    get exitCode() { return child.exitCode; },
    kill: child.kill.bind(child),
    on: child.on.bind(child),
    once: child.once.bind(child),
    off: child.off.bind(child),
  };

  return { process: spawned, pid, pgid };
}

function sigtermDuplicateSdkProcess(record: ManagedProcessRecord, sessionDbId: number): void {
  if (process.platform === 'win32') {
    killProcessTree(record.pid).catch((error: unknown) => {
      logger.warn('PROCESS', `Tree-kill of duplicate SDK process PID ${record.pid} failed`, {
        sessionDbId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  } else if (typeof record.pgid === 'number') {
    process.kill(-record.pgid, 'SIGTERM');
  } else {
    process.kill(record.pid, 'SIGTERM');
  }
  logger.warn('PROCESS', `Killing duplicate SDK process PID ${record.pid} before spawning new one for session ${sessionDbId}`, {
    existingPid: record.pid,
    sessionDbId,
  });
}

export function createSdkSpawnFactory(sessionDbId: number, slotReservation?: SlotReservation, extraArgs: string[] = []) {
  return (spawnOptions: SpawnSdkOptions): SpawnedSdkProcess => {
    const registry = getProcessRegistry();

    const existing = registry.getBySession(sessionDbId).filter(r => r.type === 'sdk');
    for (const record of existing) {
      if (!isPidAlive(record.pid)) continue;
      try {
        sigtermDuplicateSdkProcess(record, sessionDbId);
      } catch (error: unknown) {
        const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
        if (code !== 'ESRCH') {
          if (error instanceof Error) {
            logger.warn('PROCESS', `Failed to SIGTERM duplicate SDK process PID ${record.pid}`, { sessionDbId }, error);
          } else {
            logger.warn('PROCESS', `Failed to SIGTERM duplicate SDK process PID ${record.pid} (non-Error)`, {
              sessionDbId, error: String(error),
            });
          }
        }
      }
    }

    let result: ReturnType<typeof spawnSdkProcess>;
    try {
      result = spawnSdkProcess(sessionDbId, {
        ...spawnOptions,
        extraArgs: [...(spawnOptions.extraArgs ?? []), ...extraArgs],
      });
    } finally {
      slotReservation?.release();
    }
    if (!result) {
      throw new Error(`Failed to spawn SDK subprocess for session ${sessionDbId}`);
    }

    return result.process;
  };
}

// Standalone compressions share a generation's slot and may run concurrently.
// Tracking them separately lets shutdown reap them without replacing siblings
// or counting them against generation admission.
export function createStandaloneSdkSpawnFactory(registrySessionId: number) {
  return (spawnOptions: SpawnSdkOptions): SpawnedSdkProcess => {
    const result = spawnSdkProcess(registrySessionId, spawnOptions, STANDALONE_SDK_PROCESS_TYPE);
    if (!result) throw new Error(`Failed to spawn standalone SDK subprocess for registry session ${registrySessionId}`);
    return result.process;
  };
}
