import { describe, it, expect, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { LATEST_SCHEMA_VERSION, openGuardedSqliteDatabase } from '../../src/services/sqlite/connection.js';

const HOLD_MS = 1500;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function holdExclusiveLock(dbPath: string): Promise<Bun.Subprocess> {
  const holder = Bun.spawn([
    process.execPath,
    '-e',
    `const { Database } = require('bun:sqlite');
     const db = new Database(${JSON.stringify(dbPath)});
     db.run('BEGIN EXCLUSIVE');
     db.run('PRAGMA user_version = ${LATEST_SCHEMA_VERSION}');
     console.log('LOCKED');
     setTimeout(() => { db.run('COMMIT'); db.close(); }, ${HOLD_MS});`,
  ], { stdout: 'pipe' });
  const reader = holder.stdout.getReader();
  let output = '';
  while (!output.includes('LOCKED')) {
    const { value, done } = await reader.read();
    if (done) throw new Error('lock holder exited before locking');
    output += new TextDecoder().decode(value);
  }
  return holder;
}

describe('writer-stamp check waits for a concurrent opener', () => {
  it('waits out a held lock instead of failing with "database is locked"', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'memindex-busy-'));
    dirs.push(dir);
    const dbPath = path.join(dir, 'memindex.db');
    const seed = new Database(dbPath);
    seed.run('PRAGMA journal_mode = DELETE');
    seed.run('CREATE TABLE seed (x)');
    seed.close();

    const holder = await holdExclusiveLock(dbPath);
    let opened: Database | null = null;
    expect(() => { opened = openGuardedSqliteDatabase(dbPath); }).not.toThrow();
    opened!.close();
    await holder.exited;
  });
});
