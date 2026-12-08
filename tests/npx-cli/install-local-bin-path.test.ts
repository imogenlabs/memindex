import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const INSTALL_MODULE = path.resolve(import.meta.dir, '../../src/npx-cli/commands/install.ts');

describe.skipIf(process.platform === 'win32')('install ~/.local/bin PATH spelling recognition', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'install-local-bin-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  function runPathSetup(opts: { pathEnv: string; zshrcContent?: string }): string | null {
    const home = path.join(root, 'home');
    const localBin = path.join(home, '.local', 'bin');
    mkdirSync(localBin, { recursive: true });
    const claudeBin = path.join(localBin, 'claude');
    writeFileSync(claudeBin, '#!/bin/sh\n');
    chmodSync(claudeBin, 0o755);

    const zshrcPath = path.join(home, '.zshrc');
    if (opts.zshrcContent !== undefined) {
      writeFileSync(zshrcPath, opts.zshrcContent, 'utf-8');
    }

    const scriptPath = path.join(root, 'run.mjs');
    writeFileSync(scriptPath, `
      const mod = await import(${JSON.stringify(INSTALL_MODULE)});
      if (typeof mod.applyClaudeCodePathSetupIfNeeded !== 'function') {
        throw new Error('applyClaudeCodePathSetupIfNeeded is not exported');
      }
      mod.applyClaudeCodePathSetupIfNeeded();
    `);

    execFileSync(process.execPath, [scriptPath], {
      env: {
        ...process.env,
        HOME: home,
        SHELL: '/bin/zsh',
        PATH: opts.pathEnv.replaceAll('__HOME__', home),
        MEMINDEX_DATA_DIR: path.join(home, '.memindex'),
      },
      encoding: 'utf-8',
      timeout: 15_000,
    });

    return existsSync(zshrcPath) ? readFileSync(zshrcPath, 'utf-8') : null;
  }

  it('adds an entry when an rc entry only shares the directory prefix', () => {
    const initial = 'export PATH=~/.local/bin-tools:$PATH\n';
    const result = runPathSetup({ pathEnv: '/usr/bin:/bin', zshrcContent: initial });
    expect(result).toContain('export PATH="$HOME/.local/bin:$PATH"');
  });

  it('recognizes a trailing-slash ~/.local/bin/ entry in PATH', () => {
    const result = runPathSetup({ pathEnv: '__HOME__/.local/bin/:/usr/bin:/bin' });
    expect(result).toBeNull();
  });

  it('recognizes ${HOME}/.local/bin already in shell rc', () => {
    const initial = 'export PATH="${HOME}/.local/bin:$PATH"\n';
    const result = runPathSetup({ pathEnv: '/usr/bin:/bin', zshrcContent: initial });
    expect(result).toBe(initial);
  });

  it('recognizes ~/.local/bin already in shell rc', () => {
    const initial = 'export PATH=~/.local/bin:$PATH\n';
    const result = runPathSetup({ pathEnv: '/usr/bin:/bin', zshrcContent: initial });
    expect(result).toBe(initial);
  });
});
