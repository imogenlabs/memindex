import { describe, expect, test } from 'bun:test';
import { build } from 'esbuild';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

describe('hook-only bundle', () => {
  test('runs the existing hook pipeline without importing the worker or HTTP server', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hook-only-'));
    const outfile = join(root, 'hook-runner.cjs');
    const result = await build({
      entryPoints: ['src/cli/hook-runner.ts'], bundle: true, platform: 'node',
      format: 'cjs', outfile, minify: true, metafile: true,
      external: ['bun:sqlite', 'bun:ffi', 'zod'],
      define: { 'import.meta.url': '__IMPORT_META_URL__' },
      banner: { js: 'var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__filename).href;' },
    });
    expect(Object.keys(result.metafile!.inputs).some(file => /worker-service\.ts|services\/server\/Server\.ts|services\/worker\/DatabaseManager\.ts/.test(file))).toBe(false);
    expect(readFileSync(outfile).length).toBeLessThanOrEqual(512 * 1024);
    const env = { ...process.env, MEMINDEX_DATA_DIR: join(root, 'data'), MEMINDEX_WORKER_AUTOSTART: '0', MEMINDEX_TELEMETRY: '0', MEMINDEX_DISABLE_TOOL_HOOKS: '1' };
    const hook = spawnSync(process.execPath, [outfile, 'hook', 'claude-code', 'observation'], { env, encoding: 'utf8', timeout: 10000 });
    expect(hook.status).toBe(0);
    expect(hook.stdout.trim()).toBe('{}');
    const invalid = spawnSync(process.execPath, [outfile, 'start'], { env, encoding: 'utf8', timeout: 10000 });
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('Usage:');
  });

  // Bun launches a script it may not read as a program, and this file's first line starts Bun on it again:
  // on 31 Dec 2026 that filled a Mac with 2,000 copies. Without execute permission Bun just reports an error.
  test.skipIf(process.platform === 'win32')('ships without execute permission, so an unreadable hook cannot start itself', () => {
    const build = readFileSync('scripts/build-hooks.js', 'utf8');
    expect(build).toMatch(/fs\.chmodSync\(hookBundle, 0o644\)/);
    const file = join(mkdtempSync(join(tmpdir(), 'hook-unreadable-')), 'hook-runner.cjs');
    writeFileSync(file, '#!/usr/bin/env bun\nconsole.log("ran");\n');
    chmodSync(file, 0o644);
    expect(spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 10000 }).stdout.trim()).toBe('ran');
    if (process.getuid?.() === 0) return; // root may read any file
    chmodSync(file, 0o200);
    const blocked = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 10000 });
    expect(blocked.signal).toBeNull();
    expect(blocked.status).not.toBe(0);
  });
});
