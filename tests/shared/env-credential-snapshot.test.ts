import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildIsolatedEnv, loadMemIndexEnv, resolveClaudeCredentialIdentity } from '../../src/shared/EnvManager.js';
import { readEnvOAuthToken } from '../../src/shared/oauth-token.js';
import { removeTree } from '../../src/shared/safe-remove.js';

// A request's environment and the identity its quota failures are recorded
// under come from one read of ~/.memindex/.env, so a key changed in between
// cannot make them name different credentials.

const KEY_A = 'sk-ant-api03-' + 'a'.repeat(40);
const KEY_B = 'sk-ant-api03-' + 'b'.repeat(40);
const saved = process.env.MEMINDEX_ENV_FILE;
const savedToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;
const dirs: string[] = [];

afterEach(() => {
  if (saved === undefined) delete process.env.MEMINDEX_ENV_FILE; else process.env.MEMINDEX_ENV_FILE = saved;
  if (savedToken === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN; else process.env.CLAUDE_CODE_OAUTH_TOKEN = savedToken;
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

  it('takes the .env login token from the same snapshot when .env rotates during login selection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'env-snapshot-oauth-'));
    dirs.push(dir);
    const envFile = join(dir, '.env');
    process.env.MEMINDEX_ENV_FILE = envFile;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    writeFileSync(envFile, 'CLAUDE_CODE_OAUTH_TOKEN=token-a\n');

    const snapshot = loadMemIndexEnv();
    writeFileSync(envFile, 'CLAUDE_CODE_OAUTH_TOKEN=token-b\n');

    const fromSnapshot = readEnvOAuthToken(snapshot);
    expect(fromSnapshot.kind === 'present' && fromSnapshot.token).toBe('token-a');
    expect(resolveClaudeCredentialIdentity(snapshot).key)
      .toBe(resolveClaudeCredentialIdentity({ CLAUDE_CODE_OAUTH_TOKEN: 'token-a' }).key);
    const fresh = readEnvOAuthToken();
    expect(fresh.kind === 'present' && fresh.token).toBe('token-b');
  });

  it('ignores an unused .env CLAUDE_CODE_OAUTH_TOKEN when a valid stored login takes precedence', () => {
    const storedResult = {
      kind: 'present' as const,
      token: 'stored-oauth-token',
      source: 'credentials-file' as const,
      expiresAt: Date.now() + 3_600_000,
    };
    const withTokenA = resolveClaudeCredentialIdentity({ CLAUDE_CODE_OAUTH_TOKEN: 'unused-env-a' }, { oauthResult: storedResult });
    const withTokenB = resolveClaudeCredentialIdentity({ CLAUDE_CODE_OAUTH_TOKEN: 'unused-env-b' }, { oauthResult: storedResult });
    const withoutToken = resolveClaudeCredentialIdentity({}, { oauthResult: storedResult });

    expect(withTokenA.key).toBe('subscription');
    expect(withTokenB.key).toBe('subscription');
    expect(withoutToken.key).toBe('subscription');
  });
});
