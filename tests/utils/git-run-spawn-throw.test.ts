import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { join } from 'path';

const modulePath = join(import.meta.dir, '../../src/utils/git-run.ts');

describe('git process setup failures', () => {
  for (const thrown of ['error', 'string']) {
    it(`returns a failed git result when process setup throws an ${thrown}`, () => {
      const script = `
        import { mock } from 'bun:test';
        import * as realChildProcess from 'child_process';
        mock.module('child_process', () => ({ ...realChildProcess, spawn: () => {
          throw ${thrown === 'error' ? "new Error('stdio setup failed')" : "'stdio setup failed'"};
        } }));
        const { gitRun } = await import(${JSON.stringify(modulePath)});
        try {
          const result = await gitRun('/unused', ['status']);
          console.log(JSON.stringify({ status: result.status, stdout: result.stdout,
            error: result.error?.message, isError: result.error instanceof Error }));
        } catch (error) { console.log(JSON.stringify({ rejected: String(error) })); }
      `;
      const result = spawnSync(process.execPath, ['-e', script], {
        encoding: 'utf8', env: { ...process.env }, timeout: 10_000,
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toEqual({
        status: null, stdout: '', error: 'stdio setup failed', isError: true,
      });
    });
  }
});
