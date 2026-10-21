import { describe, it, expect } from 'bun:test';
import { resolveTreeSitterBinPath } from '../../../src/services/smart-file-read/parser.js';

describe('Windows #3644 - tree-sitter binary resolution', () => {
  it('resolves a tree-sitter.exe path on win32', () => {
    const binPath = resolveTreeSitterBinPath('win32');
    expect(binPath.toLowerCase().endsWith('tree-sitter.exe')).toBe(true);
  });

  it('never resolves a .exe path on POSIX platforms', () => {
    const linuxPath = resolveTreeSitterBinPath('linux');
    const darwinPath = resolveTreeSitterBinPath('darwin');
    expect(linuxPath.toLowerCase().endsWith('.exe')).toBe(false);
    expect(darwinPath.toLowerCase().endsWith('.exe')).toBe(false);
    expect(linuxPath.endsWith('tree-sitter')).toBe(true);
    expect(darwinPath.endsWith('tree-sitter')).toBe(true);
  });
});
