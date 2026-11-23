import { expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

it('a normal plugin lockfile build cannot resolve newer packages from dependency ranges', () => {
  const root = mkdtempSync(join(tmpdir(), 'memindex-frozen-build-'));
  try {
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'plugin'));
    mkdirSync(join(root, 'bin'));
    copyFileSync('scripts/gen-plugin-lockfile.cjs', join(root, 'scripts/gen-plugin-lockfile.cjs'));
    writeFileSync(join(root, 'plugin/package.json'), '{}');
    writeFileSync(join(root, 'plugin/bun.lock'), '{}');
    const recorded = join(root, 'bun-args');
    const fakeBun = join(root, 'fake-bun.cjs');
    writeFileSync(fakeBun, `
      const args = process.argv.slice(2);
      if (args[0] === '--version') console.log('1.4.4');
      else require('fs').writeFileSync(process.env.FROZEN_BUILD_ARGS, args.join('\\n'));
    `);
    writeFileSync(join(root, 'bin/bun'), `#!/bin/sh\nexec "${process.execPath}" "${fakeBun}" "$@"\n`);
    writeFileSync(join(root, 'bin/bun.cmd'), `@echo off\r\n"${process.execPath}" "${fakeBun}" %*\r\n`);
    chmodSync(join(root, 'bin/bun'), 0o755);
    const env = { ...process.env, PATH: join(root, 'bin') + delimiter + process.env.PATH, FROZEN_BUILD_ARGS: recorded };
    delete env.CI;
    const result = spawnSync(process.execPath, [join(root, 'scripts/gen-plugin-lockfile.cjs')], { env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(recorded, 'utf8').trim().split('\n')).toEqual(['install', '--ignore-scripts', '--frozen-lockfile']);
  } finally { removeTree(root, tmpdir()); }
});
