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
import { routeAroundUnservableProvider } from '../../src/services/worker/provider-dispatch.js';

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

  it('attributes fallback routing failures to the captured credential instead of the rotated .env key', () => {
    const savedFallback = process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER;
    const savedGeminiKey = process.env.MEMINDEX_GEMINI_API_KEY;
    process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = 'gemini';
    process.env.MEMINDEX_GEMINI_API_KEY = 'AIzaSyFakeKeyForTest';
    try {
      const startedWith = resolveClaudeCredentialIdentity();
      writeFileSync(envFile, 'ANTHROPIC_API_KEY=sk-ant-key-b\n', 'utf-8');

      const routed = routeAroundUnservableProvider('claude', '429 rate limit', 'rate_limit', undefined, startedWith);
      expect(routed).toBe('gemini');
      expect(getQuotaCooldown('claude')?.credentialKey).toBe(startedWith.key);
    } finally {
      if (savedFallback === undefined) delete process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER;
      else process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = savedFallback;
      if (savedGeminiKey === undefined) delete process.env.MEMINDEX_GEMINI_API_KEY;
      else process.env.MEMINDEX_GEMINI_API_KEY = savedGeminiKey;
    }
  });

  it('preserves an active cooldown for the current credential when a stale credential fails later', () => {
    const savedFallback = process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER;
    const savedGeminiKey = process.env.MEMINDEX_GEMINI_API_KEY;
    process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = 'gemini';
    process.env.MEMINDEX_GEMINI_API_KEY = 'AIzaSyFakeKeyForTest';
    try {
      const oldCred = resolveClaudeCredentialIdentity();
      writeFileSync(envFile, 'ANTHROPIC_API_KEY=sk-ant-key-b\n', 'utf-8');
      const currentCred = resolveClaudeCredentialIdentity();

      recordQuotaExhausted('claude', '429 rate limit on B', 'rate_limit', undefined, undefined, 'api-key', currentCred);
      expect(getQuotaCooldown('claude')?.credentialKey).toBe(currentCred.key);

      const routed = routeAroundUnservableProvider('claude', '429 rate limit on A', 'rate_limit', undefined, oldCred);
      expect(routed).toBe('gemini');
      expect(getQuotaCooldown('claude')?.credentialKey).toBe(currentCred.key);
      expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);
    } finally {
      if (savedFallback === undefined) delete process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER;
      else process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = savedFallback;
      if (savedGeminiKey === undefined) delete process.env.MEMINDEX_GEMINI_API_KEY;
      else process.env.MEMINDEX_GEMINI_API_KEY = savedGeminiKey;
    }
  });
});
