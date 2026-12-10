import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { findLastJsonlEntryBackward } from '../../src/shared/transcript-parser.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

describe('parseJsonlLinesBackward skips non-object JSONL values', () => {
  it('does not pass null, primitive, or array lines to pick callbacks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jsonl-non-obj-'));
    dirs.push(dir);
    const file = join(dir, 'transcript.jsonl');
    writeFileSync(file, [
      JSON.stringify({ type: 'assistant', ok: true }),
      'null',
      '42',
      '"hello"',
      '[1, 2, 3]',
    ].join('\n'), 'utf-8');

    const seen: unknown[] = [];
    const found = findLastJsonlEntryBackward(file, (entry) => {
      seen.push(entry);
      return entry.ok ? entry : undefined;
    });

    expect(found).toEqual({ type: 'assistant', ok: true });
    expect(seen).toEqual([{ type: 'assistant', ok: true }]);
  });
});
