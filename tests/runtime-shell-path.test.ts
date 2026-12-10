import { expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { removeTree } from '../src/shared/safe-remove.js';
import * as runtime from '../src/npx-cli/install/setup-runtime.js';

it.skipIf(process.platform === 'win32')('makes installed runtimes available to new shells once and respects uv opt-outs', () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-shell-'));
  try {
    const env = { HOME: root, USERPROFILE: root, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' };
    const configure = (runtime as any).configureRuntimeShellPath;
    const bin = join(root, 'runtime bin');
    mkdirSync(bin);
    configure('bun', join(bin, 'bun'), env);
    configure('bun', join(bin, 'bun'), env);
    const rc = readFileSync(join(root, '.zshrc'), 'utf8');
    expect(rc.split('\n').filter(line => line.includes('export PATH='))).toHaveLength(1);
    expect(rc).toContain(bin);
    // Load the written profile in a real zsh where one is installed (Linux CI images have none).
    if (existsSync('/bin/zsh')) {
      const { spawnSync } = require('node:child_process');
      const child = spawnSync('/bin/zsh', ['-c', 'source "$HOME/.zshrc"; print -r -- "$PATH"'], { env, encoding: 'utf8' });
      expect(child.status).toBe(0);
      expect(child.stdout.trim().split(':')).toContain(bin);
    }
    const otherHome = join(root, 'optout');
    mkdirSync(otherHome);
    configure('uv', join(bin, 'uv'), { ...env, HOME: otherHome, UV_NO_MODIFY_PATH: '1' });
    expect(existsSync(join(otherHome, '.zshrc'))).toBe(false);
    configure('uv', join(bin, 'uv'), { ...env, HOME: otherHome, UV_UNMANAGED_INSTALL: bin });
    expect(existsSync(join(otherHome, '.zshrc'))).toBe(false);
  } finally { removeTree(root, tmpdir()); }
});

it.skipIf(process.platform === 'win32')('keeps an equivalent HOME entry already in the shell profile', () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-existing-path-'));
  try {
    const rc = 'export PATH="$HOME/.bun/bin:$PATH"\n';
    writeFileSync(join(root, '.zshrc'), rc);
    (runtime as any).configureRuntimeShellPath('bun', join(root, '.bun/bin/bun'), { HOME: root, SHELL: '/bin/zsh', PATH: '/usr/bin' });
    expect(readFileSync(join(root, '.zshrc'), 'utf8')).toBe(rc);
  } finally { removeTree(root, tmpdir()); }
});

it.skipIf(process.platform !== 'darwin')('uses an existing Bash login file instead of creating one that hides it', () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-bash-login-'));
  try {
    writeFileSync(join(root, '.profile'), 'export EDITOR=vi\n');
    (runtime as any).configureRuntimeShellPath('bun', join(root, 'tools', 'bin', 'bun'), { HOME: root, SHELL: '/bin/bash', PATH: '/usr/bin' });
    expect(existsSync(join(root, '.bash_profile'))).toBe(false);
    expect(readFileSync(join(root, '.profile'), 'utf8')).toContain(join(root, 'tools', 'bin'));
  } finally { removeTree(root, tmpdir()); }
});
