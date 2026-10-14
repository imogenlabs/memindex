// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import {
  buildAnthropicMaxLocalSettings,
  buildHostObserverSettings,
  buildNonInteractiveOpenRouterSettings,
  buildPersonalOpenRouterSettings,
  resolveHostObserverPort,
} from '../../src/npx-cli/provider-settings.js';

// A setup left behind by upstream's hosted memory service: its domain as the
// endpoint and its account key in the OpenRouter slot.
const retiredSetup = {
  MEMINDEX_OPENROUTER_API_KEY: 'cm_pro_configured',
  MEMINDEX_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
  MEMINDEX_OPENROUTER_MODEL: 'configured-observer',
};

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
        MEMINDEX_PRO_MEMORY_KEY: 'cm_pro_configured',
        MEMINDEX_PRO_MEMORY_BASE_URL: 'https://cmem.ai/api/inference/v1',
        MEMINDEX_PRO_MEMORY_MODEL: 'configured-observer',
        MEMINDEX_OPENROUTER_API_KEY: '',
        MEMINDEX_OPENROUTER_BASE_URL: '',
        MEMINDEX_OPENROUTER_MODEL: '',
      });
    });

    it('does not erase an unrelated personal OpenRouter key', () => {
      const updates = buildAnthropicMaxLocalSettings({
        MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal',
        MEMINDEX_OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
        MEMINDEX_OPENROUTER_MODEL: 'personal-model',
      });

      expect(updates).not.toHaveProperty('MEMINDEX_OPENROUTER_API_KEY');
      expect(updates).not.toHaveProperty('MEMINDEX_OPENROUTER_BASE_URL');
      expect(updates).not.toHaveProperty('MEMINDEX_OPENROUTER_MODEL');
      expect(updates.MEMINDEX_CLOUD_SYNC_TOKEN).toBe('');
    });
  });

  describe('buildPersonalOpenRouterSettings', () => {
    it('resets the retired endpoint and model and parks the only retired key', () => {
      const updates = buildPersonalOpenRouterSettings(
        '  sk-or-personal  ',
        retiredSetup,
        'openrouter/default-model',
      );

      expect(updates).toEqual({
        MEMINDEX_PROVIDER: 'openrouter',
        MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal',
        MEMINDEX_OPENROUTER_BASE_URL: '',
        MEMINDEX_OPENROUTER_MODEL: 'openrouter/default-model',
        MEMINDEX_PRO_MEMORY_KEY: 'cm_pro_configured',
        MEMINDEX_PRO_MEMORY_BASE_URL: 'https://cmem.ai/api/inference/v1',
        MEMINDEX_PRO_MEMORY_MODEL: 'configured-observer',
      });
      expect(Object.values(updates).filter(value => value === 'cm_pro_configured')).toHaveLength(1);
      expect(Object.values(updates).filter(value => value === 'sk-or-personal')).toHaveLength(1);
    });

    it('parks nothing for a personal key on a look-alike domain', () => {
      const updates = buildPersonalOpenRouterSettings(
        'sk-or-replacement',
        {
          MEMINDEX_OPENROUTER_API_KEY: 'sk-or-existing',
          MEMINDEX_OPENROUTER_BASE_URL: 'https://cmem.ai.evil.example/api/inference/v1',
          MEMINDEX_OPENROUTER_MODEL: 'evil-model',
        },
        'openrouter/default-model',
      );

      expect(updates.MEMINDEX_OPENROUTER_BASE_URL).toBe('');
      expect(updates.MEMINDEX_OPENROUTER_MODEL).toBe('openrouter/default-model');
      expect(updates).not.toHaveProperty('MEMINDEX_PRO_MEMORY_KEY');
    });
  });

  describe('buildNonInteractiveOpenRouterSettings', () => {
    it('parks a retired key and resets its endpoint before a personal env key can be used', () => {
      expect(buildNonInteractiveOpenRouterSettings(retiredSetup, 'openrouter/default-model')).toEqual({
        MEMINDEX_PROVIDER: 'openrouter',
        MEMINDEX_OPENROUTER_API_KEY: '',
        MEMINDEX_OPENROUTER_BASE_URL: '',
        MEMINDEX_OPENROUTER_MODEL: 'openrouter/default-model',
        MEMINDEX_PRO_MEMORY_KEY: 'cm_pro_configured',
        MEMINDEX_PRO_MEMORY_BASE_URL: 'https://cmem.ai/api/inference/v1',
        MEMINDEX_PRO_MEMORY_MODEL: 'configured-observer',
      });
    });

    it('leaves personal and custom OpenRouter configuration untouched', () => {
      expect(buildNonInteractiveOpenRouterSettings({
        MEMINDEX_OPENROUTER_API_KEY: 'sk-or-existing',
        MEMINDEX_OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
        MEMINDEX_OPENROUTER_MODEL: 'existing-model',
      }, 'openrouter/default-model')).toEqual({
        MEMINDEX_PROVIDER: 'openrouter',
      });
    });
  });
});
