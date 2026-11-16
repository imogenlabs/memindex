import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerService } from '../../src/services/worker-service.js';
import * as logRetention from '../../src/services/worker/log-retention.js';
import { removeTree } from '../../src/shared/safe-remove.js';

afterEach(() => mock.restore());

describe('worker plugin cache sweep', () => {
  it('sweeps the fixture cache after startup and daily, then stops during shutdown', async () => {
    const fixture = mkdtempSync(join(tmpdir(), 'memindex-worker-cache-sweep-'));
    const previousConfig = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = join(fixture, 'config');
    const root = join(process.env.CLAUDE_CONFIG_DIR, 'plugins', 'cache', 'memindex', 'memindex');
    const seed = (version: string) => mkdirSync(join(root, version), { recursive: true });
    for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) seed(version);
    mkdirSync(join(root, '1.0.0', '.in_use'));
    writeFileSync(join(root, '1.0.0', '.in_use', String(process.pid)), JSON.stringify({ pid: process.pid }));
    // The worker probe must never contact a running worker in this fixture.
    spyOn(globalThis, 'fetch').mockRejectedValue(new Error('fixture: no worker'));
    spyOn(logRetention, 'pruneOldLogs').mockResolvedValue({ removed: [], bytes: 0 });
    let startup!: () => void;
    let daily!: () => void;
    const timer = { unref() {} };
    const timeout = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void) => {
      startup = callback;
      return timer;
    }) as any);
    const interval = spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void) => {
      daily = callback;
      return timer;
    }) as any);
    spyOn(globalThis, 'clearTimeout').mockImplementation(() => {});
    spyOn(globalThis, 'clearInterval').mockImplementation(() => {});
    const worker = Object.assign(Object.create(WorkerService.prototype), { logRetentionTimer: null, isShuttingDown: false });
    try {
      worker.startLogRetention();
      worker.startLogRetention();
      expect(timeout).toHaveBeenCalledTimes(1);
      expect(timeout).toHaveBeenCalledWith(expect.any(Function), 5 * 60_000);
      expect(existsSync(join(root, '1.1.0'))).toBe(true);
      startup();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(existsSync(join(root, '1.1.0'))).toBe(false);
      expect(interval).toHaveBeenCalledWith(expect.any(Function), 24 * 60 * 60 * 1000);
      seed('0.9.0');
      daily();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(existsSync(join(root, '0.9.0'))).toBe(false);
      for (const version of ['1.0.0', '1.2.0', '1.3.0']) expect(existsSync(join(root, version))).toBe(true);
      worker.isShuttingDown = true;
      seed('0.8.0');
      daily();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(existsSync(join(root, '0.8.0'))).toBe(true);
      worker.stopLogRetention();
      expect(worker.logRetentionTimer).toBeNull();
    } finally {
      worker.stopLogRetention();
      if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previousConfig;
      removeTree(fixture, tmpdir());
    }
  });
});
