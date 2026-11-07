import { describe, expect, it } from 'bun:test';
import {
  isObserverEnabled,
  isSummaryDisabled,
  parseProviderBySource,
  providerNameFor,
} from '../../src/shared/note-writer-switches.js';

describe('isObserverEnabled', () => {
  it('is on unless the setting says false', () => {
    expect(isObserverEnabled({})).toBe(true);
    expect(isObserverEnabled({ MEMINDEX_OBSERVER_ENABLED: 'true' })).toBe(true);
    expect(isObserverEnabled({ MEMINDEX_OBSERVER_ENABLED: '' })).toBe(true);
    expect(isObserverEnabled({ MEMINDEX_OBSERVER_ENABLED: 'false' })).toBe(false);
    expect(isObserverEnabled({ MEMINDEX_OBSERVER_ENABLED: ' FALSE ' })).toBe(false);
    expect(isObserverEnabled({ MEMINDEX_OBSERVER_ENABLED: '0' })).toBe(false);
  });
});

describe('isSummaryDisabled', () => {
  it('is off unless the setting says true', () => {
    expect(isSummaryDisabled({})).toBe(false);
    expect(isSummaryDisabled({ MEMINDEX_DISABLE_SUMMARY: 'false' })).toBe(false);
    expect(isSummaryDisabled({ MEMINDEX_DISABLE_SUMMARY: 'true' })).toBe(true);
    expect(isSummaryDisabled({ MEMINDEX_DISABLE_SUMMARY: '1' })).toBe(true);
  });
});

describe('parseProviderBySource', () => {
  it('reads an empty value as no overrides', () => {
    expect(parseProviderBySource('')).toEqual({ ok: true, map: {} });
    expect(parseProviderBySource(undefined)).toEqual({ ok: true, map: {} });
  });

  it('reads a JSON object of agent to provider', () => {
    expect(parseProviderBySource('{"codex":"codex","claude":"claude"}'))
      .toEqual({ ok: true, map: { codex: 'codex', claude: 'claude' } });
  });

  it('says plainly what is wrong with a bad value', () => {
    for (const raw of ['codex=codex', '[]', '"codex"', '{"codex":"gpt"}', '{"codex":3}']) {
      const parsed = parseProviderBySource(raw);
      expect(parsed.ok).toBe(false);
      expect(parsed.ok === false && parsed.error).toContain('MEMINDEX_PROVIDER_BY_SOURCE');
    }
  });
});

describe('providerNameFor', () => {
  const settings = {
    MEMINDEX_PROVIDER: 'openrouter',
    MEMINDEX_PROVIDER_BY_SOURCE: '{"codex":"codex","claude":"claude"}',
  };

  it('uses the agent entry when there is one', () => {
    expect(providerNameFor(settings, 'codex')).toBe('codex');
    expect(providerNameFor(settings, 'claude')).toBe('claude');
    expect(providerNameFor(settings, 'Claude Code')).toBe('claude');
  });

  it('falls back to the global provider for other agents and for no agent', () => {
    expect(providerNameFor(settings, 'cursor')).toBe('openrouter');
    expect(providerNameFor(settings)).toBe('openrouter');
    expect(providerNameFor({ MEMINDEX_PROVIDER: '' }, 'codex')).toBe('claude');
  });

  it('ignores an unreadable map instead of breaking capture', () => {
    expect(providerNameFor({ MEMINDEX_PROVIDER: 'gemini', MEMINDEX_PROVIDER_BY_SOURCE: 'nonsense' }, 'codex')).toBe('gemini');
  });
});
