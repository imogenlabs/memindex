import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readSourceFile, MAX_SOURCE_BYTES } from '../../../src/services/smart-file-read/read-source.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

const root = mkdtempSync(join(tmpdir(), 'memindex-source-limit-'));
afterAll(() => removeTree(root, tmpdir()));

describe('bounded smart source reads', () => {
  it('rejects a file one byte over the parser limit', async () => {
    const file = join(root, 'large.ts');
    writeFileSync(file, 'x'.repeat(MAX_SOURCE_BYTES + 1));
    await expect(readSourceFile(file)).rejects.toThrow('Source file exceeds 512 KiB; read it directly instead.');
  });

  it('accepts the boundary and measures UTF-8 bytes, not characters', async () => {
    const file = join(root, 'boundary.ts');
    const content = 'é'.repeat(MAX_SOURCE_BYTES / 2);
    writeFileSync(file, content);
    expect(await readSourceFile(file)).toBe(content);
    writeFileSync(file, `${content}é`);
    await expect(readSourceFile(file)).rejects.toThrow('Source file exceeds 512 KiB');
  });

  it('retains ordinary source and empty files', async () => {
    const file = join(root, 'ordinary.ts');
    writeFileSync(file, 'function f() { return "✓"; }\n');
    expect(await readSourceFile(file)).toBe('function f() { return "✓"; }\n');
    writeFileSync(file, '');
    expect(await readSourceFile(file)).toBe('');
  });
});
