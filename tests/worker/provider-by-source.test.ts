import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  getSelectedProvider,
  resetQuotaFallbackStateForTesting,
  selectProviderForGenerator,
} from '../../src/services/worker/provider-dispatch.js';
import { resetQuotaCooldownsForTesting } from '../../src/shared/quota-cooldown.js';

const ENV_KEYS = [
  'MEMINDEX_PROVIDER',
  'MEMINDEX_PROVIDER_BY_SOURCE',
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_GEMINI_API_KEY',
  'MEMINDEX_QUOTA_FALLBACK_PROVIDER',
] as const;

describe('per-agent note writer (MEMINDEX_PROVIDER_BY_SOURCE)', () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {};
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    resetQuotaCooldownsForTesting();
    resetQuotaFallbackStateForTesting();
    process.env.MEMINDEX_PROVIDER = 'openrouter';
    process.env.MEMINDEX_OPENROUTER_BASE_URL = '';
    process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-test-key';
    process.env.MEMINDEX_GEMINI_API_KEY = 'gemini-test-key';
    process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = 'off';
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetQuotaCooldownsForTesting();
    resetQuotaFallbackStateForTesting();
  });

  it('routes each agent to its own provider', () => {
    process.env.MEMINDEX_PROVIDER_BY_SOURCE = '{"codex":"codex","cursor":"gemini"}';
    expect(selectProviderForGenerator('codex')).toEqual({ provider: 'codex' });
    expect(selectProviderForGenerator('cursor')).toEqual({ provider: 'gemini' });
    expect(getSelectedProvider('codex')).toBe('codex');
    expect(getSelectedProvider('cursor')).toBe('gemini');
  });

  it('keeps the global provider for agents that are not listed', () => {
    process.env.MEMINDEX_PROVIDER_BY_SOURCE = '{"codex":"codex"}';
    expect(selectProviderForGenerator('claude')).toEqual({ provider: 'openrouter' });
    expect(selectProviderForGenerator()).toEqual({ provider: 'openrouter' });
  });

  it('does nothing when the map is empty', () => {
    expect(selectProviderForGenerator('codex')).toEqual({ provider: 'openrouter' });
  });

  it('falls back to claude when the mapped provider has no key', () => {
    process.env.MEMINDEX_PROVIDER_BY_SOURCE = '{"cursor":"gemini"}';
    process.env.MEMINDEX_GEMINI_API_KEY = '';
    expect(selectProviderForGenerator('cursor').provider).toBe('claude');
  });
});
