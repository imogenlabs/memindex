import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { buildShellCommand } from '../../src/build/hook-shell-template.js';

// Upstream issue 4763 (our bug AMEM-38): the Codex plugin cache has the hook
// scripts but no node_modules, and the bundled worker needs zod. The resolver
// takes the host-injected PLUGIN_ROOT as soon as the scripts exist, so Codex
// hooks crash with "Cannot find module 'zod/v3'" while a complete copy sits in
// the Claude cache. `test.failing` stays until the resolver checks dependencies.

const command = buildShellCommand({
  host: 'codex-cli',
  requireFile: 'bun-runner.js',
  requireFileSecondary: 'worker-service.cjs',
  trailingCommand: ['printf', '%s', '"$_P"'],
  notFoundMessage: 'scripts not found',
});

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

function makeRoot(root: string, withDependencies: boolean) {
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'bun-runner.js'), '');
  writeFileSync(join(root, 'scripts', 'worker-service.cjs'), '');
  if (withDependencies) mkdirSync(join(root, 'node_modules', 'zod'), { recursive: true });
}

describe('Codex hook root resolution (upstream 4763)', () => {
  test.failing('skips a host-injected root that has no node_modules', () => {
    dir = mkdtempSync(join(tmpdir(), 'codex-hook-root-'));
    const codexRoot = join(dir, 'codex-cache');
    const claudeConfig = join(dir, 'claude');
    const claudeRoot = join(claudeConfig, 'plugins', 'cache', 'memindex', 'memindex', '1.0.0');
    makeRoot(codexRoot, false);
    makeRoot(claudeRoot, true);

    const result = spawnSync('/bin/sh', ['-c', command], {
      env: { HOME: dir, PATH: '/usr/bin:/bin', PLUGIN_ROOT: codexRoot, CLAUDE_CONFIG_DIR: claudeConfig },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.stdout.trim()).toBe(claudeRoot);
  });
});
