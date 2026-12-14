import { execFileSync } from 'child_process';
import { readFileSync, readdirSync } from 'fs';
import { captureProcessStartToken, isPidAlive } from '../../../src/supervisor/process-registry.js';
import { hasMatchingProcessStartToken, withUtcStartTokenPrefix, UTC_START_TOKEN_PREFIX } from '../../../src/shared/process-identity.js';
import { sanitizeEnv } from '../../../src/supervisor/env-sanitizer.js';

export interface ProcessIdentity {
  pid: number;
  startToken: string | null;
  name: string;
}

export interface ProcessRow {
  pid: number;
  ppid: number;
  name: string;
  startToken: string | null;
}

function readProcessTableWindows(): ProcessRow[] {
  const stdout = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{Name='StartToken';Expression={$_.CreationDate.ToString('yyyyMMddHHmmss.ffffff')}} | ConvertTo-Csv -NoTypeInformation",
    ],
    { encoding: 'utf-8', timeout: 30_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
  );

  const rows: ProcessRow[] = [];
  for (const line of stdout.split(/\r?\n/).slice(1)) {
    const match = line.match(/^"(\d+)","(\d+)","(.*)","(.*)"$/);
    if (!match) continue;
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      name: match[3]!,
      startToken: match[4]!.trim() || null,
    });
  }
  return rows;
}

function readProcessTableLinux(): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    let raw: string;
    try {
      raw = readFileSync(`/proc/${entry}/stat`, 'utf-8');
    } catch {
      continue;
    }
    const tailStart = raw.lastIndexOf(') ');
    const nameStart = raw.indexOf('(');
    if (tailStart < 0 || nameStart < 0) continue;
    const fields = raw.slice(tailStart + 2).split(' ');
    const ppid = Number.parseInt(fields[1] ?? '', 10);
    if (!Number.isInteger(ppid)) continue;
    const starttime = fields[19];
    rows.push({
      pid: Number.parseInt(entry, 10),
      ppid,
      name: raw.slice(nameStart + 1, tailStart),
      startToken: starttime && /^\d+$/.test(starttime) ? starttime : null,
    });
  }
  return rows;
}

function readProcessTablePosix(): ProcessRow[] {
  const stdout = execFileSync('ps', ['-eo', 'pid=,ppid=,lstart=,comm='], {
    encoding: 'utf-8',
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C', TZ: 'UTC' },
  });

  const rows: ProcessRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.{24})\s+(.*)$/);
    if (!match) continue;
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      name: match[4]!.trim(),
      startToken: match[3]!.trim() ? withUtcStartTokenPrefix(match[3]!.trim()) : null,
    });
  }
  return rows;
}

function readProcessTable(): ProcessRow[] {
  if (process.platform === 'win32') return readProcessTableWindows();
  if (process.platform === 'linux') return readProcessTableLinux();
  return readProcessTablePosix();
}

// Processes no test fixture ever starts. Windows system processes keep the parent PID of a parent that
// exited at boot, and Windows reuses PIDs, so one can look like a child of a fixture process that happens
// to get that PID. They must never be reported as fixture survivors.
const WINDOWS_RUNNER_NOISE = new Set([
  'vctip.exe',
  'csrss.exe',
  'winlogon.exe',
  'wininit.exe',
  'smss.exe',
  'services.exe',
  'lsass.exe',
  'dwm.exe',
  'fontdrvhost.exe',
  'logonui.exe',
]);

function isWindowsRunnerNoise(name: string): boolean {
  return WINDOWS_RUNNER_NOISE.has(name.toLowerCase());
}

function childStartedAfterParent(parentToken: string | null, childToken: string | null): boolean {
  if (!parentToken || !childToken) return false;
  const cimToken = /^\d{14}\.\d{6}$/;
  if (cimToken.test(parentToken) && cimToken.test(childToken)) {
    return childToken >= parentToken;
  }
  if (/^\d+$/.test(parentToken) && /^\d+$/.test(childToken)) {
    return BigInt(childToken) >= BigInt(parentToken);
  }
  const parentTime = Date.parse(parentToken.startsWith(UTC_START_TOKEN_PREFIX)
    ? `${parentToken.slice(UTC_START_TOKEN_PREFIX.length)} UTC` : parentToken);
  const childTime = Date.parse(childToken.startsWith(UTC_START_TOKEN_PREFIX)
    ? `${childToken.slice(UTC_START_TOKEN_PREFIX.length)} UTC` : childToken);
  return Number.isFinite(parentTime) && Number.isFinite(childTime) && childTime >= parentTime;
}

export function snapshotDescendants(
  rootPid: number,
  expectedRootToken?: string,
  rows: ProcessRow[] = readProcessTable()
): ProcessIdentity[] {
  const rowPids = new Set<number>();
  for (const row of rows) {
    if (rowPids.has(row.pid)) throw new Error(`process table repeated pid ${row.pid} during descendant snapshot`);
    rowPids.add(row.pid);
  }
  if (expectedRootToken !== undefined) {
    const root = rows.find(row => row.pid === rootPid);
    if (!root || root.startToken !== expectedRootToken) {
      throw new Error(`fixture root identity changed before descendant snapshot (pid=${rootPid})`);
    }
  }
  const childrenByParent = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const siblings = childrenByParent.get(row.ppid);
    if (siblings) siblings.push(row);
    else childrenByParent.set(row.ppid, [row]);
  }

  const found: ProcessIdentity[] = [];
  const seen = new Set<number>([rootPid]);
  const rootRow = rows.find(row => row.pid === rootPid);
  const queue = [{ pid: rootPid, trustedToken: rootRow?.startToken ?? null }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of childrenByParent.get(current.pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      const trustedToken = childStartedAfterParent(current.trustedToken, child.startToken)
        ? child.startToken
        : null;
      // A system process is neither reported nor walked: when its stale parent PID matches a fixture
      // process, its children (every service under services.exe or wininit.exe) are not ours either.
      if (isWindowsRunnerNoise(child.name)) continue;
      queue.push({ pid: child.pid, trustedToken });
      found.push({
        pid: child.pid,
        startToken: trustedToken,
        name: child.name,
      });
    }
  }

  return found;
}

export function survivingProcesses(
  snapshot: ProcessIdentity[],
  isAlive = isPidAlive,
  readStartToken = captureProcessStartToken
): ProcessIdentity[] {
  return snapshot.filter(entry => {
    if (!isAlive(entry.pid)) return false;
    if (entry.startToken === null) return true;

    const currentToken = readStartToken(entry.pid);
    if (currentToken === null) return true;
    return currentToken === entry.startToken;
  });
}

export function describeProcesses(entries: ProcessIdentity[]): string {
  if (entries.length === 0) return '(none)';
  return entries.map(e => `${e.name}(pid=${e.pid})`).join(', ');
}

export async function runForMatchingProcess(
  pid: number,
  startToken: string | null | undefined,
  action: (pid: number, startToken: string) => void | Promise<void>,
  matchesStartToken = hasMatchingProcessStartToken
): Promise<boolean> {
  if (!startToken || !matchesStartToken(pid, startToken)) return false;
  await action(pid, startToken);
  return true;
}

export function reapSnapshottedDescendants(
  snapshot: ProcessIdentity[],
  matchesStartToken = hasMatchingProcessStartToken,
  killOne = (pid: number): void => {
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
): void {
  const failures: string[] = [];
  for (const entry of [...snapshot].reverse()) {
    if (entry.startToken === null) continue;
    if (!matchesStartToken(entry.pid, entry.startToken)) continue;
    try {
      killOne(entry.pid);
    } catch (error) {
      failures.push(`${entry.name}(pid=${entry.pid}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length > 0) throw new Error(`snapshot descendant cleanup failed: ${failures.join('; ')}`);
}

export function reapOwnedLiveTree(
  pid: number,
  startToken: string | null | undefined,
  killOne: (pid: number) => void,
  matchesStartToken = hasMatchingProcessStartToken,
  rows?: ProcessRow[],
  onSnapshot?: (processes: ProcessIdentity[]) => void
): ProcessIdentity[] | null {
  if (!startToken || !matchesStartToken(pid, startToken)) return null;
  const processRows = rows ?? readProcessTable();
  const children = snapshotDescendants(pid, startToken, processRows);
  onSnapshot?.([
    { pid, startToken, name: processRows.find(row => row.pid === pid)?.name ?? 'fixture root' },
    ...children,
  ]);
  const failures: string[] = [];
  try {
    reapSnapshottedDescendants(children, matchesStartToken, killOne);
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }
  if (matchesStartToken(pid, startToken)) {
    try {
      killOne(pid);
    } catch (error) {
      failures.push(`root pid ${pid}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length > 0) throw new Error(failures.join('; '));
  return children;
}
