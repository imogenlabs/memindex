import { describe, expect, test } from 'bun:test';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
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
});
