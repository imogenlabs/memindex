import { expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import * as reclaim from '../../src/shared/port-reclaim.js';

it('publishes atomic heartbeat progress and the most recent completed response', async () => {
  const start = (reclaim as any).startWorkerHeartbeat;
  expect(typeof start).toBe('function');
  const root = mkdtempSync(join(tmpdir(), 'memindex-heartbeat-'));
  const file = join(root, 'worker-heartbeat.json');
  let now = 1_000;
  let lastResponse: number | null = null;
  const stop = start({ heartbeatPath: file, intervalMs: 10, pid: 42, now: () => now, readLastResponseAtMs: () => lastResponse });
  const waitFor = async (predicate: () => boolean) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('Heartbeat fixture did not publish');
  };
  try {
    await waitFor(() => existsSync(file));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pid: 42, beatAtMs: 1_000, lastResponseAtMs: 1_000 });
    now = 2_000;
    lastResponse = 1_800;
    await waitFor(() => JSON.parse(readFileSync(file, 'utf8')).beatAtMs === 2_000);
    expect(JSON.parse(readFileSync(file, 'utf8')).lastResponseAtMs).toBe(1_800);
  } finally {
    stop();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(readdirSync(root)).toEqual(['worker-heartbeat.json']);
    removeTree(root, tmpdir());
  }
});


it('reads the heartbeat stale threshold without creating settings and honors an environment override', () => {
  const read = (reclaim as any).readWorkerHeartbeatStaleMs;
  expect(typeof read).toBe('function');
  const root = mkdtempSync(join(tmpdir(), 'memindex-heartbeat-setting-'));
  const settings = join(root, 'settings.json');
  try {
    expect(read({}, settings)).toBe(120_000);
    expect(existsSync(settings)).toBe(false);
    writeFileSync(settings, JSON.stringify({ MEMINDEX_WORKER_HEARTBEAT_STALE_MS: '60000' }));
    expect(read({}, settings)).toBe(60_000);
    expect(read({ MEMINDEX_WORKER_HEARTBEAT_STALE_MS: '30000' }, settings)).toBe(30_000);
    expect(read({ MEMINDEX_WORKER_HEARTBEAT_STALE_MS: 'invalid' }, settings)).toBe(120_000);
  } finally { removeTree(root, tmpdir()); }
});

it('round trips the worker identity but never publishes unrelated fields', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memindex-heartbeat-identity-'));
  const file = join(root, 'worker-heartbeat.json');
  const owner = { pid: 123, port: 1234, startedAt: new Date().toISOString(), startToken: 'test', extra: 'ignore' };
  const stop = reclaim.startWorkerHeartbeat({ heartbeatPath: file, pid: owner.pid, owner: owner as any, readLastResponseAtMs: () => null });
  stop();
  try {
    for (let i = 0; i < 100 && !reclaim.readWorkerHeartbeat(file); i++) await new Promise(r => setTimeout(r, 5));
    const saved = reclaim.readWorkerHeartbeat(file);
    expect(saved).toMatchObject({ port: owner.port, startedAt: owner.startedAt, startToken: owner.startToken });
    expect(saved).not.toHaveProperty('extra');
  } finally { removeTree(root, tmpdir()); }
});

it('restores a missing owner file without replacing a successor or writing after shutdown', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memindex-heartbeat-restore-'));
  const heartbeatPath = join(root, 'worker-heartbeat.json');
  const pidFilePath = join(root, 'worker.pid');
  const owner = { pid: process.pid, port: 4567, startedAt: new Date().toISOString(), startToken: 'test' };
  let shuttingDown = false;
  const stop = reclaim.startWorkerHeartbeat({
    heartbeatPath, owner, intervalMs: 20, readLastResponseAtMs: () => null,
    pidFilePath, isShuttingDown: () => shuttingDown,
  });
  try {
    for (let i = 0; i < 100 && !existsSync(pidFilePath); i++) await new Promise(r => setTimeout(r, 5));
    expect(JSON.parse(readFileSync(pidFilePath, 'utf8'))).toMatchObject(owner);
    writeFileSync(pidFilePath, 'successor');
    await Bun.sleep(80);
    expect(readFileSync(pidFilePath, 'utf8')).toBe('successor');
    shuttingDown = true;
    removeTree(pidFilePath, root);
    await Bun.sleep(80);
    expect(existsSync(pidFilePath)).toBe(false);
  } finally {
    stop();
    await new Promise(r => setTimeout(r, 20));
    removeTree(root, tmpdir());
  }
});
