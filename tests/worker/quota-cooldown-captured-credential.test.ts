import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { resolveClaudeCredentialIdentity } from '../../src/shared/EnvManager.js';
import {
  getQuotaCooldown,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
  tryAdmitQuotaProbe,
} from '../../src/shared/quota-cooldown.js';

// A failure belongs to the credential its request started with, not to
// whatever .env holds when the error comes back.
describe('quota cooldown — credential captured at request start', () => {
  let tempDir: string;
  let envFile: string;
  let savedEnvFile: string | undefined;

  beforeEach(() => {
    savedEnvFile = process.env.MEMINDEX_ENV_FILE;
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-quota-captured-'));
    envFile = join(tempDir, '.env');
    writeFileSync(envFile, 'ANTHROPIC_API_KEY=sk-ant-key-a\n', 'utf-8');
    process.env.MEMINDEX_ENV_FILE = envFile;
    resetQuotaCooldownsForTesting();
  });

  afterEach(() => {
    resetQuotaCooldownsForTesting();
    if (savedEnvFile === undefined) delete process.env.MEMINDEX_ENV_FILE;
    else process.env.MEMINDEX_ENV_FILE = savedEnvFile;
    removeTree(tempDir, tmpdir());
  });

  it('does not hold a key swapped in after the request started', () => {
    const startedWith = resolveClaudeCredentialIdentity();
    writeFileSync(envFile, 'ANTHROPIC_API_KEY=sk-ant-key-b\n', 'utf-8');

    recordQuotaExhausted('claude', 'Credit balance is too low', undefined, undefined, undefined, 'api-key', startedWith);

    expect(getQuotaCooldown('claude')?.credentialKey).toBe(startedWith.key);
    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
  });
});
