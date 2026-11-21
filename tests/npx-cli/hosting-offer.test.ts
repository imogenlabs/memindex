import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import {
  HOSTING_OFFER_LINE,
  HOSTING_OFFER_SETTING,
  hostingOfferLines,
  isHostingOfferOn,
  sessionStartOfferLine,
} from '../../src/npx-cli/install/hosting-offer.js';
import { PROVIDER_PROMPT_MESSAGE, buildProviderOptions } from '../../src/npx-cli/install/provider-choice.js';

const repoRoot = join(import.meta.dir, '..', '..');
const upstreamService = /pro trial|free trial/i;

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
        expect(lines).toEqual([HOSTING_OFFER_LINE]);
      }
    });
  }
});

describe('MemIndex hosting offer', () => {
  it('is on by default, so a fresh install shows the offer', () => {
    expect(SettingsDefaultsManager.getAllDefaults()[HOSTING_OFFER_SETTING as 'MEMINDEX_HOSTING_OFFER']).toBe('true');
    expect(hostingOfferLines(SettingsDefaultsManager.getAllDefaults().MEMINDEX_HOSTING_OFFER)).toEqual([HOSTING_OFFER_LINE]);
  });

  it('stays hidden for anything that is not a plain yes', () => {
    for (const value of [undefined, null, '', 'false', '0', 'no', 'off', 'maybe']) {
      expect(isHostingOfferOn(value)).toBe(false);
      expect(hostingOfferLines(value)).toEqual([]);
    }
  });

  it('is one line with the price and the pricing link when it is on', () => {
    for (const value of ['true', 'TRUE', ' 1 ', 'yes', 'on']) {
      expect(hostingOfferLines(value)).toEqual([
        'MemIndex hosting: we run it for you, from $30 a month, with a 30-day trial. https://memindex.ai/pricing',
      ]);
    }
  });

  it('quotes the cheapest plan, billed monthly, with no yearly wording', () => {
    expect(HOSTING_OFFER_LINE).toContain('$30 a month');
    expect(HOSTING_OFFER_LINE).toContain('30-day trial');
    expect(HOSTING_OFFER_LINE).not.toMatch(/per year|\/yr|\/mo\b|annual/i);
    expect(HOSTING_OFFER_LINE.includes('\n')).toBe(false);
  });

  it('describes the trial the way memindex.ai/pricing does, without calling it free', () => {
    expect(HOSTING_OFFER_LINE).toContain('30-day trial');
    expect(HOSTING_OFFER_LINE).not.toMatch(/\bfree\b/i);
  });

  it('never mentions the upstream service', () => {
    expect(JSON.stringify(hostingOfferLines('true'))).not.toMatch(upstreamService);
  });

  it('keeps the offer wording in one place', () => {
    const source = readFileSync(join(repoRoot, 'src/npx-cli/install/hosting-offer.ts'), 'utf-8');
    expect(source).not.toContain('DRAFT');
  });

  it('is read from settings in the Next Steps screen and has no account step', () => {
    const install = readFileSync(join(repoRoot, 'src/npx-cli/commands/install.ts'), 'utf-8');
    expect(install).toContain("hostingOfferLines(getSetting('MEMINDEX_HOSTING_OFFER'))");
    expect(install).not.toMatch(/oauth|sign[- ]?in\b|\bpairing\b/i);
  });
});

describe('session start offer line', () => {
  it('leads with a sparkle and keeps the same words and link', () => {
    const line = sessionStartOfferLine('true', false);
    expect(line).toBe(`\u2728 ${HOSTING_OFFER_LINE}`);
    expect(line.includes('\n')).toBe(false);
  });

  it('puts the words in bold yellow where the terminal shows colour, and leaves the link plain', () => {
    const line = sessionStartOfferLine('true', true);
    expect(line).toBe(
      '\u2728 \x1b[1m\x1b[33mMemIndex hosting: we run it for you, from $30 a month, with a 30-day trial.\x1b[0m https://memindex.ai/pricing',
    );
  });

  it('is empty when the offer is switched off', () => {
    for (const value of ['false', '', undefined]) {
      expect(sessionStartOfferLine(value, true)).toBe('');
      expect(sessionStartOfferLine(value, false)).toBe('');
    }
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
    const workerStartIndex = source.indexOf('workerStartResult = await startInstalledWorker(port, summary)', providerIndex);
    const workerStartHelper = source.match(/export async function startInstalledWorker\([\s\S]*?\n\}/)?.[0] ?? '';
    const cutoverIndex = workerStartHelper.indexOf("await requireWorkerStopped(port, 'provider-cutover', summary, deps)");
    const helperStartIndex = workerStartHelper.indexOf(`return (deps.startWorker ?? ensureWorkerStarted)(port, script.scriptPath, {
    waitWhileInitializing: true,
    onProgress: message => console.error(message),
  })`);
    expect(providerIndex).toBeGreaterThan(-1);
    expect(workerStartIndex).toBeGreaterThan(providerIndex);
    expect(cutoverIndex).toBeGreaterThan(-1);
    expect(helperStartIndex).toBeGreaterThan(cutoverIndex);
  });
});
