import { describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

describe('keychain fallback fixture identity isolation', () => {
  it('still exercises OS-account fallback when the OS username requires sanitization', () => {
    const dir = mkdtempSync(join(tmpdir(), 'keychain-fixture-identity-'));
    try {
      const preload = join(dir, 'os-identity.ts');
      writeFileSync(preload, `import { mock } from 'bun:test';
import * as os from 'node:os';
const actual = { ...os };
mock.module('os', () => ({ ...actual, userInfo: () => ({ ...actual.userInfo(), username: 'profile user@example.com' }) }));
`);
      const child = Bun.spawnSync([
        process.execPath, 'test', '--preload', preload,
        resolve('tests/shared/oauth-keychain-fallback.test.ts'),
        '--test-name-pattern', 'checks \\$USER before the OS username',
      ], { cwd: process.cwd(), env: process.env, stdout: 'pipe', stderr: 'pipe' });
      const output = Buffer.from(child.stderr).toString();
      expect(output).toContain('1 pass');
      expect(child.exitCode).toBe(0);
    } finally { removeTree(dir, tmpdir()); }
  });
});
