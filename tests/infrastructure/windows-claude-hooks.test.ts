import { describe, expect, test } from 'bun:test';
import { readFileSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { transformHooksForWindows } from '../../src/build/windows-hooks.js';
import { configureWindowsHooks } from '../../src/npx-cli/install/windows-hooks.js';
import { launchWindowsHook, resolveStableWindowsNode, resolveWindowsNode } from '../../src/build/windows-hook-launcher.js';

const sourcePath = join(import.meta.dir, '../../plugin/hooks/hooks.json');
const original = readFileSync(sourcePath, 'utf8');
const manifest = () => JSON.parse(original);
const launch = { nodeExecutable: 'C:\\Users\\Test User\\volta\\node.exe', launcherPath: 'C:\\plugin root\\scripts\\windows-hook-launcher.cjs' };
const tails: Record<string, string[][]> = {
  Setup: [['version-check.js']],
  SessionStart: [['bun-runner.js', 'worker-service.cjs', 'start'], ['bun-runner.js', 'hook-runner.cjs', 'hook', 'claude-code', 'context']],
  UserPromptSubmit: [['bun-runner.js', 'hook-runner.cjs', 'hook', 'claude-code', 'session-init']],
  PostToolUse: [['bun-runner.js', 'hook-runner.cjs', 'hook', 'claude-code', 'observation']],
  PostToolUseFailure: [['bun-runner.js', 'hook-runner.cjs', 'hook', 'claude-code', 'observation']],
  PreToolUse: [['bun-runner.js', 'hook-runner.cjs', 'hook', 'claude-code', 'file-context']],
  PreCompact: [['bun-runner.js', 'hook-runner.cjs', 'hook', 'claude-code', 'summarize']],
  Stop: [['bun-runner.js', 'hook-runner.cjs', 'hook', 'claude-code', 'summarize']],
  SessionEnd: [['bun-runner.js', 'hook-runner.cjs', 'hook', 'claude-code', 'session-end']],
};

describe('Windows Claude hook registration', () => {
  test('replaces every bash command with native exec while preserving all metadata and arguments', () => {
    const input = manifest();
    const output = transformHooksForWindows(input, launch);
    for (const [event, groups] of Object.entries(output.hooks)) {
      groups.forEach((group, i) => group.hooks.forEach((hook, j) => {
        const { command, shell, ...metadata } = input.hooks[event][i].hooks[j];
        expect(hook).toEqual({ ...metadata, command: launch.nodeExecutable, args: [launch.launcherPath, ...tails[event][i]] });
        expect(hook.shell).toBeUndefined();
      }));
    }
    expect(input).toEqual(manifest());
    expect(transformHooksForWindows(output, launch)).toEqual(output);
    expect(readFileSync(sourcePath, 'utf8')).toBe(original);
  });

  test.each(['darwin', 'linux'] as const)('leaves installed %s hook bytes untouched', (platform) => {
    const root = mkdtempSync(join(tmpdir(), 'windows-hook-install-'));
    mkdirSync(join(root, 'hooks'));
    writeFileSync(join(root, 'hooks/hooks.json'), original);
    configureWindowsHooks(root, platform, launch.nodeExecutable);
    expect(readFileSync(join(root, 'hooks/hooks.json'), 'utf8')).toBe(original);
  });

  test('repairs an existing Windows cache and can run twice', () => {
    const root = mkdtempSync(join(tmpdir(), 'windows-hook-install-'));
    mkdirSync(join(root, 'hooks'));
    writeFileSync(join(root, 'hooks/hooks.json'), original);
    configureWindowsHooks(root, 'win32', launch.nodeExecutable);
    configureWindowsHooks(root, 'win32', launch.nodeExecutable);
    const installed = JSON.parse(readFileSync(join(root, 'hooks/hooks.json'), 'utf8'));
    expect(installed.hooks.PreCompact[0].hooks[0].args.slice(1)).toEqual(tails.PreCompact[0]);
    expect(installed.hooks.PreCompact[0].hooks[0].shell).toBeUndefined();
  });

  test('rejects an unfamiliar shell command rather than silently leaving a flashing hook', () => {
    const input = manifest();
    input.hooks.Stop[0].hooks[0].command = 'echo unexpected';
    expect(() => transformHooksForWindows(input, launch)).toThrow('Unsupported Claude hook command');
  });
});

function plugin(root: string, name = '') {
  const scripts = join(root, name, 'scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(scripts, 'bun-runner.js'), '');
  writeFileSync(join(scripts, 'hook-runner.cjs'), '');
  writeFileSync(join(scripts, 'worker-service.cjs'), '');
  writeFileSync(join(scripts, 'version-check.js'), '');
  return join(root, name);
}

function probe(args: string[], env: NodeJS.ProcessEnv = {}, exit = 0, arrange?: (root: string) => NodeJS.ProcessEnv) {
  const root = mkdtempSync(join(tmpdir(), 'windows-hook-launch-'));
  const pluginRoot = plugin(root, 'plugin root');
  const child = new EventEmitter();
  const calls: unknown[][] = [];
  const completed: number[] = [];
  const diagnostics: string[] = [];
  launchWindowsHook(args, {
    env: { CLAUDE_CONFIG_DIR: join(root, 'config'), CLAUDE_PLUGIN_ROOT: pluginRoot, ...env, ...arrange?.(root) },
    home: root,
    nodeExecutable: '/runtime/node',
    spawn: (...call) => { calls.push(call); return child as any; },
    exit: code => { completed.push(code); },
    diagnostic: message => { diagnostics.push(message); },
  });
  if (exit === -1) child.emit('error', new Error('spawn failed'));
  else child.emit('exit', exit);
  return { root, pluginRoot, calls, completed, diagnostics };
}

describe('Windows hook launcher', () => {
  test('spawns the same scripts/arguments without a shell and hides the child window', () => {
    const { pluginRoot, calls, completed } = probe(tails.PostToolUse[0]);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/runtime/node');
    expect(calls[0][1]).toEqual([join(pluginRoot, 'scripts/bun-runner.js'), join(pluginRoot, 'scripts/hook-runner.cjs'), 'hook', 'claude-code', 'observation']);
    expect(calls[0][2]).toMatchObject({ windowsHide: true, shell: false, stdio: 'inherit' });
    expect(completed).toEqual([0]);
  });

  test('passes the resolved Node and local tool directories in the child PATH', () => {
    const { root, calls } = probe(tails.Stop[0], { Path: 'C:\\tools;C:\\Windows' });
    const options = calls[0][2] as { env: NodeJS.ProcessEnv };
    expect(options.env.Path).toBe(`/runtime;${join(root, '.local/bin')};C:\\tools;C:\\Windows`);
    expect(options.env.PATH).toBeUndefined();
  });

  test('forwards failure for Setup, and fails open for regular hooks', () => {
    expect(probe(['version-check.js'], {}, 7).completed).toEqual([7]);
    const result = probe(tails.Stop[0], {}, 7);
    expect(result.completed).toEqual([0]);
    expect(result.diagnostics.join('')).toContain('exit 7');
  });

  test.each(['MEMINDEX_DISABLE_TOOL_HOOKS', 'MEMINDEX_DISABLE_OBSERVATION', 'AGENT_MEM_DISABLE_OBSERVATION'])('honors early opt-out %s', flag => {
    expect(probe(tails.PostToolUse[0], { [flag]: '1' }).calls).toEqual([]);
  });

  test('keeps current-name precedence and does not disable context', () => {
    expect(probe(tails.PostToolUse[0], { MEMINDEX_DISABLE_OBSERVATION: '0', AGENT_MEM_DISABLE_OBSERVATION: '1' }).calls).toHaveLength(1);
    expect(probe(tails.SessionStart[1], { MEMINDEX_DISABLE_TOOL_HOOKS: '1' }).calls).toHaveLength(1);
  });

  test('hides spawn errors and fails open except during Setup', () => {
    expect(probe(tails.Stop[0], {}, -1).completed).toEqual([0]);
    expect(probe(['version-check.js'], {}, -1).completed).toEqual([1]);
  });

  test('uses the newest complete non-orphaned cache when the explicit root is stale', () => {
    const result = probe(tails.Stop[0], {}, 0, root => {
      const cache = join(root, 'config/plugins/cache/memindex/memindex');
      plugin(cache, '9.0.0');
      plugin(cache, '10.0.0-beta');
      plugin(cache, '10.0.0');
      plugin(cache, '11.0.0');
      writeFileSync(join(cache, '11.0.0/.orphaned_at'), '');
      mkdirSync(join(cache, '12.0.0/scripts'), { recursive: true });
      writeFileSync(join(cache, '12.0.0/scripts/bun-runner.js'), '');
      symlinkSync(join(root, 'nonexistent'), join(cache, '13.0.0'), 'junction');
      return { CLAUDE_PLUGIN_ROOT: join(root, 'missing') };
    });
    expect((result.calls[0][1] as string[])[0]).toBe(join(result.root, 'config/plugins/cache/memindex/memindex/10.0.0/scripts/bun-runner.js'));
  });

  test.each([tails.SessionStart[0], tails.SessionStart[1]])('prefers installed libraries over incomplete explicit and newer cache folders for %j', (...args) => {
    const result = probe(args, {}, 0, root => {
      const declare = (folder: string, modelInstalled: boolean) => {
        writeFileSync(join(folder, 'package.json'), JSON.stringify({ optionalDependencies: { '@huggingface/transformers': '1.0.0' } }));
        if (modelInstalled) {
          const dependency = join(folder, 'node_modules/@huggingface/transformers');
          mkdirSync(dependency, { recursive: true });
          writeFileSync(join(dependency, 'package.json'), '{}');
        }
      };
      declare(join(root, 'plugin root'), false);
      const cache = join(root, 'config/plugins/cache/memindex/memindex');
      declare(plugin(cache, '1.7.2'), true);
      declare(plugin(cache, '1.7.3'), false);
      return {};
    });
    const selected = join(result.root, 'config/plugins/cache/memindex/memindex/1.7.2/scripts');
    expect(result.calls[0][1]).toEqual([join(selected, args[0]), join(selected, args[1]), ...args.slice(2)]);
  });

  test.each([true, false])('falls back by required dependencies before version (required available: %s)', requiredAvailable => {
    const result = probe(tails.Stop[0], {}, 0, root => {
      const cache = join(root, 'config/plugins/cache/memindex/memindex');
      const older = plugin(cache, '1.7.2');
      const newer = plugin(cache, '1.7.3');
      for (const folder of [join(root, 'plugin root'), older, newer]) {
        writeFileSync(join(folder, 'package.json'), JSON.stringify({
          dependencies: { required: '*' }, optionalDependencies: { '@huggingface/transformers': '*' },
        }));
      }
      if (requiredAvailable) {
        mkdirSync(join(older, 'node_modules/required'), { recursive: true });
        writeFileSync(join(older, 'node_modules/required/package.json'), '{}');
      }
      return {};
    });
    const version = requiredAvailable ? '1.7.2' : '1.7.3';
    expect((result.calls[0][1] as string[])[0]).toBe(join(result.root, 'config/plugins/cache/memindex/memindex', version, 'scripts/bun-runner.js'));
  });

  test('accepts a repository-shaped PLUGIN_ROOT and falls back to the marketplace', () => {
    const explicit = probe(tails.Stop[0], {}, 0, root => {
      plugin(root, 'repo/plugin');
      return { CLAUDE_PLUGIN_ROOT: '', PLUGIN_ROOT: join(root, 'repo') };
    });
    expect((explicit.calls[0][1] as string[])[0]).toBe(join(explicit.root, 'repo/plugin/scripts/bun-runner.js'));
    const fallback = probe(tails.Stop[0], {}, 0, root => {
      plugin(root, 'config/plugins/marketplaces/memindex/plugin');
      return { CLAUDE_PLUGIN_ROOT: join(root, 'missing') };
    });
    expect((fallback.calls[0][1] as string[])[0]).toBe(join(fallback.root, 'config/plugins/marketplaces/memindex/plugin/scripts/bun-runner.js'));
  });

  test('fails open for missing regular scripts and reports Setup failure', () => {
    for (const [args, expected] of [[tails.Stop[0], 0], [['version-check.js'], 1]] as const) {
      const result = probe([...args], { CLAUDE_PLUGIN_ROOT: '/missing' });
      expect(result.calls).toEqual([]);
      expect(result.completed).toEqual([expected]);
    }
  });
});

test('resolves native Node from nvm before local/PATH, with Volta and installer fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'windows-node-resolution-'));
  const native = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'node.exe'), '');
    return join(dir, 'node.exe');
  };
  const newest = native('.nvm/versions/node/v22.10.0/bin');
  native('.nvm/versions/node/v9.0.0/bin');
  native('path');
  expect(resolveWindowsNode({ home: root, env: { PATH: join(root, 'path') }, nodeExecutable: '/runtime/node' })).toBe(newest);
  const other = mkdtempSync(join(tmpdir(), 'windows-node-resolution-'));
  expect(resolveWindowsNode({ home: other, env: { VOLTA_HOME: join(root, 'volta') }, nodeExecutable: '/runtime/node' })).toBe('/runtime/node');
  const volta = native('volta/bin');
  expect(resolveWindowsNode({ home: other, env: { VOLTA_HOME: join(root, 'volta') }, nodeExecutable: '/runtime/node' })).toBe(volta);
  expect(resolveWindowsNode({ home: other, env: { PATH: join(root, 'path') }, nodeExecutable: '/runtime/node' })).toBe(join(root, 'path/node.exe'));
});

test('the node path saved at install time prefers the nvm symlink over a version folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'windows-node-stable-'));
  const native = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'node.exe'), '');
    return join(dir, 'node.exe');
  };
  native('nvm/v22.10.0');
  const link = native('nodejs');
  const env = { NVM_HOME: join(root, 'nvm'), NVM_SYMLINK: join(root, 'nodejs') };
  expect(resolveStableWindowsNode({ home: root, env, nodeExecutable: '/runtime/node' })).toBe(link);
  expect(resolveWindowsNode({ home: root, env, nodeExecutable: '/runtime/node' })).toBe(join(root, 'nvm/v22.10.0/node.exe'));
});

test('built launcher preserves stdin, stdout, cwd and script arguments through an exec registration', () => {
  const root = mkdtempSync(join(tmpdir(), 'windows-hook-artifact-'));
  const pluginRoot = plugin(root, 'plugin root');
  writeFileSync(join(pluginRoot, 'package.json'), '{"type":"module"}');
  writeFileSync(join(pluginRoot, 'scripts/bun-runner.js'), `
    import { readFileSync } from 'node:fs';
    process.stdout.write(JSON.stringify({ args: process.argv.slice(2), input: readFileSync(0, 'utf8'), cwd: process.cwd() }));
  `);
  const node = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' });
  expect(node.status).toBe(0);
  const registered = transformHooksForWindows(manifest(), {
    nodeExecutable: node.stdout.trim(),
    launcherPath: join(import.meta.dir, '../../plugin/scripts/windows-hook-launcher.cjs'),
  }).hooks.Stop[0].hooks[0];
  const result = spawnSync(registered.command!, registered.args!, {
    input: '{"session_id":"example"}', encoding: 'utf8', cwd: root, timeout: 10000,
    env: { ...process.env, HOME: root, CLAUDE_CONFIG_DIR: root, CLAUDE_PLUGIN_ROOT: pluginRoot },
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout).cwd).toBe(realpathSync(root));
  expect({ ...JSON.parse(result.stdout), cwd: root }).toEqual({
    args: [join(pluginRoot, 'scripts/hook-runner.cjs'), 'hook', 'claude-code', 'summarize'],
    input: '{"session_id":"example"}', cwd: root,
  });
});
