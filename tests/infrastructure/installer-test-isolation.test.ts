import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const repo = join(import.meta.dir, '../..');
const installerTests = [
  'tests/hermes-installer.test.ts',
  'tests/omp-hook.test.ts',
  'tests/integration/copilot-cli-hooks-installer.test.ts',
  'tests/integration/grok-hooks-installer.test.ts',
  'tests/integration/harness-installers.test.ts',
  'tests/integration/hermes-worker-e2e.test.ts',
  'tests/integration/hook-bundle-upgrade.test.ts',
  'tests/integration/installer-bom-configs.test.ts',
  'tests/integration/installer-bun-paths.test.ts',
  'tests/integration/kimi-hooks-installer.test.ts',
  'tests/integration/muse-hooks-installer.test.ts',
  'tests/integration/opencode-installer.test.ts',
  'tests/integrations/cursor-hooks-preserve-user-hooks.test.ts',
  'tests/integrations/hermes-config-atomic-writes.test.ts',
  'tests/integrations/install-relative-plugin-root.test.ts',
  'tests/integrations/omp-profile-install.test.ts',
  'tests/integrations/openclaw-config-paths.test.ts',
  'tests/integrations/warp-mcp-config.test.ts',
  'tests/integrations/windsurf-config-atomic-writes.test.ts',
];

describe('installer test isolation', () => {
  it.each([false, true])('preserves the discovery environment for ordinary suites (configured: %s)', configured => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'memindex-discovery-env-')));
    try {
      const keys = ['CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT'];
      const env = { ...process.env };
      for (const key of keys) {
        if (configured) env[key] = join(root, key);
        else delete env[key];
      }
      const probe = join(root, 'ordinary.test.ts');
      writeFileSync(probe, `
        import { describe, expect, test } from 'bun:test';
        import { isolateInstallerDiscovery } from ${JSON.stringify(join(repo, 'tests/installer-discovery-fixture.ts'))};
        import * as paths from ${JSON.stringify(join(repo, 'src/shared/paths.ts'))};
        const originalPaths = { ...paths };
        describe('scoped installer discovery', () => {
          isolateInstallerDiscovery();
          test('owns its discovery folders', () => {
            expect(process.env.CLAUDE_CONFIG_DIR).toBe(paths.CLAUDE_CONFIG_DIR);
            expect(process.env.CLAUDE_CONFIG_DIR).not.toBe(originalPaths.CLAUDE_CONFIG_DIR);
            expect(paths.MARKETPLACE_ROOT).toStartWith(process.env.CLAUDE_CONFIG_DIR);
            expect(process.env.CLAUDE_PLUGIN_ROOT).toBeUndefined();
            expect(process.env.PLUGIN_ROOT).toBeUndefined();
          });
        });
        test('keeps the inherited discovery environment', () => {
          const expected = ${JSON.stringify(keys.map(key => [key, env[key] ?? null]))};
          for (const [key, value] of expected) expect(process.env[key] ?? null).toBe(value);
          expect(paths.CLAUDE_CONFIG_DIR).toBe(originalPaths.CLAUDE_CONFIG_DIR);
          expect(paths.MARKETPLACE_ROOT).toBe(originalPaths.MARKETPLACE_ROOT);
        });
      `);
      const child = spawnSync(process.execPath, ['test', probe], {
        cwd: repo, env, encoding: 'utf8', timeout: 10_000,
      });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stdout + child.stderr).toBe(0);
      expect(child.stderr).toContain('0 fail');
    } finally {
      removeTree(root, tmpdir());
    }
  });

  it.each(['home', 'configured'] as const)('ignores an installed plugin in the parent %s folder', location => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'memindex-installer-isolation-')));
    try {
      const home = join(root, 'home');
      const claude = location === 'home' ? join(home, '.claude') : join(root, 'custom-claude');
      const marketplace = join(claude, 'plugins', 'marketplaces', 'memindex');
      const provider = join(marketplace, 'integrations', 'hermes', 'memindex');
      const plugin = join(claude, 'plugins', 'cache', 'memindex', 'memindex', '1.7.3');
      const temporary = join(root, 'tmp');
      mkdirSync(home);
      mkdirSync(temporary);
      mkdirSync(provider, { recursive: true });
      mkdirSync(join(plugin, 'scripts'), { recursive: true });
      for (const name of ['__init__.py', 'client.py', 'plugin.yaml', 'README.md']) {
        writeFileSync(join(provider, name), readFileSync(join(repo, 'integrations', 'hermes', 'memindex', name)));
      }
      for (const name of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) {
        writeFileSync(join(plugin, 'scripts', name), 'throw new Error("The parent installation must not run");');
      }
      const guard = join(root, 'guard.ts');
      writeFileSync(guard, `
        import { afterAll, expect } from 'bun:test';
        import { createRequire } from 'node:module';
        import { resolve, sep } from 'node:path';
        const fs = createRequire(import.meta.url)('node:fs');
        const protectedRoot = ${JSON.stringify(claude)};
        const reads = [];
        for (const name of ['existsSync', 'readFileSync', 'readdirSync', 'statSync']) {
          const original = fs[name];
          fs[name] = function(target, ...args) {
            if (typeof target === 'string') {
              const path = resolve(target);
              if (path === protectedRoot || path.startsWith(protectedRoot + sep)) {
                reads.push(name + '(' + path + ')');
                throw new Error('Test accessed the parent Claude folder: ' + path);
              }
            }
            return original.call(this, target, ...args);
          };
        }
        afterAll(() => expect(reads).toEqual([]));
      `);
      const env: NodeJS.ProcessEnv = {
        ...process.env, HOME: home, USERPROFILE: home,
        TMPDIR: temporary, TEMP: temporary, TMP: temporary, MEMINDEX_DATA_DIR: join(root, 'data'),
        CLAUDE_PLUGIN_ROOT: plugin, PLUGIN_ROOT: plugin,
      };
      if (location === 'home') delete env.CLAUDE_CONFIG_DIR;
      else env.CLAUDE_CONFIG_DIR = claude;
      // Cover Hermes' 150s setup, 150s test, and 30s shutdown plus the other fixtures.
      const child = spawnSync(process.execPath, [
        'test', '--preload', guard, ...installerTests, '--timeout', '30000',
      ], { cwd: repo, env, encoding: 'utf8', timeout: 360_000 });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stdout + child.stderr).toBe(0);
      expect(child.stderr).toContain('0 fail');
    } finally {
      removeTree(root, tmpdir());
    }
  }, 370_000);
});
