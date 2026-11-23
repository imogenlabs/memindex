import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, process.cwd()); });

function run(script: string, setup = '', platform: NodeJS.Platform = 'win32') {
  const root = mkdtempSync(join(process.cwd(), '.amem405-resolution-'));
  roots.push(root);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(root, 'home'), MEMINDEX_DATA_DIR: root, MEMINDEX_TELEMETRY: '0', DO_NOT_TRACK: '1' };
  delete env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;
  delete env.MEMINDEX_WORKER_PORT;
  const result = spawnSync(process.execPath, ['--eval', `
    Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
    const { mock } = await import('bun:test');
    const auth = { ...await import('./src/shared/worker-auth.ts') };
    mock.module('./src/shared/worker-auth.ts', () => ({ ...auth,
      verifyWorkerIdentity: async () => true, withWorkerAuth: init => init,
      verifiedWorkerAuth: async (_url, init) => init,
    }));
    const { mkdirSync, writeFileSync, readFileSync } = await import('fs');
    const { join } = await import('path');
    ${setup}
    const { SettingsDefaultsManager } = await import('./src/shared/SettingsDefaultsManager.ts');
    const { getWorkerPort, workerHttpRequest } = await import('./src/shared/worker-utils.ts');
    const { usualWindowsWorkerPort } = await import('./src/shared/worker-isolation.ts');
    const usual = usualWindowsWorkerPort();
    const root = process.env.MEMINDEX_DATA_DIR;
    const save = (port) => {
      mkdirSync(join(root, 'state'), { recursive: true });
      writeFileSync(join(root, 'state/worker-port.json'), JSON.stringify({ port, defaultPort: usual }));
    };
    ${script}
  `], { cwd: process.cwd(), encoding: 'utf8', timeout: 20000, env });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

describe('default port readers after a Windows fallback', () => {
  it('refreshes already-loaded port settings and hook requests without moving Redis jobs', () => {
    const output = run(`
      getWorkerPort(); // Populate the old settings and port caches first.
      const { loadFromFileOnce } = await import('./src/shared/hook-settings.ts');
      loadFromFileOnce();
      save(51001);
      const settings = SettingsDefaultsManager.loadFromFile(join(root, 'settings.json'), true, { readOnly: true });
      const { resolveStatusEndpoint } = await import('./src/shared/status-endpoint.ts');
      let requested;
      globalThis.fetch = async url => { requested = String(url); return new Response('ok'); };
      await workerHttpRequest('/api/context/inject', { timeoutMs: 1000 });
      const { workerRestartUrl } = await import('./src/shared/observer-health.ts');
      console.log(JSON.stringify({ usual, restart: workerRestartUrl(), port: getWorkerPort(), settings: settings.MEMINDEX_WORKER_PORT,
        redis: SettingsDefaultsManager.get('MEMINDEX_QUEUE_REDIS_PREFIX'), settingsRedis: settings.MEMINDEX_QUEUE_REDIS_PREFIX,
        status: resolveStatusEndpoint(process.env, process.env.HOME).port, requested }));
    `);
    const { usual, ...actual } = JSON.parse(output);
    expect(actual).toEqual({ restart: 'http://localhost:51001/restart', port: 51001, settings: '51001', redis: `memindex_${usual}`, settingsRedis: `memindex_${usual}`, status: 51001,
      requested: 'http://127.0.0.1:51001/api/context/inject' });
  });

  it('keeps the default Redis namespace when a saved replacement changes, including a fresh process', () => {
    const output = run(`
      const prefix = () => [SettingsDefaultsManager.get('MEMINDEX_QUEUE_REDIS_PREFIX'),
        SettingsDefaultsManager.loadFromFile(join(root, 'settings.json'), true, { readOnly: true }).MEMINDEX_QUEUE_REDIS_PREFIX];
      const before = prefix();
      save(51001);
      const saved = prefix();
      save(51002);
      const changed = prefix();
      const { spawnSync } = await import('child_process');
      const fresh = spawnSync(process.execPath, ['--eval', \`
        Object.defineProperty(process, 'platform', { value: 'win32' });
        const { SettingsDefaultsManager } = await import('./src/shared/SettingsDefaultsManager.ts');
        console.log(SettingsDefaultsManager.get('MEMINDEX_QUEUE_REDIS_PREFIX'));
      \`], { env: process.env, encoding: 'utf8' });
      if (fresh.status !== 0) throw new Error(fresh.stderr);
      console.log(JSON.stringify({ before, saved, changed, fresh: fresh.stdout.trim() }));
    `);
    const { before, saved, changed, fresh } = JSON.parse(output);
    expect(saved).toEqual(before);
    expect(changed).toEqual(before);
    expect(fresh).toBe(before[0]);
  });

  it('preserves the parent queue namespace in the actual daemon launch environment', () => {
    const output = run(`
      let launchedEnv;
      const spawn = { ...await import('./src/shared/spawn.ts') };
      mock.module('./src/shared/spawn.ts', () => ({ ...spawn,
        spawnHidden: (_command, _args, options) => {
          launchedEnv = options.env;
          return { pid: 123, on() { return this; }, unref() {} };
        },
      }));
      const { spawnDetachedWorkerDaemon } = await import('./src/services/infrastructure/ProcessManager.ts');
      const { spawnSync } = await import('child_process');
      const before = SettingsDefaultsManager.get('MEMINDEX_QUEUE_REDIS_PREFIX');
      const prefixes = [];
      for (const port of [51001, 51002]) {
        save(port);
        spawnDetachedWorkerDaemon(process.execPath, process.execPath,
          { ...process.env, MEMINDEX_WORKER_PORT: String(port) });
        const fresh = spawnSync(process.execPath, ['--eval', \`
          Object.defineProperty(process, 'platform', { value: 'win32' });
          const { SettingsDefaultsManager } = await import('./src/shared/SettingsDefaultsManager.ts');
          console.log(SettingsDefaultsManager.get('MEMINDEX_QUEUE_REDIS_PREFIX'));
        \`], { env: launchedEnv, encoding: 'utf8' });
        if (fresh.status !== 0) throw new Error(fresh.stderr);
        prefixes.push(fresh.stdout.trim());
      }
      spawnDetachedWorkerDaemon(process.execPath, process.execPath,
        { ...process.env, MEMINDEX_WORKER_PORT: '51002', MEMINDEX_QUEUE_REDIS_PREFIX: 'chosen_jobs' });
      console.log(JSON.stringify({ before, prefixes, explicit: launchedEnv.MEMINDEX_QUEUE_REDIS_PREFIX }));
    `);
    const { before, prefixes, explicit } = JSON.parse(output);
    expect(prefixes).toEqual([before, before]);
    expect(explicit).toBe('chosen_jobs');
  });

  it.each([42000, 51002])('keeps the original daemon prefix for explicitly pinned Windows port %s', (port) => {
    const output = run(`
      writeFileSync(join(root, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '${port}' }));
      save(51002); // A stale replacement must not override this deliberate pin.
      let launchedEnv;
      const spawn = { ...await import('./src/shared/spawn.ts') };
      mock.module('./src/shared/spawn.ts', () => ({ ...spawn,
        spawnHidden: (_command, _args, options) => {
          launchedEnv = options.env;
          return { pid: 123, on() { return this; }, unref() {} };
        },
      }));
      const { spawnDetachedWorkerDaemon } = await import('./src/services/infrastructure/ProcessManager.ts');
      spawnDetachedWorkerDaemon(process.execPath, process.execPath,
        { ...process.env, MEMINDEX_WORKER_PORT: '${port}' });
      const { spawnSync } = await import('child_process');
      const fresh = spawnSync(process.execPath, ['--eval', \`
        Object.defineProperty(process, 'platform', { value: 'win32' });
        const { SettingsDefaultsManager } = await import('./src/shared/SettingsDefaultsManager.ts');
        console.log(SettingsDefaultsManager.get('MEMINDEX_QUEUE_REDIS_PREFIX'));
      \`], { env: launchedEnv, encoding: 'utf8' });
      if (fresh.status !== 0) throw new Error(fresh.stderr);
      console.log(fresh.stdout.trim());
    `);
    expect(output).toBe(`memindex_${port}`);
  });

  it('refreshes a long-lived OpenCode client after the default changes', () => {
    const output = run(`
      const { createCore } = await import('./src/integrations/opencode-plugin/core.ts');
      const core = createCore({ directory: root });
      save(51003);
      let requested;
      globalThis.fetch = async url => { requested = String(url); return new Response('memory'); };
      await core.memoryContext('replacement-session');
      console.log(new URL(requested).port);
    `);
    expect(output).toBe('51003');
  });

  for (const bounded of [false, true]) {
    it(`resolves a refused Windows default before ${bounded ? 'bounded Codex' : 'ordinary'} hook startup`, () => {
      const output = run(`
        const worker = await import('./src/shared/worker-utils.ts');
        globalThis.fetch = async url => {
          if (!spawnedPort) throw new Error('connect ECONNREFUSED');
          if (String(url).endsWith('/api/ready')) return new Response('event: phase\\ndata: {"phase":"ready"}\\n\\n');
          return Response.json({ ok: true, dataDir: root });
        };
        const result = await worker.executeWithWorkerFallback('/api/test', 'GET', undefined,
          ${bounded ? "{ workerStartupTimeoutMs: 3000, timeoutMs: 1000 }" : "{ timeoutMs: 1000 }"});
        console.log(JSON.stringify({ result, spawnedPort, resolved: getWorkerPort(), usual }));
      `, `
        let spawnedPort;
        const pm = { ...await import('./src/services/infrastructure/ProcessManager.ts') };
        mock.module('./src/services/infrastructure/ProcessManager.ts', () => ({ ...pm,
          resolveWorkerRuntimePath: () => '/fake/bun',
          spawnDetachedWorkerDaemon: (_runtime, _script, env) => { spawnedPort = Number(env.MEMINDEX_WORKER_PORT); return 123; },
        }));
        const scripts = { ...await import('./src/shared/worker-script-resolution.ts') };
        mock.module('./src/shared/worker-script-resolution.ts', () => ({ ...scripts,
          resolveWorkerScriptPath: () => process.execPath,
          resolveWorkerScript: () => ({ scriptPath: process.execPath, version: 'test' }),
        }));
        const health = { ...await import('./src/services/infrastructure/HealthMonitor.ts') };
        const iso = await import('./src/shared/worker-isolation.ts');
        mock.module('./src/services/infrastructure/HealthMonitor.ts', () => ({ ...health,
          probePortBind: async port => port === iso.usualWindowsWorkerPort()
            ? { occupancy: 'unbindable', bindErrorCode: 'EACCES' } : { occupancy: 'free' },
          isPortInUse: async () => false,
        }));
      `);
      const actual = JSON.parse(output);
      expect(actual.result).toEqual({ ok: true, dataDir: expect.any(String) });
      expect(actual.spawnedPort).toBeGreaterThanOrEqual(49000);
      expect(actual.spawnedPort).not.toBe(actual.usual);
      expect(actual.resolved).toBe(actual.spawnedPort);
    });
  }

  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    it(`keeps the existing Redis prefix for isolated ${platform} homes`, () => {
      const output = run(`
        console.log(JSON.stringify({ actual: SettingsDefaultsManager.getAllDefaults().MEMINDEX_QUEUE_REDIS_PREFIX,
          expected: 'memindex_' + (38700 + ((process.getuid?.() ?? 77) % 100)) }));
      `, "process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR = '/unused';", platform);
      const { actual, expected } = JSON.parse(output);
      expect(actual).toBe(expected);
    });
  }

  it('does not turn a newly-created implicit default into a settings pin', () => {
    const output = run(`
      SettingsDefaultsManager.loadFromFile(join(root, 'settings.json'));
      const settings = JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8'));
      console.log(Object.hasOwn(settings, 'MEMINDEX_WORKER_PORT'));
    `);
    expect(output).toBe('false');
  });
});
