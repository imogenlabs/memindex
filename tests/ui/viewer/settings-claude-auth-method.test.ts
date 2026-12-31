import { describe, expect, it } from 'bun:test';
import { DEFAULT_SETTINGS } from '../../../src/ui/viewer/constants/settings.js';
import { claudeProviderOptionLabel } from '../../../src/ui/viewer/utils/claude-auth-method.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';

describe('claudeProviderOptionLabel', () => {
  it('labels each auth method the settings validator accepts', () => {
    expect(claudeProviderOptionLabel('subscription')).toBe('Claude (configured for account login)');
    expect(claudeProviderOptionLabel('api-key')).toBe('Claude (configured for an API key)');
    expect(claudeProviderOptionLabel('gateway')).toBe('Claude (configured for a gateway)');
    expect(claudeProviderOptionLabel('cli')).toBe('Claude (configured for Claude Code CLI)');
  });

  it('falls back to the subscription wording for missing and unknown values', () => {
    for (const value of [undefined, '', 'bogus']) {
      expect(claudeProviderOptionLabel(value)).toBe('Claude (configured for account login)');
    }
  });
});

describe('viewer claude auth method defaults', () => {
  it('matches the worker default of subscription', () => {
    const sharedDefaults = SettingsDefaultsManager.getAllDefaults() as Record<string, string>;
    expect(sharedDefaults.MEMINDEX_CLAUDE_AUTH_METHOD).toBe('subscription');
    expect((DEFAULT_SETTINGS as Record<string, string>).MEMINDEX_CLAUDE_AUTH_METHOD).toBe('subscription');
  });
});
