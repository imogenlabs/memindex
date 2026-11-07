import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { localCheckoutPathProblem, requestPathProblem } from '../../src/shared/local-checkout-path.js';

describe('a cwd taken from a request must be a local folder', () => {
  it('accepts an existing absolute folder', () => {
    const folder = mkdtempSync(join(tmpdir(), 'local-checkout-'));
    try {
      expect(localCheckoutPathProblem(folder)).toBeNull();
      const file = join(folder, 'file.txt');
      writeFileSync(file, 'x');
      expect(localCheckoutPathProblem(file)).toBe('cwd must be a folder that exists');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('refuses UNC shares and device paths on Windows before touching the disk', () => {
    for (const cwd of ['\\\\attacker.example\\share', '//attacker.example/share', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', '\\??\\C:\\x']) {
      expect(localCheckoutPathProblem(cwd, 'win32')).toBe('cwd must be a local folder, not a network share or device path');
    }
  });

  it('refuses relative, drive-relative and root-relative paths', () => {
    expect(localCheckoutPathProblem('relative/path')).toBe('cwd must be an absolute path');
    for (const cwd of ['C:relative', '\\rooted', 'relative']) {
      expect(localCheckoutPathProblem(cwd, 'win32')).toBe('cwd must be an absolute path');
    }
  });

  it('refuses a NUL character and a folder that does not exist', () => {
    expect(localCheckoutPathProblem('/tmp/a\0b')).toBe('cwd must not contain a NUL character');
    expect(localCheckoutPathProblem(join(tmpdir(), 'no-such-folder-for-a-checkout'))).toBe('cwd must be a folder that exists');
  });

  it('lets context requests name a folder this worker cannot see, as a worker in a container does', () => {
    expect(requestPathProblem(join(tmpdir(), 'no-such-folder-for-a-checkout'))).toBeNull();
    expect(requestPathProblem('\\\\attacker.example\\share', 'win32')).toBe('cwd must be a local folder, not a network share or device path');
  });
});
