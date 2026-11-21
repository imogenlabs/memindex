import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

let fixture: string | undefined;
afterEach(() => {
  if (fixture) removeTree(fixture, tmpdir());
  fixture = undefined;
});

for (const mode of ['server', 'worker']) {
  test(`disables implicit package installation in the hosted ${mode} process`, () => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-container-launch-'));
    const captured = join(fixture, 'arguments.txt');
    const entrypoint = resolve(import.meta.dir, '../../docker/memindex/entrypoint.sh');
    // Intercept exec before sourcing the real entrypoint. No Bun process,
    // server, or worker is launched; HOME belongs only to this fixture.
    const result = spawnSync('bash', ['-c',
      'exec() { builtin printf "%s\\n" "$@" > "$FIXTURE_ARGV_FILE"; }; source "$1"',
      'container-launch-fixture', entrypoint,
    ], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: fixture,
        FIXTURE_ARGV_FILE: captured,
        MEMINDEX_CONTAINER_MODE: mode,
        MEMINDEX_CREDENTIALS_FILE: '',
      },
    });
    expect(result.status).toBe(0);
    expect(readFileSync(captured, 'utf8').trim().split('\n')).toEqual([
      'bun', '--no-install', '/opt/memindex/scripts/server-service.cjs',
      ...(mode === 'server' ? ['--daemon'] : ['worker', 'start']),
    ]);
  });
}
