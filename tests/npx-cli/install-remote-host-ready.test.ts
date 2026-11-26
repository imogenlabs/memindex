import { expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';

it('names the configured worker host in the completed install task', () => {
  const root = mkdtempSync(join(tmpdir(), 'memindex-install-worker-host-'));
  const source = (relative: string) => JSON.stringify(join(import.meta.dir, '../../src', relative));
  try {
    for (const directory of ['home', 'tmp', 'data']) mkdirSync(join(root, directory));
    const child = Bun.spawnSync([process.execPath, '--eval', `
      import { mock, spyOn } from 'bun:test';
      import { stripVTControlCharacters } from 'node:util';
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
      const boundary = new Error('worker-result-captured');
      const installPaths = { ...await import(${source('npx-cli/utils/paths.ts')}) };
      mock.module(${source('npx-cli/utils/paths.ts')}, () => ({
        ...installPaths, readPluginVersion: () => '0.0.0-test',
        npmPackageRootDirectory: () => ${JSON.stringify(join(import.meta.dir, '../..'))},
        npmPackagePluginDirectory: () => ${JSON.stringify(join(import.meta.dir, '../../plugin'))},
      }));
      let workerCalls = 0;
      const prompts = { ...await import(${JSON.stringify(import.meta.resolve('@clack/prompts'))}) };
      mock.module(${JSON.stringify(import.meta.resolve('@clack/prompts'))}, () => ({
        ...prompts,
        intro: () => {},
        log: Object.fromEntries(['info', 'success', 'warn', 'error', 'message'].map(key => [key, () => {}])),
        tasks: async descriptors => {
          // Keep dependency installation and integration writes outside this focused test.
          for (const descriptor of descriptors) {
            if (descriptor.title !== 'Starting worker daemon') continue;
            const result = await descriptor.task(() => {});
            console.log(JSON.stringify({ result: stripVTControlCharacters(result), workerCalls }));
            throw boundary;
          }
        },
      }));
      const spawnGate = { ...await import(${source('shared/worker-spawn-gate.ts')}) };
      mock.module(${source('shared/worker-spawn-gate.ts')}, () => ({ ...spawnGate, holdSpawnLock: async () => () => {} }));
      const spawner = { ...await import(${source('services/worker-spawner.ts')}) };
      mock.module(${source('services/worker-spawner.ts')}, () => ({
        ...spawner, ensureWorkerStarted: async (port) => {
          if (port !== 38877) throw new Error('Wrong worker port');
          workerCalls++;
          return 'ready';
        },
      }));
      const workerUtils = { ...await import(${source('shared/worker-utils.ts')}) };
      mock.module(${source('shared/worker-utils.ts')}, () => ({
        ...workerUtils, resolveWorkerScript: () => ({ scriptPath: '/fixture/never-executed.cjs', version: '0.0.0-test' }),
      }));
      const migration = { ...await import(${source('npx-cli/install/migrate-hook-commands.ts')}) };
      mock.module(${source('npx-cli/install/migrate-hook-commands.ts')}, () => ({
        ...migration, migrateInstalledHookCommands: () => [],
      }));
      const { SettingsDefaultsManager } = await import(${source('shared/SettingsDefaultsManager.ts')});
      spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
        ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_WORKER_HOST: '192.0.2.44',
        MEMINDEX_WORKER_PORT: '38877', MEMINDEX_WORKER_AUTOSTART: 'false', MEMINDEX_PROVIDER: 'codex',
      }));
      spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('Unexpected network request'); });
      const { runInstallCommand } = await import(${source('npx-cli/commands/install.ts')});
      try {
        await runInstallCommand({ update: true, ide: 'grok', runtime: 'worker', provider: 'codex' });
        throw new Error('Worker install task was not reached');
      } catch (error) {
        if (error !== boundary) throw error;
      }
    `], {
      cwd: root,
      env: sanitizeEnv({
        PATH: process.env.PATH, HOME: join(root, 'home'), USERPROFILE: join(root, 'home'),
        TMPDIR: join(root, 'tmp'), MEMINDEX_DATA_DIR: join(root, 'data'),
        CLAUDE_CONFIG_DIR: join(root, 'home', '.claude'), MEMINDEX_TELEMETRY: '0', NO_COLOR: '1',
      }),
      timeout: 15_000,
    });
    expect({ code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() }).toMatchObject({ code: 0 });
    const line = child.stdout.toString().split('\n').find(line => line.startsWith('{"result":'));
    expect(line).toBeDefined();
    const output = JSON.parse(line!) as { result: string; workerCalls: number };
    expect(output.workerCalls).toBe(1);
    expect(output.result).toContain('Worker ready at http://192.0.2.44:38877');
    expect(output.result).not.toContain('localhost');
  } finally {
    removeTree(root, tmpdir());
  }
}, 20_000);
