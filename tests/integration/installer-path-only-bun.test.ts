import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

describe.skipIf(process.platform === 'win32')('installer PATH-only Bun discovery on POSIX', () => {
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'memindex-path-bun-'));
  });

  afterEach(() => {
    removeTree(scratch, tmpdir());
  });

  test('bakes the real runtime behind a PATH-only bun shim when no common path matches', () => {
    const shimDir = join(scratch, 'shims');
    mkdirSync(shimDir);
    writeFileSync(join(shimDir, 'bun'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });

    const installPathsModule = join(import.meta.dir, '..', '..', 'src', 'services', 'integrations', 'install-paths.ts');
    const childEnv: NodeJS.ProcessEnv = { HOME: join(scratch, 'home'), PATH: `${shimDir}:/usr/bin:/bin` };
    const result = spawnSync(process.execPath, [
      '-e',
      `const { getBunAbsolutePath } = await import(${JSON.stringify(installPathsModule)}); process.stdout.write(getBunAbsolutePath([]));`,
    ], { env: childEnv, encoding: 'utf-8' });

    expect(result.stderr).toBe('');
    expect(result.stdout).toBe(realpathSync(process.execPath));
  });
});
