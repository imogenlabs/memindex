import { describe, expect, it } from 'bun:test';
import {
  buildAnthropicMaxLocalSettings,
  buildHostObserverSettings,
  buildPersonalOpenRouterSettings,
  resolveHostObserverPort,
} from '../../src/npx-cli/provider-settings.js';

describe('installer provider settings', () => {
  describe('host observer helpers', () => {
    const observerOn = (...ports: number[]) =>
      (port: number) => (ports.includes(port) ? 'observer' : 'free' as const);

    it('moves the host observer off the default worker port when needed', () => {
      expect(resolveHostObserverPort('38777', {} as NodeJS.ProcessEnv, observerOn(38778))).toBe('38778');
      expect(resolveHostObserverPort('38742', {} as NodeJS.ProcessEnv, observerOn(38777, 38778))).toBe('38777');
      expect(resolveHostObserverPort('38777', { MEMINDEX_HOST_OBSERVER_PORT: '39999' } as NodeJS.ProcessEnv, observerOn(39999))).toBe('39999');
    });

    it('builds an openrouter-compatible host observer configuration', () => {
      expect(buildHostObserverSettings('grok-bot', {
        MEMINDEX_WORKER_PORT: '38777',
      }, {} as NodeJS.ProcessEnv, observerOn(38778))).toEqual({
        MEMINDEX_PROVIDER: 'openrouter',
        MEMINDEX_OPENROUTER_BASE_URL: 'http://127.0.0.1:38778/v1',
        MEMINDEX_OPENROUTER_MODEL: 'grok-bot',
        MEMINDEX_OPENROUTER_API_KEY: 'host-observer-local',
      });
    });
  });

  describe('buildAnthropicMaxLocalSettings', () => {
    it('selects the Claude subscription without touching OpenRouter settings', () => {
      expect(buildAnthropicMaxLocalSettings()).toEqual({
    it('turns off old cloud sync and parks a retired-service key instead of deleting it', () => {
      expect(buildAnthropicMaxLocalSettings({
        ...retiredSetup,
        MEMINDEX_CLOUD_SYNC_TOKEN: 'sync-secret',
        MEMINDEX_CLOUD_SYNC_USER_ID: 'user-id',
        MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://hub.example.invalid',
        MEMINDEX_CLOUD_SYNC_DEVICE_ID: 'device-id',
        MEMINDEX_CLOUD_SYNC_DEVICE_NAME: 'old-device',
      })).toEqual({
        MEMINDEX_PROVIDER: 'claude',
        MEMINDEX_CLAUDE_AUTH_METHOD: 'subscription',
        MEMINDEX_CLOUD_SYNC_TOKEN: '',
        MEMINDEX_CLOUD_SYNC_USER_ID: '',
        MEMINDEX_CLOUD_SYNC_HUB_URL: '',
        MEMINDEX_CLOUD_SYNC_DEVICE_ID: '',
        MEMINDEX_CLOUD_SYNC_DEVICE_NAME: '',
      });
      expect(updates.MEMINDEX_CLOUD_SYNC_TOKEN).toBe('');
    });
  });

  describe('buildPersonalOpenRouterSettings', () => {
    it('trims the key and resets the endpoint and model', () => {
      expect(buildPersonalOpenRouterSettings('  sk-or-personal  ', 'openrouter/default-model')).toEqual({
        MEMINDEX_PROVIDER: 'openrouter',
        MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal',
        MEMINDEX_OPENROUTER_BASE_URL: '',
        MEMINDEX_OPENROUTER_MODEL: 'openrouter/default-model',
      });
    });
  });
});
