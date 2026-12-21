import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'fs';
import { request } from 'http';
import { join } from 'path';
import { refusedWorkerPortMessage } from './connection-errors.js';

const RUNNER_ERRORS_TAIL_BYTES = 64 * 1024;

export function readFileTail(filePath: string, maxBytes: number = RUNNER_ERRORS_TAIL_BYTES): string {
  const fd = openSync(filePath, 'r');
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return '';
    const bytesToRead = Math.min(size, maxBytes);
    const buf = Buffer.allocUnsafe(bytesToRead);
    const bytesRead = readSync(fd, buf, 0, bytesToRead, size - bytesToRead);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export const SAVE_FAILURE_WINDOW_MS = 15 * 60 * 1000;

export interface ReadinessBody {
  status?: string;
  reason?: string;
  lastSavedAt?: number | null;
  notesPaused?: boolean;
}

export type ReadinessProbe =
  | { reachable: false }
  | { reachable: true; httpStatus: number; body: ReadinessBody };

export interface RecentSaveFailures {
  count: number;
  lastFailureAt: number;
}

export type MemoryStatus =
  | { saving: true; paused?: undefined; lastSavedAt: number | null }
  | { saving: false; paused?: undefined; reason: string }
  | { saving: false; paused: true; reason: string };

export const NOTES_PAUSED_REASON = 'note writing is paused (MEMINDEX_OBSERVER_ENABLED is false). Search and past memory still work';

export function probeHostFor(configured: unknown): string {
  const host = typeof configured === 'string' ? configured.trim() : '';
  return host && host !== 'localhost' && host !== '0.0.0.0' && host !== '::' ? host : '127.0.0.1';
}

export function readRecentSaveFailures(dataDir: string, nowMs: number = Date.now()): RecentSaveFailures | null {
  try {
    const state = JSON.parse(readFileSync(join(dataDir, 'state', 'hook-failures.json'), 'utf-8')) as Record<string, unknown>;
    const count = typeof state.consecutiveFailures === 'number' ? Math.floor(state.consecutiveFailures) : 0;
    const lastFailureAt = typeof state.lastFailureAt === 'number' ? state.lastFailureAt : 0;
    if (count > 0 && nowMs - lastFailureAt < SAVE_FAILURE_WINDOW_MS) return { count, lastFailureAt };
  } catch {
  }
  return null;
}

export function probeReadiness(host: string, port: number, timeoutMs: number): Promise<ReadinessProbe> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (probe: ReadinessProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(probe);
    };
    const req = request({ host, port, path: '/api/readiness', method: 'GET' }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        let body: ReadinessBody = {};
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          if (parsed && typeof parsed === 'object') body = parsed as ReadinessBody;
        } catch {
        }
        finish({ reachable: true, httpStatus: res.statusCode ?? 0, body });
      });
      res.on('error', () => finish({ reachable: false }));
    });
    const deadline = setTimeout(() => {
      finish({ reachable: false });
      req.destroy();
    }, timeoutMs);
    req.on('error', () => finish({ reachable: false }));
    req.end();
  });
}

export function judgeMemoryStatus(probe: ReadinessProbe, failures: RecentSaveFailures | null): MemoryStatus {
  if (!probe.reachable) {
    return { saving: false, reason: 'the memory worker is not running. Run: npx memindex start' };
  }
  if (probe.httpStatus !== 200 || probe.body.status !== 'ready') {
    if (probe.body.status === 'failed' && probe.body.reason) {
      return { saving: false, reason: probe.body.reason };
    }
    return { saving: false, reason: 'the memory worker is still starting. If this stays, run: npx memindex doctor' };
  }
  if (probe.body.notesPaused) {
    return { saving: false, paused: true, reason: NOTES_PAUSED_REASON };
  }
  if (failures) {
    const noun = failures.count === 1 ? 'save has' : 'saves have';
    return { saving: false, reason: `${failures.count} ${noun} failed in the last 15 minutes. Run: npx memindex doctor` };
  }
  return { saving: true, lastSavedAt: typeof probe.body.lastSavedAt === 'number' ? probe.body.lastSavedAt : null };
}

export function formatSavedAgo(lastSavedAt: number, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - lastSavedAt) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

export function renderStatusLine(status: MemoryStatus, nowMs: number): string {
  const red = '\x1b[1;31m';
  const green = '\x1b[32m';
  const yellow = '\x1b[33m';
  const dim = '\x1b[2m';
  const off = '\x1b[0m';
  if (status.paused) {
    return `${yellow}memory: notes paused${off} ${dim}(MEMINDEX_OBSERVER_ENABLED is false; search still works)${off}`;
  }
  if (!status.saving) {
    return `${red}✗ MEMORY NOT SAVING${off} ${dim}(${status.reason})${off}`;
  }
  if (status.lastSavedAt === null) return `${green}memory: ready, nothing saved yet${off}`;
  return `${green}memory: saved ${formatSavedAgo(status.lastSavedAt, nowMs)}${off}`;
}

const WORKER_LAST_READY_FILE = 'worker-last-ready';

export function markWorkerLastReady(dataDir: string, nowMs: number = Date.now()): void {
  try {
    const stateDir = join(dataDir, 'state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, WORKER_LAST_READY_FILE), String(nowMs));
  } catch { }
}

function readWorkerLastReadyAt(dataDir: string): number | null {
  try {
    const raw = readFileSync(join(dataDir, 'state', WORKER_LAST_READY_FILE), 'utf8').trim();
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function readRefusedPortReason(dataDir: string, port: number): string | null {
  try {
    const reason = refusedWorkerPortMessage(readFileSync(join(dataDir, 'CAPTURE_BROKEN'), 'utf8'), port);
    if (reason) return reason;
  } catch { }
  try {
    const logPath = join(dataDir, 'logs', 'runner-errors.log');
    const log = readFileTail(logPath).trimEnd();
    const lastEntry = log.split(/\n{2,}/).at(-1);
    if (lastEntry) {
      const lastReadyAt = readWorkerLastReadyAt(dataDir);
      if (lastReadyAt !== null) {
        const tsMatch = lastEntry.match(/^\s*timestamp:\s*(\S+)/m);
        const parsedTs = tsMatch ? Date.parse(tsMatch[1]) : Number.NaN;
        const entryAt = Number.isFinite(parsedTs) ? parsedTs : statSync(logPath).mtimeMs;
        if (lastReadyAt >= entryAt) return null;
      }
      return refusedWorkerPortMessage(lastEntry, port);
    }
  } catch { }
  return null;
}

const SAVE_WARNING_PROBE_MS = 1000;
const MIN_SAVE_WARNING_PROBE_MS = 100;

// Session start: one plain line when memory is not being saved (saves failing, or the worker not ready), with the reason.
// Under a hook deadline the probe gets only the time left. A probe that was skipped or cut short
// proves nothing about the worker, so only failures already on record are reported then.
export async function sessionStartSaveWarning(
  dataDir: string,
  host: string,
  port: number,
  nowMs: number = Date.now(),
  deadlineEpochMs?: number,
): Promise<string | null> {
  const probeMs = deadlineEpochMs === undefined
    ? SAVE_WARNING_PROBE_MS
    : Math.min(SAVE_WARNING_PROBE_MS, deadlineEpochMs - Date.now());
  const skipProbe = probeMs < MIN_SAVE_WARNING_PROBE_MS;
  const probeStartedAt = performance.now();
  const probe: ReadinessProbe = skipProbe ? { reachable: false } : await probeReadiness(host, port, probeMs);
  // A refused connection answers at once; only a shortened probe that ran out its time is inconclusive.
  const cutShort = probeMs < SAVE_WARNING_PROBE_MS && performance.now() - probeStartedAt >= probeMs - 5;
  if (!probe.reachable && (skipProbe || cutShort)) {
    const known = judgeMemoryStatus({ reachable: true, httpStatus: 200, body: { status: 'ready' } }, readRecentSaveFailures(dataDir, nowMs));
    return known.saving ? null : `MemIndex is NOT saving your memory right now: ${known.reason}`;
  }
  const status = judgeMemoryStatus(probe, readRecentSaveFailures(dataDir, nowMs));
  if (!probe.reachable) {
    const reason = readRefusedPortReason(dataDir, port);
    if (reason) return `MemIndex is NOT saving your memory right now: ${reason}`;
  }
  if (status.saving) return null;
  if (status.paused) return `MemIndex: ${status.reason}.`;
  return `MemIndex is NOT saving your memory right now: ${status.reason}`;
}
