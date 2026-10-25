import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolveOpenRouterConfig } from '../../src/services/worker/OpenRouterProvider.js';

describe('MEMINDEX_OPENROUTER_TEMPERATURE', () => {
  let dir: string;
  let settingsPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'memindex-openrouter-temperature-'));
    settingsPath = join(dir, 'settings.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const configFor = (value: string) => {
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_OPENROUTER_TEMPERATURE: value }));
    return resolveOpenRouterConfig(settingsPath);
  };

  it('adds the temperature to the request when it is a number from 0 to 2', () => {
    expect(configFor('0.3').extraBody).toEqual({ temperature: 0.3 });
    expect(configFor('0').extraBody).toEqual({ temperature: 0 });
    expect(configFor('2').extraBody).toEqual({ temperature: 2 });
  });

  it('ignores an empty, out-of-range or non-numeric value', () => {
    for (const value of ['', '   ', '2.1', '-0.1', 'warm']) {
      expect(configFor(value).extraBody?.temperature).toBeUndefined();
    }
  });
});
