import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { isExecutableFile } from '../src/services/smart-file-read/tree-sitter-bin-path.js';
import { removeTree } from '../src/shared/safe-remove.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

describe('isExecutableFile on Windows', () => {
  it('returns false when the file does not exist on win32 and true when it exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ts-exec-win-'));
    dirs.push(dir);
    const missing = join(dir, 'missing.exe');
    const present = join(dir, 'tree-sitter.exe');
    writeFileSync(present, 'binary', 'utf-8');

    expect((isExecutableFile as (p: string, platform?: NodeJS.Platform) => boolean)(missing, 'win32')).toBe(false);
    expect((isExecutableFile as (p: string, platform?: NodeJS.Platform) => boolean)(present, 'win32')).toBe(true);
  });
});
