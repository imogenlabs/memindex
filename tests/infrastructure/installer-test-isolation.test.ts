import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const repo = join(import.meta.dir, '../..');

describe('installer test isolation', () => {
  it.each(['home', 'configured'] as const)('ignores an installed plugin in the parent %s folder', location => {
    const root = mkdtempSync(join(tmpdir(), 'memindex-installer-isolation-'));
    try {
      const claude = join(root, location === 'home' ? '.claude' : 'custom-claude');
      const marketplace = join(claude, 'plugins', 'marketplaces', 'memindex');
      const provider = join(marketplace, 'integrations', 'hermes', 'memindex');
      const plugin = join(claude, 'plugins', 'cache', 'memindex', 'memindex', '1.7.3');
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
      const env = {
        ...process.env, HOME: root, USERPROFILE: root, MEMINDEX_DATA_DIR: join(root, 'data'),
        CLAUDE_PLUGIN_ROOT: plugin, PLUGIN_ROOT: plugin,
      };
      if (location === 'home') delete env.CLAUDE_CONFIG_DIR;
      else env.CLAUDE_CONFIG_DIR = claude;
      const child = spawnSync(process.execPath, [
        'test', '--preload', guard, 'tests/hermes-installer.test.ts', '--timeout', '30000',
      ], { cwd: repo, env, encoding: 'utf8', timeout: 25_000 });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stdout + child.stderr).toBe(0);
      expect(child.stderr).toContain('0 fail');
    } finally {
      removeTree(root, tmpdir());
    }
  });
});
