import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { buildShellCommand } from '../../src/build/hook-shell-template.js';

// Issue #4121: the PATH prelude every Claude Code hook starts with forked ls,
// sed, sort and tail to find the newest nvm node, even when nvm is not
// installed. On Windows that is ~3.5s of process start-up per tool call.

const command = buildShellCommand({
  host: 'claude-code',
  requireFile: 'bun-runner.js',
  trailingCommand: ['node', 'x'],
  notFoundMessage: 'missing',
  failOpen: true,
});
const prelude = command.slice(0, command.indexOf('_C='));

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

function runPrelude(withNvm: string[]) {
  dir = mkdtempSync(join(tmpdir(), 'hook-path-prelude-'));
  const home = join(dir, 'home');
  const shims = join(dir, 'shims');
  const log = join(dir, 'forks.log');
  mkdirSync(home);
  mkdirSync(shims);
  for (const version of withNvm) mkdirSync(join(home, '.nvm', 'versions', 'node', version, 'bin'), { recursive: true });
  for (const tool of ['ls', 'sed', 'sort', 'tail']) {
    const real = ['/bin', '/usr/bin'].map((d) => join(d, tool)).find(existsSync) as string;
    writeFileSync(join(shims, tool), `#!/bin/sh\necho ${tool} >> ${JSON.stringify(log)}\nexec ${real} "$@"\n`);
    chmodSync(join(shims, tool), 0o755);
  }
  const result = spawnSync('/bin/sh', ['-c', `${prelude} printf %s "$PATH"`], {
    env: { HOME: home, PATH: `${shims}:/usr/bin:/bin` },
    encoding: 'utf8',
    timeout: 10000,
  });
  return { path: result.stdout, forks: existsSync(log) ? readFileSync(log, 'utf8').trim() : '' };
}

describe('Claude Code hook PATH prelude (#4121)', () => {
  test('forks nothing when nvm is not installed', () => {
    expect(runPrelude([]).forks).toBe('');
  });

  test('puts the newest nvm node first when nvm is installed', () => {
    const { path, forks } = runPrelude(['v18.2.0', 'v20.10.1', 'v9.0.0']);
    expect(path.split(':')[0]).toEndWith('/.nvm/versions/node/v20.10.1/bin');
    expect(forks).not.toBe('');
  });

  test('still prepends the usual tool directories', () => {
    expect(runPrelude([]).path).toContain('/.local/bin:/usr/local/bin:/opt/homebrew/bin:');
  });
});
