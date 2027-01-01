import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { createRequire } from 'module';
import { runInNewContext } from 'vm';
import { buildCodexWindowsCommand, buildShellCommand } from '../../src/build/hook-shell-template.js';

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

function makeRoot(root: string, dependencies: 'complete' | 'missing' | 'missing-model') {
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'bun-runner.js'), '');
  writeFileSync(join(root, 'scripts', 'worker-service.cjs'), '');
  writeFileSync(join(root, 'scripts', 'hook-runner.cjs'), '');
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    dependencies: { zod: '*' }, optionalDependencies: { '@huggingface/transformers': '*' },
  }));
  if (dependencies === 'missing') return;
  const zod = join(root, 'node_modules', 'zod');
  mkdirSync(zod, { recursive: true });
  writeFileSync(join(zod, 'package.json'), JSON.stringify({
    exports: { './v3': './index.js', './v4': './index.js', './v4-mini': './index.js' },
  }));
  writeFileSync(join(zod, 'index.js'), '');
  if (dependencies === 'complete') {
    const model = join(root, 'node_modules', '@huggingface', 'transformers');
    mkdirSync(model, { recursive: true });
    writeFileSync(join(model, 'package.json'), '{}');
  }
}

function windowsRoot(injected: string, config: string): string {
  const require = createRequire(import.meta.url);
  let selected = '';
  const command = buildCodexWindowsCommand(['hook', 'codex', 'context']);
  runInNewContext(command.slice('node -e "'.length, -1), {
    Buffer,
    process: {
      env: { PLUGIN_ROOT: injected, CLAUDE_CONFIG_DIR: config }, execPath: process.execPath,
      exit: (status: number) => { if (status !== 0) throw new Error(`Launcher exited ${status}`); },
      stderr: { write: (message: string) => { throw new Error(message); } },
    },
    require: (name: string) => name === 'child_process'
      ? { spawnSync: (_binary: string, args: string[]) => { selected = args[0]; return { status: 0 }; } }
      : require(name),
  });
  return selected;
}

describe('Codex hook root resolution (upstream 4763)', () => {
  test('skips a host-injected root that has no node_modules', () => {
    dir = mkdtempSync(join(tmpdir(), 'codex-hook-root-'));
    const codexRoot = join(dir, 'codex-cache');
    const claudeConfig = join(dir, 'claude');
    const claudeRoot = join(claudeConfig, 'plugins', 'cache', 'memindex', 'memindex', '1.0.0');
    makeRoot(codexRoot, 'missing');
    makeRoot(claudeRoot, 'complete');

    const result = spawnSync('/bin/sh', ['-c', command], {
      env: { HOME: dir, PATH: '/usr/bin:/bin', PLUGIN_ROOT: codexRoot, CLAUDE_CONFIG_DIR: claudeConfig },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.stdout.trim()).toBe(claudeRoot);
  });
});

describe('Codex hooks plugin beside MemIndex', () => {
  // Codex gives a hook the folder of the plugin that declares it, which now holds only the hooks.
  function codexHome() {
    dir = mkdtempSync(join(tmpdir(), 'codex hooks plugin-'));
    const cache = join(dir, 'my codex', 'plugins', 'cache', 'memindex-local');
    const hooks = join(cache, 'memindex-hooks', '1.0.0');
    mkdirSync(join(hooks, 'hooks'), { recursive: true });
    makeRoot(join(cache, 'memindex', '1.9.0'), 'complete');
    makeRoot(join(cache, 'memindex', '1.10.0'), 'complete');
    return { hooks, newest: join(cache, 'memindex', '1.10.0') };
  }

  test.skipIf(process.platform === 'win32')('runs the newest MemIndex in the same Codex home and names it as the plugin root', () => {
    const { hooks, newest } = codexHome();
    const shown = buildShellCommand({
      host: 'codex-cli', requireFile: 'bun-runner.js', requireFileSecondary: 'hook-runner.cjs', notFoundMessage: 'scripts not found',
      trailingCommand: ['node', '-p', '"[process.env.CLAUDE_PLUGIN_ROOT, process.env.PLUGIN_ROOT].join()"'],
    });
    const result = spawnSync('/bin/sh', ['-c', shown], {
      env: { HOME: dir, PATH: process.env.PATH, PLUGIN_ROOT: hooks, CLAUDE_PLUGIN_ROOT: hooks }, encoding: 'utf8', timeout: 10000,
    });
    expect(result.stdout.trim()).toBe(`${newest},${newest}`);
  });

  test.skipIf(process.platform === 'win32')('runs a newer Claude Code copy instead of an older Codex one, as Windows does', () => {
    const { hooks } = codexHome();
    const claude = join(dir, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.11.0');
    makeRoot(claude, 'complete');
    makeRoot(join(dir, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.12.0'), 'missing');
    const result = spawnSync('/bin/sh', ['-c', command], {
      env: { HOME: dir, PATH: '/usr/bin:/bin', PLUGIN_ROOT: hooks }, encoding: 'utf8', timeout: 10000,
    });
    expect(result.stdout.trim()).toBe(claude);
  });

  test('does the same on Windows', () => {
    const { hooks, newest } = codexHome();
    expect(windowsRoot(hooks, join(dir, 'no-claude'))).toBe(join(newest, 'scripts', 'bun-runner.js'));
  });
});

describe('Windows Codex dependency closure', () => {
  test('skips an injected root and newer cache that lack the optional model library', () => {
    dir = mkdtempSync(join(tmpdir(), 'windows-hook-dependencies-'));
    const config = join(dir, 'config');
    const cache = join(config, 'plugins', 'cache', 'memindex', 'memindex');
    const injected = join(dir, 'injected');
    const installed = join(cache, '1.7.2');
    makeRoot(injected, 'missing-model');
    makeRoot(join(cache, '1.7.3'), 'missing-model');
    makeRoot(installed, 'complete');

    expect(windowsRoot(injected, config)).toBe(join(installed, 'scripts', 'bun-runner.js'));
  });

  test('chooses the newest complete cache over an older complete injected root', () => {
    dir = mkdtempSync(join(tmpdir(), 'windows-hook-dependencies-'));
    const config = join(dir, 'config');
    const injected = join(dir, '1.7.1');
    const installed = join(config, 'plugins', 'cache', 'memindex', 'memindex', '1.7.3');
    makeRoot(injected, 'complete');
    makeRoot(installed, 'complete');

    expect(windowsRoot(injected, config)).toBe(join(installed, 'scripts', 'bun-runner.js'));
  });

  test('falls back to the newest required-complete root when no model library is installed', () => {
    dir = mkdtempSync(join(tmpdir(), 'windows-hook-dependencies-'));
    const config = join(dir, 'config');
    const injected = join(dir, 'injected');
    const cache = join(config, 'plugins', 'cache', 'memindex', 'memindex');
    const installed = join(cache, '1.7.3');
    makeRoot(injected, 'missing');
    makeRoot(join(cache, '1.7.4'), 'missing');
    makeRoot(installed, 'missing-model');
    makeRoot(join(cache, '1.7.2'), 'missing-model');

    expect(windowsRoot(injected, config)).toBe(join(installed, 'scripts', 'bun-runner.js'));
  });

  test('fails when every script root is missing required dependencies', () => {
    dir = mkdtempSync(join(tmpdir(), 'windows-hook-dependencies-'));
    const config = join(dir, 'config');
    const injected = join(dir, 'injected');
    const installed = join(config, 'plugins', 'cache', 'memindex', 'memindex', '1.7.3');
    makeRoot(injected, 'missing');
    makeRoot(installed, 'missing');

    expect(() => windowsRoot(injected, config)).toThrow('memindex: plugin scripts not found');
  });

  test.each(['bun-runner.js', 'hook-runner.cjs'])('skips a complete root missing %s', script => {
    dir = mkdtempSync(join(tmpdir(), 'windows-hook-dependencies-'));
    const config = join(dir, 'config');
    const cache = join(config, 'plugins', 'cache', 'memindex', 'memindex');
    const broken = join(cache, '1.7.4');
    const installed = join(cache, '1.7.3');
    makeRoot(broken, 'complete');
    makeRoot(installed, 'complete');
    unlinkSync(join(broken, 'scripts', script));

    expect(windowsRoot('', config)).toBe(join(installed, 'scripts', 'bun-runner.js'));
  });
});
