// SPDX-License-Identifier: Apache-2.0
//
// AMEM-25: upstream's hosted memory service is not part of MemIndex. The one
// module that still knows what its leftovers look like must recognise them
// exactly (and nothing that merely looks similar), and no other source file may
// name the service's domain or start a request to it.

import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import {
  hasRetiredHostedSettings,
  isRetiredHostedKey,
  isRetiredHostedModel,
  isRetiredHostedUrl,
  keysForEndpoint,
  parkRetiredHostedCredentials,
  retiredHostedSetupIsSelected,
} from '../../src/shared/retired-hosted-memory.js';

const srcRoot = join(import.meta.dir, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|html|md)$/.test(name) ? [path] : [];
  });
}

describe('retired hosted memory service', () => {
  it('recognises its domain and sub-domains, and nothing that only looks like it', () => {
    expect(isRetiredHostedUrl('https://cmem.ai/api/inference/v1')).toBe(true);
    expect(isRetiredHostedUrl('HTTP://CMEM.AI')).toBe(true);
    expect(isRetiredHostedUrl('https://sync.cmem.ai')).toBe(true);
    expect(isRetiredHostedUrl('https://cmem.ai.evil.example/v1')).toBe(false);
    expect(isRetiredHostedUrl('https://notcmem.ai')).toBe(false);
    expect(isRetiredHostedUrl('https://openrouter.ai/api/v1')).toBe(false);
    expect(isRetiredHostedUrl('ftp://cmem.ai')).toBe(false);
    expect(isRetiredHostedUrl('not a url')).toBe(false);
    expect(isRetiredHostedUrl('')).toBe(false);
    expect(isRetiredHostedUrl(undefined)).toBe(false);
  });

  it('recognises its keys by prefix', () => {
    expect(isRetiredHostedKey('cm_pro_0123456789abcdef')).toBe(true);
    expect(isRetiredHostedKey('  cm_pro_x  ')).toBe(true);
    expect(isRetiredHostedKey('sk-or-v1-personal')).toBe(false);
    expect(isRetiredHostedKey(null)).toBe(false);
  });

  it('recognises its model name and ignores values that are not a plain model name', () => {
    expect(isRetiredHostedModel('cmem-observer')).toBe(true);
    expect(isRetiredHostedModel('  cmem-observer ')).toBe(true);
    expect(isRetiredHostedModel('deepseek/deepseek-chat')).toBe(false);
    expect(isRetiredHostedModel(['cmem-observer', 'other'])).toBe(false);
    expect(isRetiredHostedModel(undefined)).toBe(false);
  });

  it('never lets one of its keys, or any key at all for its domain, reach an endpoint', () => {
    const keys = ['sk-or-one', 'cm_pro_account', 'sk-or-two'];
    expect(keysForEndpoint('https://openrouter.ai/api/v1', keys)).toEqual(['sk-or-one', 'sk-or-two']);
    expect(keysForEndpoint('https://custom.example/v1', keys)).toEqual(['sk-or-one', 'sk-or-two']);
    expect(keysForEndpoint('https://cmem.ai/api/inference/v1', keys)).toEqual([]);
  });

  it('counts only the provider settings in use, not parked leftovers', () => {
    expect(hasRetiredHostedSettings({ MEMINDEX_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1' })).toBe(true);
    expect(hasRetiredHostedSettings({ MEMINDEX_OPENROUTER_API_KEY: 'cm_pro_account' })).toBe(true);
    expect(hasRetiredHostedSettings({ MEMINDEX_PRO_MEMORY_KEY: 'cm_pro_parked', MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal' })).toBe(false);
    expect(hasRetiredHostedSettings({})).toBe(false);
  });

  it('says a setup is affected only when OpenRouter is the chosen provider or the fallback', () => {
    const leftovers = { MEMINDEX_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1', MEMINDEX_OPENROUTER_API_KEY: 'cm_pro_x' };
    expect(retiredHostedSetupIsSelected({ ...leftovers, MEMINDEX_PROVIDER: 'openrouter' })).toBe(true);
    expect(retiredHostedSetupIsSelected({ ...leftovers, MEMINDEX_PROVIDER: 'claude', MEMINDEX_QUOTA_FALLBACK_PROVIDER: 'openrouter' })).toBe(true);
    expect(retiredHostedSetupIsSelected({ ...leftovers, MEMINDEX_PROVIDER: 'gemini' })).toBe(false);
    expect(retiredHostedSetupIsSelected({ ...leftovers, MEMINDEX_PROVIDER: 'codex', MEMINDEX_QUOTA_FALLBACK_PROVIDER: '' })).toBe(false);
    expect(retiredHostedSetupIsSelected({ MEMINDEX_PROVIDER: 'openrouter', MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal' })).toBe(false);
  });

  it('parks a retired key instead of deleting it, and parks nothing otherwise', () => {
    expect(parkRetiredHostedCredentials({
      MEMINDEX_OPENROUTER_API_KEY: ' cm_pro_account ',
      MEMINDEX_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
      MEMINDEX_OPENROUTER_MODEL: 'observer',
    })).toEqual({
      MEMINDEX_PRO_MEMORY_KEY: 'cm_pro_account',
      MEMINDEX_PRO_MEMORY_BASE_URL: 'https://cmem.ai/api/inference/v1',
      MEMINDEX_PRO_MEMORY_MODEL: 'observer',
    });
    expect(parkRetiredHostedCredentials({ MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal' })).toEqual({});
  });

  it('keeps a key that is already parked instead of overwriting it', () => {
    expect(parkRetiredHostedCredentials({
      MEMINDEX_OPENROUTER_API_KEY: 'cm_pro_active',
      MEMINDEX_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
      MEMINDEX_PRO_MEMORY_KEY: 'cm_pro_parked_first',
      MEMINDEX_PRO_MEMORY_BASE_URL: 'https://cmem.ai/first/v1',
    })).toEqual({});
  });

  it('is the only source file that names the service\'s domain', () => {
    const offenders = sourceFiles(srcRoot)
      .filter(path => !path.endsWith('retired-hosted-memory.ts'))
      .filter(path => /cmem\.ai/i.test(readFileSync(path, 'utf-8')))
      .map(path => path.slice(srcRoot.length - 3));
    expect(offenders).toEqual([]);
  });

  it('is the only source file that names the service\'s key prefix or settings', () => {
    const allowed = new Set(['retired-hosted-memory.ts', 'SettingsRoutes.ts']);
    const offenders = sourceFiles(srcRoot)
      .filter(path => !allowed.has(path.split('/').pop() ?? ''))
      .filter(path => /cm_pro_|MEMINDEX_PRO_/.test(readFileSync(path, 'utf-8')))
      .map(path => path.slice(srcRoot.length - 3));
    expect(offenders).toEqual([]);
  });
});
