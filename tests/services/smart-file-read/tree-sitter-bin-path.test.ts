import { afterAll, describe, expect, it, test } from 'bun:test';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { resolveDataDir } from '../../../src/shared/paths.js';
import { treeSitterBinaryName } from '../../../src/services/smart-file-read/tree-sitter-bin-name.js';
import { isTreeSitterCliAvailable } from '../../../src/services/smart-file-read/tree-sitter-bin-path.js';

// The File Read Gate denies a whole-file Read only where smart_outline can
// parse (plan D9). resolveTreeSitterBinPath answers an absolute path when
// tree-sitter-cli's downloaded binary exists, and the bare binary name when it
// does not (package missing, or installed without its binary), which the
// parser then runs from PATH.
//
// tests/preload.ts pins MEMINDEX_DATA_DIR to a per-run temp dir; the fake
// install and PATH directories live under it.
mkdirSync(resolveDataDir(), { recursive: true });
const scratchRoot = mkdtempSync(join(resolveDataDir(), 'tree-sitter-bin-path-'));
const binaryName = treeSitterBinaryName();

// A stand-in for the real CLI: answers --version and exits 0.
function writeRunnableBinary(path: string): void {
  if (process.platform === 'win32') {
    copyFileSync(process.execPath, path);
    return;
  }
  writeFileSync(path, '#!/bin/sh\necho tree-sitter 0.0.0\n');
  chmodSync(path, 0o755);
}

afterAll(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

describe('isTreeSitterCliAvailable', () => {
  it('is true for a resolved absolute path that exists', () => {
    const packageDir = join(scratchRoot, 'node_modules', 'tree-sitter-cli');
    mkdirSync(packageDir, { recursive: true });
    const binaryPath = join(packageDir, binaryName);
    writeRunnableBinary(binaryPath);

    expect(isTreeSitterCliAvailable(binaryPath, '')).toBe(true);
  });

  it('is false for a resolved absolute path that does not exist', () => {
    expect(isTreeSitterCliAvailable(join(scratchRoot, 'missing-package', binaryName), '')).toBe(false);
  });

  it('is false when the package is missing (bare name) and PATH is empty', () => {
    expect(isTreeSitterCliAvailable(binaryName, '')).toBe(false);
  });

  it('is false when no PATH directory holds the bare name', () => {
    const emptyBinDir = join(scratchRoot, 'empty-bin');
    mkdirSync(emptyBinDir, { recursive: true });

    expect(isTreeSitterCliAvailable(binaryName, [emptyBinDir, join(scratchRoot, 'no-such-dir')].join(delimiter))).toBe(false);
  });

  it('is true when a PATH directory holds the bare name', () => {
    const pathBinDir = join(scratchRoot, 'path-bin');
    mkdirSync(pathBinDir, { recursive: true });
    writeRunnableBinary(join(pathBinDir, binaryName));

    expect(isTreeSitterCliAvailable(binaryName, [join(scratchRoot, 'no-such-dir'), pathBinDir].join(delimiter))).toBe(true);
  });

  // Upstream issue 4758 (our bug AMEM-39): a binary that is present but cannot run
  // (glibc older than the one it was built for) still counts as available, so the
  // File Read Gate sends Claude to smart_* tools that can only fail. The check
  // now asks the binary to run.
  test('is false for an existing file that is not a runnable binary', () => {
    const packageDir = join(scratchRoot, 'node_modules', 'broken-tree-sitter-cli');
    mkdirSync(packageDir, { recursive: true });
    const brokenBinary = join(packageDir, binaryName);
    writeFileSync(brokenBinary, 'this is not an executable');
    chmodSync(brokenBinary, 0o755);

    expect(isTreeSitterCliAvailable(brokenBinary, '')).toBe(false);
  });
});
