import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, readdirSync, readFileSync, readlinkSync, statSync, promises as fsPromises } from 'node:fs';
import { promisify } from 'node:util';
import { logger } from '../utils/logger.js';
import { killProcessTree } from './kill-process-tree.js';
import { isPidAlive, type PidInfo } from '../supervisor/process-registry.js';
import { readOwnedWorkerPidInfo } from '../supervisor/index.js';
import { waitForHealth } from '../services/infrastructure/HealthMonitor.js';
import { captureProcessStartToken, isSameProcess, normalizeProcessName, withUtcStartTokenPrefix } from './process-identity.js';
import { readWedgedWorkerUptimeSeconds } from './hook-constants.js';
import { DATA_DIR, USER_SETTINGS_PATH, paths } from './paths.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';

const execFileAsync = promisify(execFile);

const CHROMA_SIDECAR_NAME_PATTERN = /^(uv|uvx|python|chroma-mcp)(\.exe)?$/i;

export function isChromaSidecarName(name: string): boolean {
  return CHROMA_SIDECAR_NAME_PATTERN.test(name.trim());
}

const CHROMA_MCP_CMDLINE_PATTERN = /chroma[-_]mcp/i;

function isChromaSidecarCandidate(row: WindowsProcessRow): boolean {
  return isChromaSidecarName(row.name) || (row.cmdline !== null && CHROMA_MCP_CMDLINE_PATTERN.test(row.cmdline));
}

const CIM_START_TOKEN = /^\d{14}\.\d{6}$/;

export interface WindowsProcessRow {
  pid: number;
  ppid: number;
  name: string;
  startToken: string | null;
  cmdline: string | null;
  uid?: number | null;
}

export function chromaCmdlineMatchesDataDir(cmdline: string | null, dataDir: string): boolean {
  if (!cmdline) return false;
  const normalizedCmdline = cmdline.toLowerCase().replace(/\\/g, '/');
  const flagIndex = normalizedCmdline.indexOf('--data-dir');
  if (flagIndex < 0) return false;
  let value = normalizedCmdline.slice(flagIndex + '--data-dir'.length).trim();
  if (value.startsWith('"')) {
    const endQuote = value.indexOf('"', 1);
    value = endQuote < 0 ? value.slice(1) : value.slice(1, endQuote);
  }
  const normalizedDir = dataDir.toLowerCase().replace(/\\/g, '/');
  return (
    value === normalizedDir ||
    (value.startsWith(normalizedDir) && value[normalizedDir.length] === '/')
  );
}

function cappedTimeoutMs(ownTimeoutMs: number, capMs: number | undefined): number {
  return capMs === undefined ? ownTimeoutMs : Math.max(1, Math.min(ownTimeoutMs, capMs));
}

async function readWindowsProcessTableWithNames(capMs?: number): Promise<WindowsProcessRow[] | null> {
  try {
    const result = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,@{Name='StartToken';Expression={$_.CreationDate.ToString('yyyyMMddHHmmss.ffffff')}} | ConvertTo-Json -Compress",
      ],
      { timeout: cappedTimeoutMs(30_000, capMs), windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
    );
    const parsed = JSON.parse(result.stdout) as unknown;
    const rawRows = Array.isArray(parsed) ? parsed : parsed === null ? [] : [parsed];
    const rows: WindowsProcessRow[] = [];
    for (const row of rawRows as Array<Record<string, unknown>>) {
      const name = typeof row.Name === 'string' ? row.Name.trim() : '';
      if (!name) continue;
      const pid = typeof row.ProcessId === 'number' ? row.ProcessId : Number.parseInt(String(row.ProcessId), 10);
      const ppid = typeof row.ParentProcessId === 'number' ? row.ParentProcessId : Number.parseInt(String(row.ParentProcessId), 10);
      if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
      rows.push({
        pid,
        ppid,
        name,
        cmdline: typeof row.CommandLine === 'string' ? row.CommandLine : null,
        startToken: typeof row.StartToken === 'string' && row.StartToken.length > 0 ? row.StartToken : null,
      });
    }
    return rows;
  } catch (error) {
    logger.warn(
      'PROCESS',
      'Cannot enumerate the Windows process table with names — ghost-port reclaim disabled',
      { error: error instanceof Error ? error.message : String(error) }
    );
    return null;
  }
}

function readLinuxProcessTableWithNames(): WindowsProcessRow[] {
  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch (error) {
    logger.warn(
      'PROCESS',
      'Cannot read /proc — orphan chroma-mcp sweep disabled for this attempt',
      { error: error instanceof Error ? error.message : String(error) }
    );
    return [];
  }

  const rows: WindowsProcessRow[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number.parseInt(entry, 10);
    let raw: string;
    try {
      raw = readFileSync(`/proc/${entry}/stat`, 'utf-8');
    } catch {
      continue;
    }
    const stat = parseLinuxProcStat(raw);
    if (!stat) continue;
    let name = '';
    let cmdline: string | null = null;
    let uid: number | null = null;
    try {
      uid = statSync(`/proc/${entry}`).uid;
    } catch { }
    try {
      name = readFileSync(`/proc/${entry}/comm`, 'utf-8').trim();
    } catch { }
    try {
      cmdline = readFileSync(`/proc/${entry}/cmdline`, 'utf-8').split('\0').filter(Boolean).join(' ') || null;
    } catch { }
    rows.push({ pid, ppid: stat.ppid, name, cmdline, uid, startToken: stat.startToken });
  }
  return rows;
}

export function parseLinuxProcStat(raw: string): { ppid: number; startToken: string | null } | null {
  const tailStart = raw.lastIndexOf(') ');
  if (tailStart < 0) return null;
  const fields = raw.slice(tailStart + 2).split(' ');
  const ppid = Number.parseInt(fields[1] ?? '', 10);
  if (!Number.isFinite(ppid)) return null;
  const starttime = fields[19];
  return { ppid, startToken: starttime && /^\d+$/.test(starttime) ? starttime : null };
}

async function readMacProcessTableWithNames(capMs?: number): Promise<WindowsProcessRow[]> {
  let stdout: string;
  try {
    const result = await execFileAsync('ps', ['-eo', 'pid=,ppid=,uid=,lstart=,command='], {
      timeout: cappedTimeoutMs(10_000, capMs),
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' },
    });
    stdout = result.stdout;
  } catch (error) {
    logger.warn(
      'PROCESS',
      'Cannot enumerate the process table with names — orphan chroma-mcp sweep disabled for this attempt',
      { error: error instanceof Error ? error.message : String(error) }
    );
    return [];
  }
  return parseMacProcessTable(stdout);
}

export function parseMacProcessTable(stdout: string): WindowsProcessRow[] {
  const rows: WindowsProcessRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(
      /^(\d+)\s+(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/
    );
    if (!match) continue;
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      uid: Number.parseInt(match[3]!, 10),
      name: normalizeProcessName(match[5]!.split(' ')[0] ?? ''),
      cmdline: match[5]!.trim().length > 0 ? match[5]! : null,
      startToken: withUtcStartTokenPrefix(match[4]!.trim()),
    });
  }
  return rows;
}

function readProcessTableWithNames(capMs?: number): Promise<WindowsProcessRow[] | null> {
  if (process.platform === 'win32') return readWindowsProcessTableWithNames(capMs);
  if (process.platform === 'linux') return Promise.resolve(readLinuxProcessTableWithNames());
  return readMacProcessTableWithNames(capMs);
}

async function listListeningOwnerPids(port: number, capMs?: number): Promise<number[] | null> {
  try {
    const result = await execFileAsync('netstat', ['-ano'], {
      timeout: cappedTimeoutMs(15_000, capMs),
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return parseNetstatListeningPids(result.stdout, port);
  } catch (error) {
    logger.warn(
      'PROCESS',
      'netstat failed — ghost-port reclaim disabled for this attempt',
      { port, error: error instanceof Error ? error.message : String(error) }
    );
    return null;
  }
}

async function listListeningOwnerPidsPosix(port: number, capMs?: number): Promise<number[] | null> {
  try {
    const result = await execFileAsync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      timeout: cappedTimeoutMs(10_000, capMs),
      maxBuffer: 1024 * 1024,
    });
    return parsePidLines(result.stdout);
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: unknown };
    if (failure.code === 1 && typeof failure.stdout === 'string' && failure.stdout.trim() === '') {
      return [];
    }
    logger.warn('PROCESS', 'lsof failed — cannot verify the worker port owner', {
      port,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function parsePidLines(output: string): number[] {
  const pids = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    const pid = Number.parseInt(line.trim(), 10);
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

export function parseProcNetTcpListenInodes(table: string, port: number): string[] {
  const portHex = port.toString(16).toUpperCase().padStart(4, '0');
  const inodes: string[] = [];
  for (const line of table.split(/\r?\n/).slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10) continue;
    if (fields[1].split(':').pop()?.toUpperCase() === portHex && fields[3] === '0A' && fields[9] !== '0') {
      inodes.push(fields[9]);
    }
  }
  return inodes;
}

export function listListeningOwnerPidsLinux(port: number, options: {
  deadlineAt?: number | null;
  now?: () => number;
} = {}): number[] | null {
  const deadlineAt = options.deadlineAt ?? null;
  const now = options.now ?? Date.now;
  const expired = () => deadlineAt !== null && now() >= deadlineAt;
  if (expired()) return null;
  const inodes = new Set<string>();
  let readTable = false;
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    if (expired()) return null;
    try {
      for (const inode of parseProcNetTcpListenInodes(readFileSync(file, 'utf8'), port)) inodes.add(inode);
      readTable = true;
    } catch { }
  }
  if (!readTable || expired()) return null;
  if (inodes.size === 0) return [];
  let entries: string[];
  try { entries = readdirSync('/proc'); } catch { return null; }
  const owners = new Set<number>();
  for (const entry of entries) {
    if (expired()) return null;
    if (!/^\d+$/.test(entry)) continue;
    let fds: string[];
    try { fds = readdirSync(`/proc/${entry}/fd`); } catch { continue; }
    for (const fd of fds) {
      if (expired()) return null;
      try {
        const socket = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${entry}/fd/${fd}`));
        if (socket && inodes.has(socket[1])) {
          owners.add(Number.parseInt(entry, 10));
          break;
        }
      } catch { }
    }
  }
  return expired() ? null : [...owners];
}

async function readPosixCommandLine(pid: number, capMs?: number): Promise<string | null> {
  if (process.platform === 'linux') {
    try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ') || null; }
    catch { return null; }
  }

  try {
    const result = await execFileAsync('ps', ['-p', String(pid), '-o', 'command='], { timeout: cappedTimeoutMs(5_000, capMs) });
    const cmdline = result.stdout.trim();
    return cmdline.length > 0 ? cmdline : null;
  } catch {
    return null;
  }
}

export function parseNetstatListeningPids(netstatOutput: string, port: number): number[] {
  const pids = new Set<number>();
  const addressSuffix = `:${port}`;
  for (const rawLine of netstatOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/^TCP\b/i.test(line)) continue;
    const fields = line.split(/\s+/);
    const localAddress = fields[1];
    if (!localAddress?.endsWith(addressSuffix)) continue;
    if (fields[3] !== 'LISTENING') continue;
    const pid = Number.parseInt(fields[4] ?? '', 10);
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

export type GhostPortReclaimResult =
  | { reclaimed: true; killedPids: number[] }
  | {
      reclaimed: false;
      reason:
        | 'not-supported'
        | 'netstat-unreadable'
        | 'no-listener'
        | 'owner-alive'
        | 'table-unreadable'
        | 'no-chroma-descendants'
        | 'kill-failed'
        | 'still-bound'
        | 'owner-booting'
        | 'owner-responding'
        | 'owner-progressing'
        | 'owner-identity-mismatch'
        | 'out-of-budget';
      killedPids?: number[];
    };

interface KillTreeOptions {
  requireStartToken?: boolean;
  expectedStartToken?: string | null;
  signalMode: 'immediate' | 'graceful';
}

export interface ProcessIdentity {
  startToken: string | null;
  cmdline: string | null;
}

const WORKER_CMDLINE_PATTERN = /worker-service/i;
const DAEMON_COMMAND = /(?:^|[\\/\s"])worker-service\.cjs"?\s+--daemon(?:\s|$)/i;

const WEDGED_HEALTH_PROBE_TIMEOUT_MS = 1_500;
const WEDGED_HEALTH_PROBE_SPACING_MS = 1_000;

const RECLAIM_KILL_BUDGET_MS = 5_500;
const RECLAIM_MIN_BUDGET_MS = 2 * WEDGED_HEALTH_PROBE_TIMEOUT_MS + WEDGED_HEALTH_PROBE_SPACING_MS + RECLAIM_KILL_BUDGET_MS;

export interface GhostPortReclaimDeps {
  isWin32?: () => boolean;
  listOwners?: (port: number, capMs?: number) => Promise<number[] | null>;
  readTable?: (capMs?: number) => Promise<WindowsProcessRow[] | null>;
  killTree?: (pid: number, options: KillTreeOptions) => Promise<void>;
  dataDir?: () => string | null;
  readOwnedWorker?: () => PidInfo | null;
  probeHealth?: (port: number) => Promise<boolean>;
  readIdentity?: (pid: number, capMs?: number) => Promise<ProcessIdentity>;
  minOwnerAgeSeconds?: number;
  readHeartbeat?: () => WorkerHeartbeat | null;
  heartbeatStaleMs?: number;
  maxSilentProtectionMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  deadlineAt?: number | null;
}

interface WedgedReclaimDeps {
  listOwners: (port: number) => Promise<number[] | null>;
  killTree: (pid: number, options: KillTreeOptions) => Promise<void>;
  readOwnedWorker: () => PidInfo | null;
  probeHealth: (port: number) => Promise<boolean>;
  readIdentity: (pid: number) => Promise<ProcessIdentity>;
  minOwnerAgeSeconds: number;
  readHeartbeat: () => WorkerHeartbeat | null;
  heartbeatStaleMs: number;
  maxSilentProtectionMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  hasKillBudget: () => boolean;
}

async function reclaimWedgedOwnedWorker(
  port: number,
  deps: WedgedReclaimDeps,
): Promise<GhostPortReclaimResult | null> {
  const primary = deps.readOwnedWorker();
  const fallback = primary === null ? heartbeatOwner(deps.readHeartbeat()) : null;
  const owned = primary ?? fallback;
  if (owned === null || owned.port !== port) return null;
  const refuse = (
    reason: 'owner-booting' | 'owner-responding' | 'owner-progressing' | 'owner-identity-mismatch' | 'netstat-unreadable' | 'out-of-budget',
    details: Record<string, unknown> = {},
  ): GhostPortReclaimResult => {
    logger.info('PROCESS', 'Wedged-worker reclaim declined', { port, pid: owned.pid, reason, ...details });
    return { reclaimed: false, reason, killedPids: [] };
  };

  const ageSeconds = (deps.now() - Date.parse(owned.startedAt)) / 1000;
  if (!Number.isFinite(ageSeconds) || ageSeconds < deps.minOwnerAgeSeconds) {
    return refuse('owner-booting', { ageSeconds, minOwnerAgeSeconds: deps.minOwnerAgeSeconds });
  }

  for (let probe = 0; probe < 2; probe++) {
    if (probe > 0) await deps.sleep(WEDGED_HEALTH_PROBE_SPACING_MS);
    if (await deps.probeHealth(port)) return refuse('owner-responding');
  }

  const listeners = await deps.listOwners(port);
  if (listeners === null) return refuse('netstat-unreadable');
  if (!listeners.includes(owned.pid)) {
    logger.info('PROCESS', 'Wedged-worker reclaim: our worker does not own the port — deferring to the ghost-listener check', {
      port,
      pid: owned.pid,
      listeners,
    });
    return null;
  }

  const heartbeat = deps.readHeartbeat();
  if (heartbeat?.pid === owned.pid) {
    const nowMs = deps.now();
    const heartbeatAgeMs = Math.max(0, nowMs - heartbeat.beatAtMs);
    const sinceLastResponseMs = Math.max(0, nowMs - heartbeat.lastResponseAtMs);
    if (heartbeatAgeMs < deps.heartbeatStaleMs && sinceLastResponseMs < deps.maxSilentProtectionMs) {
      return refuse('owner-progressing', { heartbeatAgeMs, sinceLastResponseMs });
    }
  }

  const identity = await deps.readIdentity(owned.pid);
  if (fallback) {
    const lastBeat = deps.readHeartbeat();
    const latest = heartbeatOwner(lastBeat);
    if (listeners.length !== 1 || !identity.cmdline || !DAEMON_COMMAND.test(identity.cmdline)
      || identity.startToken !== fallback.startToken || latest?.startToken !== fallback.startToken
      || latest?.pid !== fallback.pid || latest?.port !== port || latest.startedAt !== fallback.startedAt
      || lastBeat?.beatAtMs !== heartbeat?.beatAtMs || deps.readOwnedWorker() !== null) return refuse('owner-identity-mismatch');
  }
  const tokenMismatch = owned.startToken !== undefined
    && identity.startToken !== null
    && identity.startToken !== owned.startToken;
  if (tokenMismatch || identity.cmdline === null || !WORKER_CMDLINE_PATTERN.test(identity.cmdline)) {
    return refuse('owner-identity-mismatch', { tokenMismatch, hasCmdline: identity.cmdline !== null });
  }
  if (!deps.hasKillBudget()) return refuse('out-of-budget');

  logger.warn('PROCESS', 'Reclaiming wedged worker: past its boot grace, silent on two health probes, and still holding the port', {
    port,
    pid: owned.pid,
    ageSeconds: Math.round(ageSeconds),
  });

  try {
    await deps.killTree(owned.pid, {
      expectedStartToken: identity.startToken ?? owned.startToken ?? undefined,
      ...(fallback ? { requireStartToken: true } : {}),
      signalMode: 'graceful',
    });
  } catch (error) {
    logger.error(
      'PROCESS',
      'Wedged-worker reclaim tree-kill failed',
      { port, pid: owned.pid },
      error instanceof Error ? error : new Error(String(error))
    );
    return { reclaimed: false, reason: 'kill-failed', killedPids: [] };
  }

  const after = await deps.listOwners(port);
  if (after !== null && after.length === 0) {
    logger.info('PROCESS', 'Wedged worker reclaimed — port is free again', { port, killedPids: [owned.pid] });
    return { reclaimed: true, killedPids: [owned.pid] };
  }
  logger.warn('PROCESS', 'Wedged-worker reclaim killed the worker but the port is still bound', {
    port,
    pid: owned.pid,
    stillOwnedBy: after,
  });
  return { reclaimed: false, reason: 'still-bound', killedPids: [owned.pid] };
}

async function readProcessIdentity(
  pid: number,
  isWin32: boolean,
  readTable: (capMs?: number) => Promise<WindowsProcessRow[] | null>,
  capMs?: number,
): Promise<ProcessIdentity> {
  const startToken = captureProcessStartToken(pid);
  const cmdline = isWin32
    ? (await readTable(capMs))?.find(row => row.pid === pid)?.cmdline ?? null
    : await readPosixCommandLine(pid, capMs);
  if (!isSameProcess(pid, startToken)) return { startToken: null, cmdline: null };
  return { startToken, cmdline };
}

export async function reclaimGhostListeningPort(
  port: number,
  deps: GhostPortReclaimDeps = {}
): Promise<GhostPortReclaimResult> {
  const isWin32 = deps.isWin32 ?? (() => process.platform === 'win32');
  const now = deps.now ?? Date.now;
  const deadlineAt = deps.deadlineAt ?? null;
  const lacksBudget = (needMs: number): boolean => deadlineAt !== null && deadlineAt - now() < needMs;
  const readCapMs = (): number | undefined => (deadlineAt === null ? undefined : Math.max(1, deadlineAt - now()));
  if (lacksBudget(RECLAIM_MIN_BUDGET_MS)) {
    logger.info('PROCESS', 'Port reclaim skipped: not enough of the hook budget is left to finish one', {
      port,
      remainingMs: readCapMs(),
      neededMs: RECLAIM_MIN_BUDGET_MS,
    });
    return { reclaimed: false, reason: 'out-of-budget', killedPids: [] };
  }

  const readOwners = deps.listOwners
    ?? ((p: number, capMs?: number) => (isWin32()
      ? listListeningOwnerPids(p, capMs)
      : process.platform === 'linux'
        ? Promise.resolve(listListeningOwnerPidsLinux(p, { deadlineAt, now }))
        : listListeningOwnerPidsPosix(p, capMs)));
  const listOwners = (p: number) => readOwners(p, readCapMs());
  const readProcessTable = deps.readTable ?? readWindowsProcessTableWithNames;
  const readTable = () => readProcessTable(readCapMs());
  const killTree = deps.killTree ?? ((pid, options) => killProcessTree(pid, options));
  const dataDir = deps.dataDir ?? (() => DATA_DIR);
  const readIdentity = deps.readIdentity
    ?? ((pid: number, capMs?: number) => readProcessIdentity(pid, isWin32(), readProcessTable, capMs));

  const wedged = await reclaimWedgedOwnedWorker(port, {
    listOwners,
    killTree,
    readOwnedWorker: deps.readOwnedWorker ?? readOwnedWorkerPidInfo,
    probeHealth: deps.probeHealth ?? ((p: number) => waitForHealth(p, WEDGED_HEALTH_PROBE_TIMEOUT_MS)),
    readIdentity: (pid: number) => readIdentity(pid, readCapMs()),
    minOwnerAgeSeconds: deps.minOwnerAgeSeconds ?? readWedgedWorkerUptimeSeconds(),
    readHeartbeat: deps.readHeartbeat ?? (() => readWorkerHeartbeat()),
    heartbeatStaleMs: deps.heartbeatStaleMs ?? readWorkerHeartbeatStaleMs(),
    maxSilentProtectionMs: deps.maxSilentProtectionMs ?? MAX_SILENT_PROTECTION_MS,
    now,
    sleep: deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))),
    hasKillBudget: () => !lacksBudget(RECLAIM_KILL_BUDGET_MS),
  });
  if (wedged !== null) return wedged;

  if (!isWin32()) {
    return { reclaimed: false, reason: 'not-supported', killedPids: [] };
  }

  const owners = await listOwners(port);
  if (owners === null) return { reclaimed: false, reason: 'netstat-unreadable', killedPids: [] };
  if (owners.length === 0) return { reclaimed: false, reason: 'no-listener', killedPids: [] };

  const table = await readTable();
  if (table === null) return { reclaimed: false, reason: 'table-unreadable', killedPids: [] };

  const aliveOwners = owners.filter(owner => isPidAlive(owner));
  if (aliveOwners.length > 0) {
    return { reclaimed: false, reason: 'owner-alive', killedPids: [] };
  }

  const childrenByParent = new Map<number, WindowsProcessRow[]>();
  for (const row of table) {
    const siblings = childrenByParent.get(row.ppid);
    if (siblings) siblings.push(row);
    else childrenByParent.set(row.ppid, [row]);
  }

  const killTargets = new Map<number, WindowsProcessRow>();

  const seen = new Set<number>();
  const tokenByPid = new Map<number, string | null>();
  for (const row of table) tokenByPid.set(row.pid, row.startToken);
  const walk = (parentPid: number): void => {
    const parentToken = tokenByPid.get(parentPid) ?? null;
    for (const child of childrenByParent.get(parentPid) ?? []) {
      if (seen.has(child.pid)) continue;
      // Windows keeps stale parent PIDs and reuses PIDs: a child older than the
      // process now holding its parent PID is not that process's descendant.
      if (
        parentToken !== null && child.startToken !== null &&
        CIM_START_TOKEN.test(parentToken) && CIM_START_TOKEN.test(child.startToken) &&
        child.startToken < parentToken
      ) continue;
      seen.add(child.pid);
      walk(child.pid);
      if (isChromaSidecarName(child.name)) killTargets.set(child.pid, child);
    }
  };
  for (const owner of owners) walk(owner);

  const ownDataDir = dataDir();
  if (ownDataDir) {
    for (const row of table) {
      if (killTargets.has(row.pid)) continue;
      if (!isChromaSidecarName(row.name)) continue;
      if (chromaCmdlineMatchesDataDir(row.cmdline, ownDataDir)) {
        killTargets.set(row.pid, row);
      }
    }
  }

  if (killTargets.size === 0) {
    logger.info('PROCESS', 'Ghost listener owner is dead but no chroma-sidecar descendants found', {
      port,
      deadOwners: owners,
      processTableRows: table.length,
      dataDir: ownDataDir ?? '(unresolved)',
    });
    return { reclaimed: false, reason: 'no-chroma-descendants', killedPids: [] };
  }
  logger.warn('PROCESS', 'Reclaiming ghost listener: killing dead worker\'s surviving chroma sidecar chain', {
    port,
    deadOwners: owners,
    targets: [...killTargets.values()].map(target => ({ pid: target.pid, name: target.name })),
  });

  const killedPids: number[] = [];
  for (const target of killTargets.values()) {
    if (lacksBudget(RECLAIM_KILL_BUDGET_MS)) {
      logger.info('PROCESS', 'Ghost-listener reclaim stopped before a kill: the hook budget is spent', { port, killedPids });
      return { reclaimed: false, reason: 'out-of-budget', killedPids };
    }
    try {
      await killTree(target.pid, {
        expectedStartToken: target.startToken,
        signalMode: 'immediate',
      });
      killedPids.push(target.pid);
    } catch (error) {
      logger.error(
        'PROCESS',
        'Ghost-port reclaim tree-kill failed',
        { port, pid: target.pid },
        error instanceof Error ? error : new Error(String(error))
      );
      return { reclaimed: false, reason: 'kill-failed', killedPids };
    }
  }

  const after = await listOwners(port);
  if (after !== null && after.length === 0) {
    logger.info('PROCESS', 'Ghost listener reclaimed — port is free again', { port, killedPids });
    return { reclaimed: true, killedPids };
  }
  logger.warn('PROCESS', 'Ghost-port reclaim killed the sidecar chain but the port is still bound', {
    port,
    killedPids,
    stillOwnedBy: after,
  });
  return { reclaimed: false, reason: 'still-bound', killedPids };
}

export interface OrphanSweepDeps {
  dataDir: () => string | null;
  stillOwnsStore?: () => boolean;
  readTable?: (capMs?: number) => Promise<WindowsProcessRow[] | null>;
  killTree?: (pid: number, options: KillTreeOptions) => Promise<void>;
  ownUid?: () => number | null;
  platform?: NodeJS.Platform;
}

export function chromaCmdlineNamesExactDataDir(
  cmdline: string | null,
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!cmdline) return false;
  const flagIndex = cmdline.indexOf('--data-dir');
  if (flagIndex < 0) return false;
  let value = cmdline.slice(flagIndex + '--data-dir'.length).trim();
  if (value.startsWith('=')) value = value.slice(1);
  if (value.startsWith('"')) {
    const endQuote = value.indexOf('"', 1);
    value = endQuote < 0 ? value.slice(1) : value.slice(1, endQuote);
  }
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const normalize = (dir: string): string => {
    const slashed = dir.replace(/\\/g, '/').replace(/\/+$/, '');
    return caseInsensitive ? slashed.toLowerCase() : slashed;
  };
  return normalize(value) === normalize(dataDir);
}

export async function reclaimOrphanChromaDataDirWriters(deps: OrphanSweepDeps): Promise<{ killedPids: number[] }> {
  const dataDir = deps.dataDir;
  const stillOwnsStore = deps.stillOwnsStore ?? (() => true);
  const platform = deps.platform ?? process.platform;
  const ownUid = (deps.ownUid ?? (() => (typeof process.getuid === 'function' ? process.getuid() : null)))();
  const readTable = deps.readTable ?? readProcessTableWithNames;
  const killTree = deps.killTree ?? ((pid: number, options: KillTreeOptions) => killProcessTree(pid, options));

  const ownDataDir = dataDir();
  if (!ownDataDir) return { killedPids: [] };

  const table = await readTable();
  if (table === null) {
    logger.warn('PROCESS', 'Cannot enumerate the process table — refusing to guess at chroma orphans');
    return { killedPids: [] };
  }
  if (!stillOwnsStore()) {
    logger.debug('PROCESS', 'Chroma connection cancelled during the orphan sweep table read; killing nothing');
    return { killedPids: [] };
  }

  const targets = table.filter(
    row =>
      row.pid !== process.pid &&
      (ownUid === null || row.uid === ownUid) &&
      isChromaSidecarCandidate(row) &&
      chromaCmdlineNamesExactDataDir(row.cmdline, ownDataDir, platform)
  );
  if (targets.length === 0) return { killedPids: [] };

  logger.warn('PROCESS', 'Killing orphaned chroma-mcp sidecar(s) still holding this install\'s chroma data dir', {
    dataDir: ownDataDir,
    targets: targets.map(target => ({ pid: target.pid, ppid: target.ppid, name: target.name })),
  });

  const killedPids: number[] = [];
  for (const target of targets) {
    if (!stillOwnsStore()) {
      logger.debug('PROCESS', 'Chroma connection cancelled mid-sweep; leaving the remaining targets alone');
      break;
    }
    try {
      await killTree(target.pid, {
        expectedStartToken: target.startToken,
        signalMode: 'graceful',
      });
      killedPids.push(target.pid);
    } catch (error) {
      logger.error(
        'PROCESS',
        'Orphan chroma-mcp tree-kill failed; leaving the rest of the sweep to proceed',
        { pid: target.pid },
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }
  return { killedPids };
}


export const WORKER_HEARTBEAT_INTERVAL_MS = 5_000;
export const MAX_SILENT_PROTECTION_MS = 600_000;
const WORKER_HEARTBEAT_STALE_DEFAULT_MS = 120_000;

export interface WorkerHeartbeat extends Partial<Pick<PidInfo, 'port' | 'startedAt' | 'startToken'>> {
  pid: number;
  beatAtMs: number;
  lastResponseAtMs: number;
}

function heartbeatOwner(beat: WorkerHeartbeat | null): PidInfo | null {
  if (!beat || !Number.isSafeInteger(beat.pid) || beat.pid <= 0
    || typeof beat.port !== 'number' || !Number.isInteger(beat.port) || beat.port < 1 || beat.port > 65535
    || typeof beat.startToken !== 'string' || !beat.startToken.trim()
    || typeof beat.startedAt !== 'string' || !(Date.parse(beat.startedAt) <= beat.beatAtMs)) return null;
  return { pid: beat.pid, port: beat.port, startToken: beat.startToken, startedAt: beat.startedAt };
}

export function readWorkerHeartbeatStaleMs(
  env: NodeJS.ProcessEnv = process.env,
  settingsPath: string = USER_SETTINGS_PATH,
): number {
  const raw = env.MEMINDEX_WORKER_HEARTBEAT_STALE_MS
    ?? SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true }).MEMINDEX_WORKER_HEARTBEAT_STALE_MS;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 10_000 && value <= 3_600_000
    ? value : WORKER_HEARTBEAT_STALE_DEFAULT_MS;
}

export function readWorkerHeartbeat(heartbeatPath: string = paths.workerHeartbeat()): WorkerHeartbeat | null {
  try {
    const parsed = JSON.parse(readFileSync(heartbeatPath, 'utf8')) as Partial<WorkerHeartbeat> | null;
    if (parsed && Number.isSafeInteger(parsed.pid) && Number.isFinite(parsed.beatAtMs) && Number.isFinite(parsed.lastResponseAtMs)) {
      return { ...heartbeatOwner(parsed as WorkerHeartbeat), pid: parsed.pid!, beatAtMs: parsed.beatAtMs!, lastResponseAtMs: parsed.lastResponseAtMs! };
    }
  } catch { }
  return null;
}

export interface WorkerHeartbeatOptions {
  owner?: PidInfo;
  pidFilePath?: string;
  isShuttingDown?: () => boolean;
  readLastResponseAtMs: () => number | null;
  heartbeatPath?: string;
  intervalMs?: number;
  pid?: number;
  now?: () => number;
}

export function startWorkerHeartbeat(options: WorkerHeartbeatOptions): () => void {
  const heartbeatPath = options.heartbeatPath ?? paths.workerHeartbeat();
  const pid = options.pid ?? process.pid;
  const now = options.now ?? Date.now;
  const startedAtMs = now();
  let writing = false;
  let stopped = false;
  const beat = () => {
    if (writing) return;
    writing = true;
    const owner = options.owner;
    const heartbeat: WorkerHeartbeat = {
      ...(owner?.pid === pid && owner.startToken ? { port: owner.port, startedAt: owner.startedAt, startToken: owner.startToken } : {}),
      pid, beatAtMs: now(), lastResponseAtMs: options.readLastResponseAtMs() ?? startedAtMs,
    };
    const tmpPath = `${heartbeatPath}.${pid}.${randomUUID()}.tmp`;
    void fsPromises.writeFile(tmpPath, JSON.stringify(heartbeat), { flag: 'wx', mode: 0o600 })
      .then(async () => {
        const pidFile = options.pidFilePath;
        if (pidFile && pid === process.pid && heartbeat.startToken && options.isShuttingDown) {
          try {
            await fsPromises.lstat(pidFile);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !stopped && !options.isShuttingDown()) {
              try {
                linkSync(tmpPath, pidFile);
              } catch {
                // A successor won, or hard links are unavailable. Keep the beat.
              }
            }
          }
        }
        await fsPromises.rename(tmpPath, heartbeatPath);
      })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') return fsPromises.unlink(tmpPath).catch(() => {});
      })
      .finally(() => { writing = false; });
  };
  beat();
  const timer = setInterval(beat, options.intervalMs ?? WORKER_HEARTBEAT_INTERVAL_MS);
  timer.unref?.();
  return () => { stopped = true; clearInterval(timer); };
}
