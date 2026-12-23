import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';
import { findMissingPluginDependencies } from '../src/shared/plugin-dependency-closure.js';

const scripts = join(import.meta.dir, '..', 'plugin', 'scripts');
const node = Bun.which('node')!;
let home: string;
let root: string;
let setup: string;
let marker: string;
let env: Record<string, string>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dependency-recovery-'));
  root = join(home, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.9.0');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  setup = join(root, 'scripts', 'version-check.js');
  copyFileSync(join(scripts, 'version-check.js'), setup);
  marker = join(root, '.dependency-self-heal-attempted');
  env = {
    HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: root,
    MEMINDEX_DATA_DIR: join(home, '.memindex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    PATH: [home, '/usr/bin', '/bin'].join(delimiter),
  };
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'memindex-plugin', version: '1.9.0', type: 'module', dependencies: { 'shell-quote': '1.11.0' },
  }));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(args: string[] = []) {
  const child = spawnSync(node, [setup, ...args], {
    cwd: home, env, encoding: 'utf8', timeout: 5_000,
  });
  expect(child.status).toBe(0);
  return child;
}

function age(file: string, minutes: number) {
  const past = new Date(Date.now() - minutes * 60_000);
  utimesSync(file, past, past);
}

function fakeBun(installScript: string) {
  writeFileSync(join(home, 'bun'), [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo 1.4.0; exit 0; fi',
    'echo install >> "$PWD/calls"',
    installScript, '',
  ].join('\n'), { mode: 0o755 });
}

const install = [
  'mkdir -p node_modules/shell-quote',
  'echo \'{"main":"index.js"}\' > node_modules/shell-quote/package.json',
  'echo "module.exports = {}" > node_modules/shell-quote/index.js',
].join('\n');
const calls = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').length;

it('reports a manifest without its runtime entry point even when an ancestor resolves', () => {
  for (const base of [home, root]) {
    const dir = join(base, 'node_modules', 'shell-quote');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{"main":"index.js"}');
    if (base === home) writeFileSync(join(dir, 'index.js'), '');
  }
  expect(findMissingPluginDependencies(root)).toEqual(['shell-quote']);
});

describe.skipIf(process.platform === 'win32')('plugin dependency repair lock and verification', () => {
  it('retries a transient failure after a cooldown, without reinstalling on a healthy run', () => {
    fakeBun('exit 42');
    expect(run(['--session-start']).stdout.trim()).toBe('missing');
    expect(calls()).toBe(1);
    expect(existsSync(marker)).toBe(true);

    expect(run(['--session-start']).stdout.trim()).toBe('cooldown');
    expect(calls()).toBe(1);

    age(marker, 6);
    fakeBun(install);
    expect(run(['--session-start']).stdout.trim()).toBe('ready');
    expect(calls()).toBe(2);
    expect(existsSync(marker)).toBe(false);

    expect(run(['--session-start']).stdout.trim()).toBe('ready');
    expect(calls()).toBe(2);
  });

  it('reclaims an abandoned lock after the orphan grace period and protects a live owner', () => {
    fakeBun(install);
    const lock = join(root, '.dependency-repair.lock');
    mkdirSync(lock);
    const token = (pid: number) => join(lock, pid + '-12345678-1234-1234-1234-123456789abc');
    writeFileSync(token(process.pid), '');
    age(token(process.pid), 6);
    expect(run(['--session-start']).stdout.trim()).toBe('busy');
    expect(existsSync(token(process.pid))).toBe(true);
    rmSync(token(process.pid));

    const exited = spawnSync(node, ['-e', 'process.exit(0)']);
    writeFileSync(token(exited.pid), '');
    expect(run(['--session-start']).stdout.trim()).toBe('busy');
    expect(existsSync(join(root, 'calls'))).toBe(false);
    age(token(exited.pid), 6);
    expect(run(['--session-start']).stdout.trim()).toBe('ready');
    expect(existsSync(lock)).toBe(false);
    expect(calls()).toBe(1);
  });

  it('reclaims an over-age lock even when its PID belongs to a live process', () => {
    fakeBun(install);
    const lock = join(root, '.dependency-repair.lock');
    const owner = join(lock, process.pid + '-12345678-1234-1234-1234-123456789abc');
    mkdirSync(lock);
    writeFileSync(owner, '');
    age(owner, 9);
    expect(run(['--session-start']).stdout.trim()).toBe('busy');
    expect(existsSync(join(root, 'calls'))).toBe(false);
    age(owner, 11);
    expect(run(['--session-start']).stdout.trim()).toBe('ready');
    expect(existsSync(lock)).toBe(false);
    expect(calls()).toBe(1);
  });

  it('Setup reports a repair in progress instead of sending the user to a second installer', () => {
    fakeBun(install);
    const lock = join(root, '.dependency-repair.lock');
    mkdirSync(lock);
    writeFileSync(join(lock, process.pid + '-12345678-1234-1234-1234-123456789abc'), '');
    const { stderr } = run();
    expect(stderr).toContain('repair is already in progress (missing: shell-quote)');
    expect(stderr).not.toContain('npx memindex');
    expect(existsSync(join(root, 'calls'))).toBe(false);
  });

  it('does not trust exit zero with a broken JS tree, or record installation success', () => {
    fakeBun(install.split('\n').slice(0, 2).join('\n'));
    const { stderr } = run();
    expect(stderr).toContain('plugin dependencies missing (shell-quote)');
    expect(existsSync(join(root, '.install-version'))).toBe(false);
  });

  it('repairs a broken zod exports map and verifies it without stale resolver caches', () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', version: '1.9.0', dependencies: { zod: '^4' } }));
    const zod = join(root, 'node_modules', 'zod');
    mkdirSync(zod, { recursive: true });
    writeFileSync(join(zod, 'package.json'), '{"exports":{}}');
    fakeBun([
      'echo \'{"exports":{".":"./index.js","./v3":"./index.js","./v4":"./index.js","./v4-mini":"./index.js"}}\' > node_modules/zod/package.json',
      'echo "module.exports = {}" > node_modules/zod/index.js',
    ].join('\n'));
    expect(run(['--session-start']).stdout.trim()).toBe('ready');
    expect(calls()).toBe(1);
    expect(existsSync(join(root, '.install-version'))).toBe(true);
    expect(run(['--session-start']).stdout.trim()).toBe('ready');
    expect(calls()).toBe(1);
  });
});
