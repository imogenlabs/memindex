import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { saveMemIndexEnv, serializeEnvFile } from '../../src/shared/EnvManager.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('env serialization preserves parser-safe apostrophes, quotes and literal escapes', () => {
  for (const value of [String.raw`abc'"def`, String.raw`abc'\ndef`]) {
    expect(parseEnv(serializeEnvFile({ VALUE: value })).VALUE).toBe(value);
  }
});

test('an unrepresentable env value rejects saving before the existing file is overwritten', () => {
  const directory = mkdtempSync(join(tmpdir(), 'env-roundtrip-'));
  const beforeDir = process.env.MEMINDEX_DATA_DIR;
  const beforeFile = process.env.MEMINDEX_ENV_FILE;
  const file = join(directory, '.env');
  process.env.MEMINDEX_DATA_DIR = directory;
  process.env.MEMINDEX_ENV_FILE = file;
  writeFileSync(file, 'OPENAI_COMPAT_API_KEY=existing\n');
  try {
    expect(() => saveMemIndexEnv({ OPENAI_COMPAT_API_KEY: ` '"value` })).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('OPENAI_COMPAT_API_KEY=existing\n');
  } finally {
    if (beforeDir === undefined) delete process.env.MEMINDEX_DATA_DIR; else process.env.MEMINDEX_DATA_DIR = beforeDir;
    if (beforeFile === undefined) delete process.env.MEMINDEX_ENV_FILE; else process.env.MEMINDEX_ENV_FILE = beforeFile;
    removeTree(directory, tmpdir());
  }
});
