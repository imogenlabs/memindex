import { expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';

it('keeps the Codex hook trust step visible after successful installer output is buffered', () => {
  const root = mkdtempSync(join(tmpdir(), 'memindex-codex-trust-result-'));
  try {
    for (const directory of ['home', 'tmp', 'data']) mkdirSync(join(root, directory));
    const child = Bun.spawnSync([process.execPath, '--eval', `
      import { mock } from 'bun:test';
      import { stripVTControlCharacters } from 'node:util';
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
      const realInstaller = { ...await import(${JSON.stringify(join(import.meta.dir, '../../src/services/integrations/CodexCliInstaller.ts'))}) };
      mock.module(${JSON.stringify(join(import.meta.dir, '../../src/services/integrations/CodexCliInstaller.ts'))}, () => ({
        ...realInstaller,
        installCodexCli: async () => { console.log('Buffered installer details'); return 0; },
      }));
      const { makeIDETask } = await import(${JSON.stringify(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'))});
      const { createInstallSummary } = await import(${JSON.stringify(join(import.meta.dir, '../../src/npx-cli/install/error-reporter.ts'))});
      const summary = createInstallSummary();
      const descriptor = makeIDETask('codex-cli', summary);
      if (!descriptor) throw new Error('Codex install task missing');
      const result = await descriptor.task(() => {});
      console.log(JSON.stringify({ result: stripVTControlCharacters(result), failures: summary.failedIDEs }));
    `], {
      cwd: root,
      env: sanitizeEnv({
        PATH: process.env.PATH, HOME: join(root, 'home'), USERPROFILE: join(root, 'home'),
        TMPDIR: join(root, 'tmp'), MEMINDEX_DATA_DIR: join(root, 'data'),
        CLAUDE_CONFIG_DIR: join(root, 'home', '.claude'), MEMINDEX_TELEMETRY: '0', NO_COLOR: '1',
      }),
      timeout: 15_000,
    });
    expect({ code: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({ code: 0 });
    const stdout = child.stdout.toString();
    expect(stdout).not.toContain('Buffered installer details');
    const resultLine = stdout.trim().split('\n').at(-1);
    expect(resultLine).toBeDefined();
    const output = JSON.parse(resultLine!) as { result: string; failures: string[] };
    expect(output.failures).toEqual([]);
    expect(output.result).toContain('OK');
    expect(output.result.toLowerCase()).toContain('trust');
    expect(output.result).toContain('/hooks');
    expect(output.result).toContain('codex exec');
  } finally {
    removeTree(root, tmpdir());
  }
}, 20_000);
