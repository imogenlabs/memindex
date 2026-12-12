import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildIsolatedEnv, loadMemIndexEnv, resolveClaudeCredentialIdentity } from '../../src/shared/EnvManager.js';
import { removeTree } from '../../src/shared/safe-remove.js';

// A request's environment and the identity its quota failures are recorded
// under come from one read of ~/.memindex/.env, so a key changed in between
// cannot make them name different credentials.

const KEY_A = 'sk-ant-api03-' + 'a'.repeat(40);
const KEY_B = 'sk-ant-api03-' + 'b'.repeat(40);
const saved = process.env.MEMINDEX_ENV_FILE;
const dirs: string[] = [];

afterEach(() => {
  if (saved === undefined) delete process.env.MEMINDEX_ENV_FILE; else process.env.MEMINDEX_ENV_FILE = saved;
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

describe('one .env snapshot for the request and its credential identity', () => {
  it('keeps both on the key the request started with when .env changes in between', () => {
    const dir = mkdtempSync(join(tmpdir(), 'env-snapshot-'));
    dirs.push(dir);
    const envFile = join(dir, '.env');
    process.env.MEMINDEX_ENV_FILE = envFile;
    writeFileSync(envFile, `ANTHROPIC_API_KEY=${KEY_A}\n`);

    const snapshot = loadMemIndexEnv();
    writeFileSync(envFile, `ANTHROPIC_API_KEY=${KEY_B}\n`);

    const fromSnapshot = resolveClaudeCredentialIdentity(snapshot);
    expect(buildIsolatedEnv(true, snapshot).ANTHROPIC_API_KEY).toBe(KEY_A);
    expect(fromSnapshot.key).toBe(resolveClaudeCredentialIdentity({ ANTHROPIC_API_KEY: KEY_A }).key);
    expect(fromSnapshot.key).not.toBe(resolveClaudeCredentialIdentity().key);
    expect(buildIsolatedEnv(true).ANTHROPIC_API_KEY).toBe(KEY_B);
  });
});
