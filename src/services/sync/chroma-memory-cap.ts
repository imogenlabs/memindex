import { execFile } from 'child_process';
import { readdirSync, readFileSync } from 'fs';
import { promisify } from 'util';
import { logger } from '../../utils/logger.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_CHROMA_MEMORY_LIMIT_MB = 2048;
export const MIN_CHROMA_MEMORY_LIMIT_MB = 256;
export const CHROMA_MEMORY_CHECK_INTERVAL_MS = 60_000;
export const CHROMA_MEMORY_RECYCLE_MIN_GAP_MS = 15 * 60_000;

export function parseChromaMemoryLimitBytes(raw: unknown): number | null {
  const trimmed = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : '';
  const megabytes = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : DEFAULT_CHROMA_MEMORY_LIMIT_MB;
  if (megabytes === 0) return null;
  return Math.max(MIN_CHROMA_MEMORY_LIMIT_MB, megabytes) * 1024 * 1024;
}

interface MemoryRow {
  pid: number;
  ppid: number;
  bytes: number;
}

function readMemoryTableLinux(): MemoryRow[] {
  const rows: MemoryRow[] = [];
  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch {
    return rows;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let status: string;
    try {
      status = readFileSync(`/proc/${entry}/status`, 'utf-8');
    } catch {
      continue;
    }
    const ppid = /^PPid:\s+(\d+)/m.exec(status);
    const rss = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    if (!ppid) continue;
    rows.push({
      pid: Number.parseInt(entry, 10),
      ppid: Number.parseInt(ppid[1]!, 10),
      bytes: rss ? Number.parseInt(rss[1]!, 10) * 1024 : 0,
    });
  }
  return rows;
}

async function readMemoryTablePosix(): Promise<MemoryRow[]> {
  const result = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid=,rss='], {
    timeout: 10_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
  });
  const rows: MemoryRow[] = [];
  for (const line of result.stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
    if (!match) continue;
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      bytes: Number.parseInt(match[3]!, 10) * 1024,
    });
  }
  return rows;
}

async function readMemoryTableWindows(): Promise<MemoryRow[]> {
  const result = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Csv -NoTypeInformation',
    ],
    { timeout: 30_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
  );
  const rows: MemoryRow[] = [];
  for (const line of result.stdout.split(/\r?\n/).slice(1)) {
    const match = line.match(/^"(\d+)","(\d+)","(\d*)"$/);
    if (!match) continue;
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      bytes: match[3] ? Number.parseInt(match[3], 10) : 0,
    });
  }
  return rows;
}

export function sumTreeMemory(rows: MemoryRow[], rootPid: number): number | null {
  const root = rows.find(row => row.pid === rootPid);
  if (!root) return null;
  const childrenByParent = new Map<number, MemoryRow[]>();
  for (const row of rows) {
    const siblings = childrenByParent.get(row.ppid);
    if (siblings) siblings.push(row);
    else childrenByParent.set(row.ppid, [row]);
  }
  let total = 0;
  const seen = new Set<number>();
  const stack = [root];
  while (stack.length > 0) {
    const row = stack.pop()!;
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    total += row.bytes;
    stack.push(...(childrenByParent.get(row.pid) ?? []));
  }
  return total;
}

export async function readProcessTreeMemoryBytes(rootPid: number): Promise<number | null> {
  try {
    const rows = process.platform === 'linux'
      ? readMemoryTableLinux()
      : process.platform === 'win32'
        ? await readMemoryTableWindows()
        : await readMemoryTablePosix();
    return sumTreeMemory(rows, rootPid);
  } catch (error: unknown) {
    logger.debug('CHROMA_MCP', 'Could not read the search index process memory', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export interface ChromaMemoryWatchdogOptions {
  limitBytes: number;
  getRootPid: () => number | null;
  readTreeBytes?: (rootPid: number) => Promise<number | null>;
  recycle: (treeBytes: number) => Promise<boolean>;
  intervalMs?: number;
  minGapMs?: number;
  now?: () => number;
}

export type ChromaMemoryCheck = 'no-process' | 'unknown' | 'under-cap' | 'recycled' | 'skipped' | 'held-back';

export class ChromaMemoryWatchdog {
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking: Promise<ChromaMemoryCheck> | null = null;
  private lastRecycleAt: number | null = null;
  private heldBackLogged = false;
  private recycles = 0;

  constructor(private readonly options: ChromaMemoryWatchdogOptions) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.check(); }, this.options.intervalMs ?? CHROMA_MEMORY_CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get recycleCount(): number {
    return this.recycles;
  }

  check(): Promise<ChromaMemoryCheck> {
    if (!this.checking) {
      this.checking = this.runCheck().finally(() => { this.checking = null; });
    }
    return this.checking;
  }

  private async runCheck(): Promise<ChromaMemoryCheck> {
    const rootPid = this.options.getRootPid();
    if (rootPid === null) return 'no-process';
    const treeBytes = await (this.options.readTreeBytes ?? readProcessTreeMemoryBytes)(rootPid);
    if (treeBytes === null) return 'unknown';
    const { limitBytes } = this.options;
    if (treeBytes <= limitBytes) return 'under-cap';

    const now = (this.options.now ?? Date.now)();
    const minGapMs = this.options.minGapMs ?? CHROMA_MEMORY_RECYCLE_MIN_GAP_MS;
    if (this.lastRecycleAt !== null && now - this.lastRecycleAt < minGapMs) {
      if (!this.heldBackLogged) {
        this.heldBackLogged = true;
        logger.warn('CHROMA_MCP', `The search index process is over its memory cap again soon after a restart (${toMb(treeBytes)} MB, cap ${toMb(limitBytes)} MB). It will not be restarted again for ${Math.round(minGapMs / 60_000)} minutes. If this keeps happening, the index needs more room: raise MEMINDEX_CHROMA_MEMORY_LIMIT_MB.`, {
          treeMb: toMb(treeBytes),
          limitMb: toMb(limitBytes),
        });
      }
      return 'held-back';
    }

    logger.warn('CHROMA_MCP', `The search index process is using ${toMb(treeBytes)} MB, over its ${toMb(limitBytes)} MB cap; restarting it. Searches wait for it to come back.`, {
      pid: rootPid,
      treeMb: toMb(treeBytes),
      limitMb: toMb(limitBytes),
    });
    const recycled = await this.options.recycle(treeBytes);
    if (!recycled) return 'skipped';
    this.recycles += 1;
    this.lastRecycleAt = (this.options.now ?? Date.now)();
    this.heldBackLogged = false;
    return 'recycled';
  }
}

function toMb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}
