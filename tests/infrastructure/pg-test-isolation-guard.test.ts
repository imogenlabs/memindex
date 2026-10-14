import { describe, it, expect } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// AMEM-21: a pool that sets search_path from a fire-and-forget 'connect'
// listener lets a query run on a fresh connection before the SET lands, and a
// connection reused across tests can carry an earlier test's dropped schema.
// Tests pin their schema with createIsolatedSchema + poolForSchema instead
// (tests/sdk/pg-isolation.ts). This fails if the old pattern comes back.

const testsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const thisFile = fileURLToPath(import.meta.url);

function testSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (name === 'node_modules') return [];
    if (statSync(full).isDirectory()) return testSourceFiles(full);
    return /\.(ts|tsx|mjs|js)$/.test(name) ? [full] : [];
  });
}

function codeLines(source: string): string[] {
  return source.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
}

export function findSearchPathConnectHooks(source: string): boolean {
  const code = codeLines(source).join('\n');
  return /\.on\(\s*['"`]connect['"`]/.test(code) && /search_path/i.test(code);
}

describe('Postgres test isolation guard (AMEM-21)', () => {
  it('flags the old pattern', () => {
    const old = "pool.on('connect', (c) => { c.query(`SET search_path TO x`); });";
    expect(findSearchPathConnectHooks(old)).toBe(true);
    expect(findSearchPathConnectHooks("// pool.on('connect') with SET search_path was removed")).toBe(false);
    expect(findSearchPathConnectHooks('const pool = poolForSchema(url, schema);')).toBe(false);
  });

  it('finds no test file that sets search_path from a pool connect listener', () => {
    const files = testSourceFiles(testsDir);
    expect(files.length).toBeGreaterThan(50);
    const offenders = files
      .filter((file) => file !== thisFile)
      .filter((file) => findSearchPathConnectHooks(readFileSync(file, 'utf-8')))
      .map((file) => path.relative(testsDir, file));
    expect(offenders).toEqual([]);
  });
});
