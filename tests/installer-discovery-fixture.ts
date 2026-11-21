import { afterAll, beforeAll, mock } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as paths from '../src/shared/paths.js';
import { removeTree } from '../src/shared/safe-remove.js';

// Call from an installer suite, so neither environment nor cached path overrides
// escape into the other test files sharing this Bun process.
export function isolateInstallerDiscovery(): void {
  const originalPaths = { ...paths };
  const keys = ['CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT'] as const;
  let previous: Array<readonly [string, string | undefined]>;
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'memindex-installer-discovery-'));
    previous = keys.map(key => [key, process.env[key]] as const);
    const config = join(root, 'claude');
    process.env.CLAUDE_CONFIG_DIR = config;
    delete process.env.CLAUDE_PLUGIN_ROOT;
    delete process.env.PLUGIN_ROOT;
    // Installers import this constant; changing the environment alone cannot
    // redirect a paths module already loaded by another test file.
    mock.module('../src/shared/paths.js', () => ({
      ...originalPaths,
      CLAUDE_CONFIG_DIR: config,
      MARKETPLACE_ROOT: join(config, 'plugins', 'marketplaces', 'memindex'),
    }));
  });

  afterAll(() => {
    mock.module('../src/shared/paths.js', () => originalPaths);
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    removeTree(root, tmpdir());
  });
}
