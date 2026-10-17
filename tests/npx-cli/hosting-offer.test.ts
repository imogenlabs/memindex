// SPDX-License-Identifier: Apache-2.0
//
// AMEM-25: the installer no longer sells upstream's hosted memory service. In
// its place sits a MemIndex hosting offer that is OFF unless
// MEMINDEX_HOSTING_OFFER is turned on, names the three plans and their prices
// from the pricing page, and has no account step. These tests cover both
// states and fail if an upstream hosted-service option, trial or sign-in comes
// back.

import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import {
  HOSTING_OFFER,
  HOSTING_OFFER_SETTING,
  hostingOfferLines,
  isHostingOfferOn,
} from '../../src/npx-cli/install/hosting-offer.js';
import { PROVIDER_PROMPT_MESSAGE, buildProviderOptions } from '../../src/npx-cli/install/provider-choice.js';

const repoRoot = join(import.meta.dir, '..', '..');
const upstreamService = /cmem|cm_pro|pro trial|free trial/i;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|md)$/.test(name) ? [path] : [];
  });
}

describe('provider screen', () => {
  it('offers only free, self-hosted choices and never the hosted service', () => {
    const options = buildProviderOptions();
    expect(options.map(option => option.value)).toEqual(['claude', 'gemini', 'openrouter']);
    expect(JSON.stringify([PROVIDER_PROMPT_MESSAGE, options])).not.toMatch(upstreamService);
  });

  for (const setting of ['false', 'true']) {
    it(`keeps personal provider choices and excludes upstream offers with hosting ${setting}`, () => {
      const options = buildProviderOptions();
      const lines = hostingOfferLines(setting);

      expect(options.map(option => option.value)).toEqual(['claude', 'gemini', 'openrouter']);
      expect(JSON.stringify([PROVIDER_PROMPT_MESSAGE, options, lines])).not.toMatch(upstreamService);
      if (setting === 'false') {
        expect(lines).toEqual([]);
      } else {
        expect(lines).toContain('MemIndex hosting (optional)');
        expect(lines).toContain('Plans and sign-up: https://memindex.ai/pricing');
      }
    });
  }
});

describe('MemIndex hosting offer', () => {
  it('is off by default, so a fresh install shows no offer', () => {
    expect(SettingsDefaultsManager.getAllDefaults()[HOSTING_OFFER_SETTING as 'MEMINDEX_HOSTING_OFFER']).toBe('false');
    expect(hostingOfferLines(SettingsDefaultsManager.getAllDefaults().MEMINDEX_HOSTING_OFFER)).toEqual([]);
  });

  it('stays off for anything that is not a plain yes', () => {
    for (const value of [undefined, null, '', 'false', '0', 'no', 'off', 'maybe']) {
      expect(isHostingOfferOn(value)).toBe(false);
      expect(hostingOfferLines(value)).toEqual([]);
    }
  });

  it('shows the description, the three plans and the pricing link when it is on', () => {
    for (const value of ['true', 'TRUE', ' 1 ', 'yes', 'on']) {
      const lines = hostingOfferLines(value);
      expect(lines).toEqual([
        HOSTING_OFFER.title,
        HOSTING_OFFER.description,
        '  Lite: $30 a month, first 30 days free',
        '  Pro: $70 a month',
        '  Max: $100 a month',
        'Plans and sign-up: https://memindex.ai/pricing',
      ]);
    }
  });

  it('carries the pricing page\'s plans and prices, billed monthly', () => {
    expect(HOSTING_OFFER.plans.map(plan => plan.name)).toEqual(['Lite', 'Pro', 'Max']);
    const text = hostingOfferLines('true').join('\n');
    expect(text).toContain('$30');
    expect(text).toContain('$70');
    expect(text).toContain('$100');
    expect(text).toMatch(/30 days free/);
    expect(text).not.toMatch(/per year|\/yr|\/mo\b|annual/i);
  });

  it('leaves out a plan with no price instead of printing an empty one', () => {
    const lines = hostingOfferLines('true', { ...HOSTING_OFFER, plans: [{ name: 'Lite', price: '   ' }] });
    expect(lines.join('\n')).not.toMatch(/Lite/);
    expect(hostingOfferLines('true', { ...HOSTING_OFFER, plans: [] })).toEqual([
      HOSTING_OFFER.title,
      HOSTING_OFFER.description,
      'Plans and sign-up: https://memindex.ai/pricing',
    ]);
  });

  it('never mentions the upstream service', () => {
    expect(JSON.stringify(hostingOfferLines('true'))).not.toMatch(upstreamService);
  });

  it('is marked as a draft for Michael, in one place', () => {
    const source = readFileSync(join(repoRoot, 'src/npx-cli/install/hosting-offer.ts'), 'utf-8');
    expect(source).toContain("DRAFT — needs Michael's yes");
  });

  it('is read from settings in the Next Steps screen and has no account step', () => {
    const install = readFileSync(join(repoRoot, 'src/npx-cli/commands/install.ts'), 'utf-8');
    expect(install).toContain("hostingOfferLines(getSetting('MEMINDEX_HOSTING_OFFER'))");
    expect(install).not.toMatch(/oauth|sign[- ]?in\b|\bpairing\b/i);
  });
});

describe('installer source', () => {
  it('has no path that offers or calls the upstream hosted service', () => {
    const offenders = sourceFiles(join(repoRoot, 'src/npx-cli'))
      .filter(path => upstreamService.test(readFileSync(path, 'utf-8')))
      .map(path => path.slice(repoRoot.length + 1));
    expect(offenders).toEqual([]);
  });

  it('keeps the worker stopped between choosing a provider and starting it again', () => {
    const source = readFileSync(join(repoRoot, 'src/npx-cli/commands/install.ts'), 'utf-8');
    const providerIndex = source.indexOf('await promptProvider(options)');
    const cutoverIndex = source.indexOf("'provider-cutover'", providerIndex);
    const workerStartIndex = source.indexOf('workerStartResult = await ensureWorkerStarted', cutoverIndex);
    expect(providerIndex).toBeGreaterThan(-1);
    expect(cutoverIndex).toBeGreaterThan(providerIndex);
    expect(workerStartIndex).toBeGreaterThan(cutoverIndex);
  });
});
