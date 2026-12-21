import { afterEach, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  formatSavedAgo,
  judgeMemoryStatus,
  probeHostFor,
  probeReadiness,
  readFileTail,
  readRecentSaveFailures,
  renderStatusLine,
  sessionStartSaveWarning,
  SAVE_FAILURE_WINDOW_MS,
  type ReadinessProbe,
} from '../../src/shared/save-status.js';

const NOW = 1_800_000_000_000;
const ready = (lastSavedAt: number | null): ReadinessProbe => ({
  reachable: true, httpStatus: 200, body: { status: 'ready', lastSavedAt },
});
const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const server of servers.splice(0)) server.close();
});

function dataDirWithFailures(state: Record<string, unknown> | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'memindex-save-status-'));
  dirs.push(dir);
  if (state) {
    mkdirSync(join(dir, 'state'), { recursive: true });
    writeFileSync(join(dir, 'state', 'hook-failures.json'), JSON.stringify(state));
  }
  return dir;
}

async function fakeWorker(status: number, body: unknown): Promise<number> {
  const server = createServer((_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}

describe('judgeMemoryStatus', () => {
  it('says memory is saving when the worker is ready and nothing failed', () => {
    const status = judgeMemoryStatus(ready(NOW - 5 * 60_000), null);
    expect(status).toEqual({ saving: true, lastSavedAt: NOW - 5 * 60_000 });
  });

  it('is red with a reason when the worker cannot be reached', () => {
    const status = judgeMemoryStatus({ reachable: false }, null);
    expect(status.saving).toBe(false);
    expect(status.saving === false && status.reason).toContain('npx memindex start');
  });

  it('is red while the worker is still starting', () => {
    const status = judgeMemoryStatus({ reachable: true, httpStatus: 503, body: { status: 'initializing' } }, null);
    expect(status.saving).toBe(false);
  });

  it('shows the reason a failed worker gives, including the update command', () => {
    const reason = 'Your memory database is newer than this MemIndex. Update the plugin: npx memindex@latest update';
    const status = judgeMemoryStatus({ reachable: true, httpStatus: 503, body: { status: 'failed', reason } }, null);
    expect(status).toEqual({ saving: false, reason });
  });

  it('is red when saves failed recently even though the worker answers', () => {
    const status = judgeMemoryStatus(ready(NOW), { count: 4, lastFailureAt: NOW - 1000 });
    expect(status.saving).toBe(false);
    expect(status.saving === false && status.reason).toContain('4 saves have failed in the last 15 minutes');
  });
});

describe('readRecentSaveFailures', () => {
  it('reports failures inside the 15 minute window', () => {
    const dir = dataDirWithFailures({ consecutiveFailures: 3, lastFailureAt: NOW - 60_000 });
    expect(readRecentSaveFailures(dir, NOW)).toEqual({ count: 3, lastFailureAt: NOW - 60_000 });
  });

  it('ignores failures older than the window, a cleared counter, and a missing file', () => {
    expect(readRecentSaveFailures(dataDirWithFailures({ consecutiveFailures: 3, lastFailureAt: NOW - SAVE_FAILURE_WINDOW_MS - 1 }), NOW)).toBeNull();
    expect(readRecentSaveFailures(dataDirWithFailures({ consecutiveFailures: 0, lastFailureAt: NOW }), NOW)).toBeNull();
    expect(readRecentSaveFailures(dataDirWithFailures(null), NOW)).toBeNull();
  });
});

describe('paused notes', () => {
  const paused: ReadinessProbe = { reachable: true, httpStatus: 200, body: { status: 'ready', lastSavedAt: NOW, notesPaused: true } };

  it('is paused, not failing, when the worker says notes are off', () => {
    const status = judgeMemoryStatus(paused, null);
    expect(status.saving).toBe(false);
    expect(status.paused).toBe(true);
  });

  it('stays paused even when older saves failed', () => {
    expect(judgeMemoryStatus(paused, { count: 4, lastFailureAt: NOW - 1000 }).paused).toBe(true);
  });

  it('is still red when the worker is down, whatever the setting', () => {
    expect(judgeMemoryStatus({ reachable: false }, null).paused).toBeUndefined();
  });

  it('says notes are paused in the status line, without the failure wording', () => {
    const line = plain(renderStatusLine(judgeMemoryStatus(paused, null), NOW));
    expect(line).toContain('memory: notes paused');
    expect(line).toContain('(MEMINDEX_OBSERVER_ENABLED is false; search still works)');
    expect(line).not.toContain('NOT SAVING');
  });

  it('tells the session start plainly, not as a failure', async () => {
    const port = await fakeWorker(200, { status: 'ready', lastSavedAt: NOW, notesPaused: true });
    const warning = await sessionStartSaveWarning(dataDirWithFailures(null), '127.0.0.1', port, NOW);
    expect(warning).toContain('paused');
    expect(warning).not.toContain('NOT saving');
  });
});

describe('renderStatusLine', () => {
  it('prints "memory: saved N min ago" in green', () => {
    const line = renderStatusLine({ saving: true, lastSavedAt: NOW - 7 * 60_000 }, NOW);
    expect(plain(line)).toBe('memory: saved 7 min ago');
    expect(line).toContain('\x1b[32m');
  });

  it('prints a red MEMORY NOT SAVING with the reason', () => {
    const line = renderStatusLine({ saving: false, reason: 'the memory worker is not running' }, NOW);
    expect(plain(line)).toBe('✗ MEMORY NOT SAVING (the memory worker is not running)');
    expect(line).toContain('\x1b[1;31m');
  });

  it('handles a fresh install with nothing saved yet', () => {
    expect(plain(renderStatusLine({ saving: true, lastSavedAt: null }, NOW))).toBe('memory: ready, nothing saved yet');
  });

  it('formats ages in minutes, hours and days', () => {
    expect(formatSavedAgo(NOW - 5_000, NOW)).toBe('just now');
    expect(formatSavedAgo(NOW - 90 * 60_000, NOW)).toBe('1 h ago');
    expect(formatSavedAgo(NOW - 3 * 86_400_000, NOW)).toBe('3 d ago');
  });
});

describe('probeReadiness', () => {
  it('reads the worker answer', async () => {
    const port = await fakeWorker(200, { status: 'ready', lastSavedAt: 42 });
    expect(await probeReadiness('127.0.0.1', port, 500)).toEqual({
      reachable: true, httpStatus: 200, body: { status: 'ready', lastSavedAt: 42 },
    });
  });

  it('gives up at its own deadline when the worker accepts the connection but never answers', async () => {
    const silent = createServer(() => {});
    servers.push(silent);
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    const started = performance.now();
    expect(await probeReadiness('127.0.0.1', (silent.address() as { port: number }).port, 150)).toEqual({ reachable: false });
    expect(performance.now() - started).toBeLessThan(1000);
    silent.closeAllConnections();
  });

  it('reports an unreachable worker instead of throwing', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    expect(await probeReadiness('127.0.0.1', port, 300)).toEqual({ reachable: false });
  });
});

describe('probeHostFor', () => {
  it('sends wildcard and localhost addresses to the IPv4 loopback the worker binds', () => {
    for (const configured of ['localhost', '0.0.0.0', '::', '', undefined]) {
      expect(probeHostFor(configured)).toBe('127.0.0.1');
    }
    expect(probeHostFor('192.168.1.5')).toBe('192.168.1.5');
  });
});

describe('sessionStartSaveWarning', () => {
  it('names a refused worker port and the setting to fix it in the existing warning', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    const dir = dataDirWithFailures(null);
    writeFileSync(join(dir, 'CAPTURE_BROKEN'), `[worker-spawner] worker port ${port} cannot be bound, so no worker was spawned\n  bind failure:\n    Worker port ${port} cannot be bound (EACCES). Set MEMINDEX_WORKER_PORT to a free port.\n`);

    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW))
      .toBe(`MemIndex is NOT saving your memory right now: port ${port} cannot be used. Remove MEMINDEX_WORKER_PORT from MemIndex settings and MemIndex will choose a port itself, or set it to a free port.`);
  });

  it('reads a refused worker port diagnosis from the latest logs/runner-errors.log entry when CAPTURE_BROKEN is absent', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    const dir = dataDirWithFailures(null);
    mkdirSync(join(dir, 'logs'), { recursive: true });
    writeFileSync(
      join(dir, 'logs', 'runner-errors.log'),
      `[worker-spawner] worker port ${port} cannot be bound, so no worker was spawned\n  spawned pid: n/a\n  bind failure:\n    Worker port ${port} cannot be bound (EACCES). Set MEMINDEX_WORKER_PORT to a free port.\n\n`,
    );

    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW))
      .toBe(`MemIndex is NOT saving your memory right now: port ${port} cannot be used. Remove MEMINDEX_WORKER_PORT from MemIndex settings and MemIndex will choose a port itself, or set it to a free port.`);

    writeFileSync(
      join(dir, 'logs', 'runner-errors.log'),
      `[worker-spawner] worker port ${port} cannot be bound, so no worker was spawned\n  bind failure:\n    Worker port ${port} cannot be bound (EACCES).\n\n[worker-spawner] the worker daemon did not become ready on port ${port}\n  spawned pid: 123\n\n`,
    );
    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW)).toContain('npx memindex start');
  });

  it('reads only a bounded tail of runner-errors.log', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    const dir = dataDirWithFailures(null);
    mkdirSync(join(dir, 'logs'), { recursive: true });
    const logPath = join(dir, 'logs', 'runner-errors.log');
    const filler = 'x'.repeat(80 * 1024);
    const tail = `[worker-spawner] worker port ${port} cannot be bound, so no worker was spawned\n  bind failure:\n    Worker port ${port} cannot be bound (EACCES).\n\n`;
    writeFileSync(logPath, `${filler}\n\n${tail}`);

    expect(readFileTail(logPath, 64).length).toBe(64);
    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW))
      .toContain(`port ${port} cannot be used`);
  });

  it('ignores a historical refused-port log entry once the worker has started since', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    const dir = dataDirWithFailures(null);
    mkdirSync(join(dir, 'logs'), { recursive: true });
    mkdirSync(join(dir, 'state'), { recursive: true });
    writeFileSync(
      join(dir, 'logs', 'runner-errors.log'),
      `[worker-spawner] worker port ${port} cannot be bound, so no worker was spawned\n  spawned pid: n/a\n  timestamp: 2026-01-01T00:00:00.000Z\n  bind failure:\n    Worker port ${port} cannot be bound (EACCES).\n\n`,
    );
    writeFileSync(join(dir, 'state', 'worker-last-ready'), String(Date.parse('2026-01-02T00:00:00.000Z')));

    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW)).toContain('npx memindex start');
  });

  it('ignores an old refused-port marker once the worker answers', async () => {
    const port = await fakeWorker(200, { status: 'ready' });
    const dir = dataDirWithFailures(null);
    writeFileSync(join(dir, 'CAPTURE_BROKEN'), `Worker port ${port} cannot be bound (EACCES)`);
    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW)).toBeNull();
  });

  it('does not blame a different port from an old failure', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    const dir = dataDirWithFailures(null);
    writeFileSync(join(dir, 'CAPTURE_BROKEN'), `Worker port ${port === 65535 ? port - 1 : port + 1} cannot be bound (EACCES)`);
    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW)).toContain('npx memindex start');
  });

  it('returns nothing when saves are not failing', async () => {
    const port = await fakeWorker(200, { status: 'ready' });
    expect(await sessionStartSaveWarning(dataDirWithFailures(null), '127.0.0.1', port, NOW)).toBeNull();
  });

  it('opens with a plain line naming the worker\'s reason when saves are failing', async () => {
    const reason = 'Update the plugin: npx memindex@latest update';
    const port = await fakeWorker(503, { status: 'failed', reason });
    const dir = dataDirWithFailures({ consecutiveFailures: 5, lastFailureAt: NOW - 1000 });
    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW))
      .toBe(`MemIndex is NOT saving your memory right now: ${reason}`);
  });

  it('warns when the worker is down even before any failure was recorded', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    expect(await sessionStartSaveWarning(dataDirWithFailures(null), '127.0.0.1', port, NOW)).toContain('npx memindex start');
  });

  it('names the command to start the worker when it is down', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    const dir = dataDirWithFailures({ consecutiveFailures: 3, lastFailureAt: NOW - 1000 });
    expect(await sessionStartSaveWarning(dir, '127.0.0.1', port, NOW)).toContain('npx memindex start');
  });
});

describe('sessionStartSaveWarning under a hook deadline', () => {
  async function silentWorker(): Promise<{ port: number; requests: () => number }> {
    let requests = 0;
    const server = createServer(() => { requests++; });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return { port: (server.address() as { port: number }).port, requests: () => requests };
  }

  it('skips the probe when the budget is spent and does not claim the worker is down', async () => {
    const worker = await silentWorker();
    expect(await sessionStartSaveWarning(dataDirWithFailures(null), '127.0.0.1', worker.port, NOW, Date.now() - 1)).toBeNull();
    expect(worker.requests()).toBe(0);
  });

  it('still reports failures already on record when the probe is skipped', async () => {
    const worker = await silentWorker();
    const dir = dataDirWithFailures({ consecutiveFailures: 2, lastFailureAt: NOW - 1000 });
    expect(await sessionStartSaveWarning(dir, '127.0.0.1', worker.port, NOW, Date.now() - 1)).toContain('2 saves have failed');
    expect(worker.requests()).toBe(0);
  });

  it('cuts the probe at the deadline', async () => {
    const worker = await silentWorker();
    const startedAt = Date.now();
    expect(await sessionStartSaveWarning(dataDirWithFailures(null), '127.0.0.1', worker.port, NOW, startedAt + 300)).toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(800);
    expect(worker.requests()).toBe(1);
  });

  it('still says the worker is down when it refuses the connection inside the budget', async () => {
    const port = await fakeWorker(200, {});
    servers.pop()!.close();
    expect(await sessionStartSaveWarning(dataDirWithFailures(null), '127.0.0.1', port, NOW, Date.now() + 900)).toContain('npx memindex start');
  });
});
