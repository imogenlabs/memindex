import { execFile } from 'child_process';
import { readdirSync, readFileSync } from 'fs';
import { promisify } from 'util';
import { logger } from '../utils/logger.js';
import { captureProcessStartToken, hasMatchingProcessStartToken, isSameProcess, withUtcStartTokenPrefix } from './process-identity.js';

const execFileAsync = promisify(execFile);

const TASKKILL_NOT_FOUND_EXIT = 128;

const TASKKILL_NOT_FOUND_PATTERN = /not found|no running instance|no tasks/i;
// TerminateProcess is asynchronous: give a partial failure one second to settle.
const TASKKILL_PARTIAL_FAILURE_EXIT = 255;
const TASKKILL_PARTIAL_FAILURE_SETTLE_MS = 1_000;
const GRACEFUL_SETTLE_POLL_MS = 10;

function isAlive(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}


async function waitForSignalledProcessesToExit(pids: number[], maxWaitMs: number): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (pids.some(isAlive)) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return;
    await new Promise(resolve => setTimeout(resolve, Math.min(GRACEFUL_SETTLE_POLL_MS, remainingMs)));
  }
}

function pidsNamedByTaskkill(stderr: string): number[] {
  const firstNumbers = stderr.split(/\r?\n/).map(line => line.match(/\d+/)?.[0]).filter((digits): digits is string => digits !== undefined);
  return [...new Set(firstNumbers.map(digits => Number.parseInt(digits, 10)))]
    .filter(namedPid => Number.isSafeInteger(namedPid) && namedPid > 0);
}

export class ProcessTreeKillError extends Error {
  readonly pid: number;
  constructor(pid: number, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProcessTreeKillError';
    this.pid = pid;
  }
}

export interface KillProcessTreeOptions {
  signalMode?: 'graceful' | 'immediate';

  expectedStartToken?: string | null;
  /** Secondary ownership evidence needs a positive birth-token check before each signal. */
  requireStartToken?: boolean;
}

export async function handleTaskkillFailure(pid: number, error: unknown): Promise<void> {
  const code = (error as { code?: number | string }).code;
  const stderr = String((error as { stderr?: unknown }).stderr ?? '');
  const message = error instanceof Error ? error.message : String(error);

  // A partial failure is classified by liveness, never by wording: taskkill
  // names every member it could not end, so an already-gone child ("no running
  // instance") can sit beside a live, access-denied one in the same stderr.
  // Checking the English phrase first would swallow that live member and
  // report success while it is still running.
  if (code === TASKKILL_PARTIAL_FAILURE_EXIT) {
    const namedPids = [pid, ...pidsNamedByTaskkill(stderr)];
    await waitForSignalledProcessesToExit(namedPids, TASKKILL_PARTIAL_FAILURE_SETTLE_MS);
    if (!namedPids.some(isAlive)) {
      logger.debug('PROCESS', 'taskkill exited 255, but every PID it named is gone', { pid, namedPids });
      return;
    }
    // A named PID is still alive: fall through to the error below. The
    // not-found pattern must not decide this case, whichever language it is in.
  } else if (code === TASKKILL_NOT_FOUND_EXIT || TASKKILL_NOT_FOUND_PATTERN.test(`${stderr} ${message}`)) {
    // Already gone is the expected, tolerated case.
    logger.debug('PROCESS', 'taskkill reported the process was already gone', { pid });
    return;
  }

  // Anything else — access denied, a timeout, a wedged /T walk — means the
  // tree may still be running. Surfacing it is the whole point: callers
  // like `server stop` must not report success over a failed kill.
  throw new ProcessTreeKillError(
    pid,
    `taskkill failed for PID ${pid} (exit ${String(code)}): ${stderr.trim() || message}`,
    { cause: error }
  );
}

export async function killProcessTree(
  pid: number,
  options: KillProcessTreeOptions = {}
): Promise<void> {
  const immediate = options.signalMode === 'immediate';

  const rootStartToken = options.expectedStartToken !== undefined
    ? options.expectedStartToken
    : captureProcessStartToken(pid);

  const matches = (target: number, token: string | null): boolean => options.requireStartToken
    ? !!token && hasMatchingProcessStartToken(target, token)
    : isSameProcess(target, token);
  const rootIsIntact = (): boolean => matches(pid, rootStartToken);

  if (!rootIsIntact()) {
    logger.warn('PROCESS', 'Skipping tree-kill: root PID was reused since it was captured', { pid });
    return;
  }

  logger.debug('PROCESS', `Killing process tree rooted at PID ${pid}`, { immediate });

  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        timeout: 5_000,
        windowsHide: true
      });
    } catch (error) {
      await handleTaskkillFailure(pid, error);
    }
    return;
  }

  try {
    const firstSignal: NodeJS.Signals = immediate ? 'SIGKILL' : 'SIGTERM';
    const descendantsBeforeTerm = await collectDescendantIdentities(pid);
    if (options.requireStartToken && !rootIsIntact()) return;
    for (const child of descendantsBeforeTerm) {
      if (!matches(child.pid, child.startToken)) {
        logger.debug('PROCESS', `Skipping ${firstSignal}: descendant PID was reused since enumeration`, {
          pid: child.pid,
          rootPid: pid,
        });
        continue;
      }
      try {
        process.kill(child.pid, firstSignal);
      } catch {
      }
    }
    if (rootIsIntact()) {
      try {
        process.kill(pid, firstSignal);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'ESRCH') {
          logger.debug('PROCESS', `Failed to ${firstSignal} PID ${pid}`, { code }, err);
        }
      }
    } else {
      logger.warn('PROCESS', 'Skipping root signal: PID was reused during descendant enumeration', {
        pid,
        signal: firstSignal,
      });
    }

    if (!immediate) {
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    const descendantsBeforeKill = rootIsIntact() ? await collectDescendantIdentities(pid) : [];
    const killTargets = new Map<number, string | null>();
    for (const child of descendantsBeforeTerm) killTargets.set(child.pid, child.startToken);
    for (const child of descendantsBeforeKill) killTargets.set(child.pid, child.startToken);

    for (const [childPid, startToken] of killTargets) {
      if (!matches(childPid, startToken)) {
        logger.debug('PROCESS', 'Skipping SIGKILL: descendant PID was reused since the scan', {
          pid: childPid,
          rootPid: pid,
        });
        continue;
      }
      try {
        process.kill(childPid, 'SIGKILL');
      } catch {
      }
    }
    if (!immediate && rootIsIntact()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
      }
    }
  } catch (error) {
    throw new ProcessTreeKillError(
      pid,
      `tree-kill failed for PID ${pid}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

export interface DescendantIdentity {
  pid: number;
  startToken: string | null;
}

export interface ProcessTableRow {
  pid: number;
  ppid: number;
  startToken: string | null;
}

async function readProcessTable(): Promise<ProcessTableRow[]> {
  if (process.platform === 'win32') return readProcessTableWindows();
  if (process.platform === 'linux') return readProcessTableLinux();
  return readProcessTablePosix();
}

function readProcessTableLinux(): ProcessTableRow[] {
  const rows: ProcessTableRow[] = [];
  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch (error) {
    logger.warn('PROCESS', 'Cannot read /proc — tree-kill degrades to a single-PID kill', {
      error: error instanceof Error ? error.message : String(error),
    });
    return rows;
  }

  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let raw: string;
    try {
      raw = readFileSync(`/proc/${entry}/stat`, 'utf-8');
    } catch {
      continue;
    }
    const tailStart = raw.lastIndexOf(') ');
    if (tailStart < 0) continue;
    const fields = raw.slice(tailStart + 2).split(' ');
    const ppid = Number.parseInt(fields[1] ?? '', 10);
    const starttime = fields[19];
    if (!Number.isFinite(ppid)) continue;
    rows.push({
      pid: Number.parseInt(entry, 10),
      ppid,
      startToken: starttime && /^\d+$/.test(starttime) ? starttime : null,
    });
  }
  return rows;
}

async function readProcessTablePosix(): Promise<ProcessTableRow[]> {
  let stdout: string;
  try {
    const result = await execFileAsync('ps', ['-eo', 'pid=,ppid=,lstart='], {
      timeout: 10_000,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' },
    });
    stdout = result.stdout;
  } catch (error) {
    logger.warn('PROCESS', 'Cannot enumerate the process table — tree-kill degrades to a single-PID kill', {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }

  const rows: ProcessTableRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!match) continue;
    const startToken = match[3]!.trim();
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      startToken: startToken.length > 0 ? withUtcStartTokenPrefix(startToken) : null,
    });
  }
  return rows;
}

async function readProcessTableWindows(): Promise<ProcessTableRow[]> {
  let stdout: string;
  try {
    const result = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{Name='StartToken';Expression={$_.CreationDate.ToString('yyyyMMddHHmmss.ffffff')}} | ConvertTo-Csv -NoTypeInformation",
      ],
      { timeout: 30_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
    );
    stdout = result.stdout;
  } catch (error) {
    logger.warn('PROCESS', 'Cannot enumerate the Windows process table — tree-kill degrades to a single-PID kill', {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }

  const rows: ProcessTableRow[] = [];
  for (const line of stdout.split(/\r?\n/).slice(1)) {
    const match = line.match(/^"(\d+)","(\d+)","(.*)"$/);
    if (!match) continue;
    const startToken = match[3]!.trim();
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      startToken: startToken.length > 0 ? startToken : null,
    });
  }
  return rows;
}

export async function collectDescendantIdentities(rootPid: number): Promise<DescendantIdentity[]> {
  return descendantsFromRows(await readProcessTable(), rootPid, process.platform === 'win32');
}

/**
 * Walks a process table down from rootPid. Windows never clears a process's
 * parent PID when the parent exits, and it reuses PIDs, so an unrelated
 * long-lived process (a compiler telemetry helper, say) can name a recycled PID
 * as its parent. A real child is always created after its parent, so when start
 * tokens are comparable (Windows: fixed-width timestamps) a child that is older
 * than the process it names as parent is a stale link and is not a descendant.
 */
export function descendantsFromRows(
  rows: ProcessTableRow[],
  rootPid: number,
  startTokensComparable: boolean
): DescendantIdentity[] {
  const childrenByParent = new Map<number, ProcessTableRow[]>();
  const tokenByPid = new Map<number, string | null>();
  for (const row of rows) {
    tokenByPid.set(row.pid, row.startToken);
    const siblings = childrenByParent.get(row.ppid);
    if (siblings) siblings.push(row);
    else childrenByParent.set(row.ppid, [row]);
  }

  const seen = new Set<number>([rootPid]);
  const collected: DescendantIdentity[] = [];

  const walk = (pid: number): void => {
    const parentToken = tokenByPid.get(pid) ?? null;
    for (const child of childrenByParent.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      if (startTokensComparable && parentToken !== null && child.startToken !== null && child.startToken < parentToken) {
        continue;
      }
      seen.add(child.pid);
      walk(child.pid);
      collected.push({ pid: child.pid, startToken: child.startToken });
    }
  };
  walk(rootPid);

  return collected;
}

export async function collectDescendantPids(rootPid: number): Promise<number[]> {
  return (await collectDescendantIdentities(rootPid)).map(entry => entry.pid);
}
