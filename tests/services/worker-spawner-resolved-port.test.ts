import { afterEach, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, process.cwd()); });

it('reports the resolved Windows port before spawning on it', () => {
  const root = mkdtempSync(join(process.cwd(), '.amem405-spawn-'));
  roots.push(root);
  const env = { ...process.env, HOME: root, MEMINDEX_DATA_DIR: join(root, '.memindex'), DO_NOT_TRACK: '1', MEMINDEX_TELEMETRY: '0' };
  delete env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;
  delete env.MEMINDEX_WORKER_PORT;
  const result = spawnSync(process.execPath, ['--eval', `
    const { mock } = await import('bun:test');
    const { usualWindowsWorkerPort } = await import('./src/shared/worker-isolation.ts');
    const usual = usualWindowsWorkerPort();
    const events = [];
    const health = { ...await import('./src/services/infrastructure/HealthMonitor.ts') };
    mock.module('./src/services/infrastructure/HealthMonitor.ts', () => ({ ...health,
      isPortInUse: async () => false, waitForHealth: async () => false, waitForReadiness: async () => true,
      probePortBind: async port => port === usual ? { occupancy: 'unbindable', bindErrorCode: 'EACCES' } : { occupancy: 'free' },
    }));
    const pm = { ...await import('./src/services/infrastructure/ProcessManager.ts') };
    mock.module('./src/services/infrastructure/ProcessManager.ts', () => ({ ...pm,
      cleanStalePidFile: () => 'dead', readPidFile: () => null,
      spawnDaemon: (_script, port) => { events.push(['spawn', port]); return undefined; },
    }));
    const { ensureWorkerStarted } = await import('./src/services/worker-spawner.ts');
    await ensureWorkerStarted(usual, process.execPath, {
      onProgress: message => events.push(['resolved', Number(/port (\\d+)/.exec(message)?.[1])]),
    }, { platform: 'win32' });
    console.log(JSON.stringify(events));
  `], { cwd: process.cwd(), encoding: 'utf8', timeout: 20_000, env });
  expect(result.status, result.stderr).toBe(0);
  const events = JSON.parse(result.stdout.trim());
  expect(events).toHaveLength(2);
  expect(events[0][0]).toBe('resolved');
  expect(events[1][0]).toBe('spawn');
  expect(events[0][1]).toBe(events[1][1]);
  expect(events[0][1]).toBeGreaterThanOrEqual(49000);
});
