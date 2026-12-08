import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const INSTALLER = path.resolve(import.meta.dir, '../../src/services/integrations/WindsurfHooksInstaller.ts');

describe('Windsurf install refuses a hooks.json it cannot merge', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'windsurf-shape-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  function install(raw: string): { code: number; file: string; stderr: string } {
    const home = path.join(root, 'home');
    const workspace = path.join(root, 'workspace');
    const hooksPath = path.join(home, '.codeium', 'windsurf', 'hooks.json');
    const pluginRoot = path.join(root, 'plugin');
    const bunRoot = path.join(root, 'runtime');
    for (const dir of [workspace, path.dirname(hooksPath), path.join(pluginRoot, 'scripts'), path.join(bunRoot, 'bin')]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(hooksPath, raw);
    const bunPath = path.join(bunRoot, 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun');
    writeFileSync(bunPath, 'fixture runtime');
    chmodSync(bunPath, 0o755);
    writeFileSync(path.join(pluginRoot, 'scripts', 'hook-runner.cjs'), 'fixture hook runner');
    writeFileSync(path.join(pluginRoot, 'scripts', 'worker-service.cjs'), 'fixture worker');
    const scriptPath = path.join(root, 'run-installer.mjs');
    writeFileSync(scriptPath, `
      const errors = [];
      console.log = () => {};
      console.error = (...args) => errors.push(args.join(' '));
      globalThis.fetch = async () => new Response('', { status: 503 });
      const { readFileSync } = await import('node:fs');
      const installer = await import(${JSON.stringify(INSTALLER)});
      const code = await installer.installWindsurfHooks();
      process.stdout.write(JSON.stringify({
        code,
        file: readFileSync(${JSON.stringify(hooksPath)}, 'utf8'),
        stderr: errors.join('\\n'),
      }));
    `);
    const stdout = execFileSync(process.execPath, [scriptPath], {
      cwd: workspace,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
        MEMINDEX_DATA_DIR: path.join(home, '.memindex'),
        CLAUDE_PLUGIN_ROOT: pluginRoot,
        BUN_INSTALL: bunRoot,
        DO_NOT_TRACK: '1',
        MEMINDEX_TELEMETRY: '0',
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    return JSON.parse(stdout);
  }

  it.each([
    ['top-level null', 'null', 'top-level value is not an object'],
    ['top-level array', '[]', 'top-level value is not an object'],
    ['hooks as array', JSON.stringify({ hooks: [] }, null, 2), '"hooks" is not an object'],
    ['hooks as string', JSON.stringify({ hooks: 'bad' }, null, 2), '"hooks" is not an object'],
    ['event as string', JSON.stringify({ hooks: { pre_user_prompt: 'bad' } }, null, 2), '"hooks.pre_user_prompt" is not an array'],
    ['event as object', JSON.stringify({ hooks: { post_write_code: {} } }, null, 2), '"hooks.post_write_code" is not an array'],
  ])('refuses %s and leaves hooks.json untouched', (_label, raw, expectedMessage) => {
    const result = install(raw);
    expect(result.code).toBe(1);
    expect(result.file).toBe(raw);
    expect(result.stderr).toContain(expectedMessage);
  });

  it('accepts hooks.json with null hooks or foreign non-array events', () => {
    const raw = JSON.stringify({ version: 2, hooks: { foreign_event: 'kept' } }, null, 2);
    const result = install(raw);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.file);
    expect(parsed.version).toBe(2);
    expect(parsed.hooks.foreign_event).toBe('kept');
    expect(Array.isArray(parsed.hooks.pre_user_prompt)).toBe(true);
  });
});
