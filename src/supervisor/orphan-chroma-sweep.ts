import { execFile } from 'child_process';
import { promisify } from 'util';
import { logger } from '../utils/logger.js';
import { killProcessTree } from '../shared/kill-process-tree.js';
import { isPidAlive, type ManagedProcessRecord } from './process-registry.js';

const execFileAsync = promisify(execFile);

export interface ProcessRow {
  pid: number;
  ppid: number;
  command: string;
}

export const CHROMA_LAUNCH_SIGNATURE = /(?:^|\/)(?:uvx|uv|python[\d.]*)(?:\s|$).*chroma-mcp/;

export interface SweepDeps {
  readTable?: () => Promise<ProcessRow[]>;
  isAlive?: (pid: number) => boolean;
  killTree?: (pid: number) => Promise<void>;
  selfPid?: number;
  platform?: NodeJS.Platform;
  registry?: {
    getAll(): ManagedProcessRecord[];
    unregister(id: string): void;
  };
}

export interface SweepResult {
  matched: number;
  trees: number;
  orphans: number;
  killed: number;
  failed: number;
  unregistered: number;
  skipped: 'windows' | 'unreadable' | null;
}

export function parseProcessTable(stdout: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!match) continue;
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      command: match[3]!.trim(),
    });
  }
  return rows;
}

export async function readProcessTablePosix(): Promise<ProcessRow[]> {
  const result = await execFileAsync('ps', ['-e', '-o', 'pid=', '-o', 'ppid=', '-o', 'args='], {
    timeout: 10_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return parseProcessTable(result.stdout);
}

export function findOrphanedChromaRoots(
  rows: ProcessRow[],
  options: { isAlive: (pid: number) => boolean; selfPid: number }
): { matched: ProcessRow[]; roots: ProcessRow[]; orphans: ProcessRow[] } {
  const matched = rows.filter((r) => CHROMA_LAUNCH_SIGNATURE.test(r.command) && r.pid !== options.selfPid);
  const matchedPids = new Set(matched.map((r) => r.pid));
  const roots = matched.filter((r) => !matchedPids.has(r.ppid));
  const orphans = roots.filter((r) => {
    if (r.ppid === options.selfPid) return false;
    if (r.ppid === 1) return true;
    return !options.isAlive(r.ppid);
  });
  return { matched, roots, orphans };
}

export async function sweepOrphanedChromaTrees(deps: SweepDeps = {}): Promise<SweepResult> {
  const platform = deps.platform ?? process.platform;
  const result: SweepResult = {
    matched: 0, trees: 0, orphans: 0, killed: 0, failed: 0, unregistered: 0, skipped: null,
  };
  if (platform === 'win32') {
    result.skipped = 'windows';
    return result;
  }

  const readTable = deps.readTable ?? readProcessTablePosix;
  const isAlive = deps.isAlive ?? isPidAlive;
  const killTree = deps.killTree ?? ((pid: number) => killProcessTree(pid, { signalMode: 'graceful' }));
  const selfPid = deps.selfPid ?? process.pid;

  let rows: ProcessRow[];
  try {
    rows = await readTable();
  } catch (error) {
    logger.warn('PROCESS', 'Orphaned chroma-mcp sweep skipped: cannot read the process table', {
      error: error instanceof Error ? error.message : String(error),
    });
    result.skipped = 'unreadable';
    return result;
  }

  const { matched, roots, orphans } = findOrphanedChromaRoots(rows, { isAlive, selfPid });
  result.matched = matched.length;
  result.trees = roots.length;
  result.orphans = orphans.length;
  if (orphans.length === 0) {
    logger.debug('PROCESS', 'No orphaned chroma-mcp trees found', { matched: result.matched, trees: result.trees });
    return result;
  }

  logger.warn('PROCESS', 'Reaping orphaned chroma-mcp trees left by dead workers', {
    orphans: orphans.length,
    roots: orphans.map((r) => r.pid),
  });

  const killedPids = new Set<number>();
  const CONCURRENCY = 8;
  for (let i = 0; i < orphans.length; i += CONCURRENCY) {
    const batch = orphans.slice(i, i + CONCURRENCY);
    const outcomes = await Promise.allSettled(batch.map((r) => killTree(r.pid)));
    outcomes.forEach((o, idx) => {
      const root = batch[idx]!;
      if (o.status === 'fulfilled') {
        result.killed += 1;
        killedPids.add(root.pid);
      } else {
        result.failed += 1;
        logger.warn('PROCESS', 'Failed to reap an orphaned chroma-mcp tree', {
          pid: root.pid,
          ppid: root.ppid,
          error: o.reason instanceof Error ? o.reason.message : String(o.reason),
        });
      }
    });
  }

  if (deps.registry) {
    for (const record of deps.registry.getAll()) {
      if (record.type === 'chroma' && killedPids.has(record.pid)) {
        deps.registry.unregister(record.id);
        result.unregistered += 1;
      }
    }
  }

  logger.info('PROCESS', 'Orphaned chroma-mcp sweep finished', {
    orphans: result.orphans, killed: result.killed, failed: result.failed, unregistered: result.unregistered,
  });
  return result;
}
