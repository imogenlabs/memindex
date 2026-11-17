import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { BUILT_IN_TELEMETRY_KEY, getTelemetryApiKey } from '../../src/services/telemetry/common';
import {
  resolveTelemetryConsent,
  explainTelemetryConsent,
  loadTelemetryConfig,
  saveTelemetryConfig,
  getOrCreateInstallId,
  type TelemetryConfig,
} from '../../src/services/telemetry/consent';

const enabledConfig: TelemetryConfig = {
  enabled: true,
  installId: '00000000-0000-4000-8000-000000000000',
  decidedAt: '2026-06-09T00:00:00.000Z',
};

const KEY = { MEMINDEX_TELEMETRY_KEY: 'phc_test_key_for_tests' };

const disabledConfig: TelemetryConfig = {
  enabled: false,
  installId: '00000000-0000-4000-8000-000000000001',
  decidedAt: '2026-06-09T00:00:00.000Z',
};

describe('resolveTelemetryConsent', () => {
  it('defaults to on with a usable key and no recorded choice', () => {
    expect(resolveTelemetryConsent({ ...KEY }, null)).toBe(true);
  });

  it('a config without an enabled decision falls through to the default (on)', () => {
    const undecided: TelemetryConfig = {
      installId: '00000000-0000-4000-8000-000000000002',
      decidedAt: '',
    };
    expect(resolveTelemetryConsent({ ...KEY }, undecided)).toBe(true);
    expect(explainTelemetryConsent({ ...KEY }, undecided)).toEqual({ enabled: true, source: 'default' });
  });

  it('DO_NOT_TRACK=1 beats an enabled config', () => {
    expect(resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: '1' }, enabledConfig)).toBe(false);
  });

  it('DO_NOT_TRACK beats MEMINDEX_TELEMETRY=1', () => {
    expect(
      resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: '1', MEMINDEX_TELEMETRY: '1' }, enabledConfig)
    ).toBe(false);
  });

  it('any non-empty DO_NOT_TRACK value other than 0/false disables', () => {
    expect(resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: 'true' }, enabledConfig)).toBe(false);
    expect(resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: 'yes' }, enabledConfig)).toBe(false);
    expect(resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: 'anything' }, enabledConfig)).toBe(false);
  });

  it('DO_NOT_TRACK=0 does not disable', () => {
    expect(resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: '0' }, enabledConfig)).toBe(true);
  });

  it('DO_NOT_TRACK=false does not disable', () => {
    expect(resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: 'false' }, enabledConfig)).toBe(true);
  });

  it('empty-string DO_NOT_TRACK counts as not set', () => {
    expect(resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: '' }, enabledConfig)).toBe(true);
    expect(resolveTelemetryConsent({ ...KEY, DO_NOT_TRACK: '' }, disabledConfig)).toBe(false);
  });

  it('MEMINDEX_TELEMETRY=0 beats an enabled config', () => {
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: '0' }, enabledConfig)).toBe(false);
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'false' }, enabledConfig)).toBe(false);
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'off' }, enabledConfig)).toBe(false);
  });

  it('MEMINDEX_TELEMETRY=1 enables without any config', () => {
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: '1' }, null)).toBe(true);
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'true' }, null)).toBe(true);
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'on' }, null)).toBe(true);
  });

  it('MEMINDEX_TELEMETRY=1 beats a disabled config', () => {
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: '1' }, disabledConfig)).toBe(true);
  });

  it('MEMINDEX_TELEMETRY values are case-insensitive', () => {
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'OFF' }, enabledConfig)).toBe(false);
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'ON' }, null)).toBe(true);
  });

  it('unrecognized MEMINDEX_TELEMETRY values fall through to config', () => {
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'maybe' }, disabledConfig)).toBe(false);
    expect(resolveTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'maybe' }, null)).toBe(true);
  });

  it('config enabled=true enables with empty env', () => {
    expect(resolveTelemetryConsent({ ...KEY }, enabledConfig)).toBe(true);
  });

  it('config enabled=false stays off', () => {
    expect(resolveTelemetryConsent({ ...KEY }, disabledConfig)).toBe(false);
  });
});

describe('no analytics key', () => {
  it('ships the MemIndex project key, lets an environment key replace it, and treats blank or placeholder keys as none', () => {
    expect(BUILT_IN_TELEMETRY_KEY).toMatch(/^phc_/);
    expect(getTelemetryApiKey({})).toBe(BUILT_IN_TELEMETRY_KEY);
    expect(getTelemetryApiKey({ MEMINDEX_TELEMETRY_KEY: '' })).toBe('');
    expect(getTelemetryApiKey(KEY)).toBe(KEY.MEMINDEX_TELEMETRY_KEY);
    expect(getTelemetryApiKey({ MEMINDEX_TELEMETRY_KEY: 'POSTHOG_PROJECT_KEY_PENDING' })).toBe('');
  });

  it('is off when the key is blanked', () => {
    expect(explainTelemetryConsent({ MEMINDEX_TELEMETRY_KEY: '' }, null)).toEqual({ enabled: false, source: 'no-key' });
  });

  it('stays off when telemetry is turned on but no key is set', () => {
    expect(explainTelemetryConsent({ MEMINDEX_TELEMETRY_KEY: '', MEMINDEX_TELEMETRY: '1' }, null)).toEqual({ enabled: false, source: 'no-key' });
    expect(explainTelemetryConsent({ MEMINDEX_TELEMETRY_KEY: '' }, enabledConfig)).toEqual({ enabled: false, source: 'no-key' });
  });

  it('an empty key counts as no key', () => {
    expect(resolveTelemetryConsent({ MEMINDEX_TELEMETRY_KEY: '', MEMINDEX_TELEMETRY: '1' }, enabledConfig)).toBe(false);
  });

  it('still lets DO_NOT_TRACK and an explicit off speak first', () => {
    expect(explainTelemetryConsent({ DO_NOT_TRACK: '1' }, null)).toEqual({ enabled: false, source: 'DO_NOT_TRACK' });
    expect(explainTelemetryConsent({ MEMINDEX_TELEMETRY: '0' }, null)).toEqual({ enabled: false, source: 'env' });
  });

  it('turns on with a usable key and an explicit choice or the default', () => {
    expect(explainTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: '1' }, null)).toEqual({ enabled: true, source: 'env' });
    expect(explainTelemetryConsent({ ...KEY }, enabledConfig)).toEqual({ enabled: true, source: 'config' });
    expect(explainTelemetryConsent({ ...KEY }, null)).toEqual({ enabled: true, source: 'default' });
  });
});

describe('CI and test environments', () => {
  const environments: NodeJS.ProcessEnv[] = [
    { CI: 'true' },
    { CI: '' },
    { CI: 'false' },
    { NODE_ENV: 'test' },
    { BUN_TEST: '1' },
    { BUN_TEST: '' },
  ];

  it('disables automatic reporting before config or default decisions', () => {
    for (const env of environments) {
      for (const config of [null, enabledConfig, disabledConfig]) {
        expect(explainTelemetryConsent({ ...KEY, ...env }, config)).toEqual({
          enabled: false, source: 'ci-or-test',
        });
      }
    }
  });

  it('lets each explicit enabling value override CI and tests', () => {
    for (const env of environments) {
      for (const value of ['1', 'true', 'on', 'ON']) {
        expect(explainTelemetryConsent({ ...KEY, ...env, MEMINDEX_TELEMETRY: value }, disabledConfig)).toEqual({
          enabled: true, source: 'env',
        });
      }
    }
  });

  it('keeps DO_NOT_TRACK, explicit off and no key ahead of CI and tests', () => {
    for (const env of environments) {
      expect(explainTelemetryConsent({ ...KEY, ...env, DO_NOT_TRACK: '1', MEMINDEX_TELEMETRY: '1' }, enabledConfig))
        .toEqual({ enabled: false, source: 'DO_NOT_TRACK' });
      expect(explainTelemetryConsent({ ...KEY, ...env, MEMINDEX_TELEMETRY: 'off' }, enabledConfig))
        .toEqual({ enabled: false, source: 'env' });
      expect(explainTelemetryConsent({ ...env, MEMINDEX_TELEMETRY_KEY: '', MEMINDEX_TELEMETRY: '1' }, enabledConfig))
        .toEqual({ enabled: false, source: 'no-key' });
    }
  });

  it('does not treat normal production environments as tests', () => {
    expect(explainTelemetryConsent({ ...KEY, NODE_ENV: 'production' }, null))
      .toEqual({ enabled: true, source: 'default' });
  });
});

describe('explainTelemetryConsent', () => {
  it('attributes DO_NOT_TRACK as the deciding layer', () => {
    expect(explainTelemetryConsent({ ...KEY, DO_NOT_TRACK: '1' }, enabledConfig)).toEqual({
      enabled: false,
      source: 'DO_NOT_TRACK',
    });
  });

  it('DO_NOT_TRACK wins over an enabling env override', () => {
    expect(
      explainTelemetryConsent({ ...KEY, DO_NOT_TRACK: '1', MEMINDEX_TELEMETRY: '1' }, enabledConfig)
    ).toEqual({ enabled: false, source: 'DO_NOT_TRACK' });
  });

  it('attributes MEMINDEX_TELEMETRY to the env layer (off)', () => {
    expect(explainTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: '0' }, enabledConfig)).toEqual({
      enabled: false,
      source: 'env',
    });
  });

  it('attributes MEMINDEX_TELEMETRY to the env layer (on)', () => {
    expect(explainTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'on' }, null)).toEqual({
      enabled: true,
      source: 'env',
    });
  });

  it('attributes a config decision to the config layer', () => {
    expect(explainTelemetryConsent({ ...KEY }, enabledConfig)).toEqual({
      enabled: true,
      source: 'config',
    });
    expect(explainTelemetryConsent({ ...KEY }, disabledConfig)).toEqual({
      enabled: false,
      source: 'config',
    });
  });

  it('falls back to default-on with no override and no config', () => {
    expect(explainTelemetryConsent({ ...KEY }, null)).toEqual({ enabled: true, source: 'default' });
  });

  it('unrecognized env values fall through to config/default', () => {
    expect(explainTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'maybe' }, disabledConfig)).toEqual({
      enabled: false,
      source: 'config',
    });
    expect(explainTelemetryConsent({ ...KEY, MEMINDEX_TELEMETRY: 'maybe' }, null)).toEqual({
      enabled: true,
      source: 'default',
    });
  });

  it('agrees with resolveTelemetryConsent for every layer', () => {
    const cases: Array<[NodeJS.ProcessEnv, TelemetryConfig | null]> = [
      [{ DO_NOT_TRACK: '1' }, enabledConfig],
      [{ MEMINDEX_TELEMETRY: '0' }, enabledConfig],
      [{ MEMINDEX_TELEMETRY: '1' }, disabledConfig],
      [{}, enabledConfig],
      [{}, disabledConfig],
      [{}, null],
      [{ ...KEY, CI: '1' }, enabledConfig],
      [{ ...KEY, NODE_ENV: 'test' }, null],
      [{ ...KEY, BUN_TEST: '1', MEMINDEX_TELEMETRY: '1' }, disabledConfig],
      [{ ...KEY }, enabledConfig],
      [{ ...KEY }, disabledConfig],
      [{ ...KEY }, null],
    ];
    for (const [env, config] of cases) {
      expect(explainTelemetryConsent(env, config).enabled).toBe(
        resolveTelemetryConsent(env, config)
      );
    }
  });
});

describe('telemetry config persistence', () => {
  let tempDir: string;
  let previousDataDir: string | undefined;

  beforeEach(() => {
    tempDir = join(tmpdir(), `telemetry-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    previousDataDir = process.env.MEMINDEX_DATA_DIR;
    process.env.MEMINDEX_DATA_DIR = tempDir;
  });

  afterEach(() => {
    if (previousDataDir === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = previousDataDir;
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
    }
  });

  describe('loadTelemetryConfig', () => {
    it('returns null when telemetry.json does not exist', () => {
      expect(loadTelemetryConfig()).toBeNull();
    });

    it('returns null for corrupt JSON without throwing', () => {
      writeFileSync(join(tempDir, 'telemetry.json'), 'not valid json {{{');

      expect(loadTelemetryConfig()).toBeNull();
    });

    it('returns null for malformed shapes', () => {
      writeFileSync(
        join(tempDir, 'telemetry.json'),
        JSON.stringify({ enabled: 'yes', installId: 'abc' })
      );
      expect(loadTelemetryConfig()).toBeNull();

      writeFileSync(join(tempDir, 'telemetry.json'), JSON.stringify([1, 2, 3]));
      expect(loadTelemetryConfig()).toBeNull();
    });

    it('loads an installId-only config with enabled left undecided', () => {
      writeFileSync(join(tempDir, 'telemetry.json'), JSON.stringify({ installId: 'abc' }));

      const config = loadTelemetryConfig();
      expect(config?.installId).toBe('abc');
      expect(config?.enabled).toBeUndefined();
    });

    it('round-trips a saved config', () => {
      saveTelemetryConfig(enabledConfig);

      expect(loadTelemetryConfig()).toEqual(enabledConfig);
    });
  });

  describe('saveTelemetryConfig', () => {
    it('creates the data dir if missing', () => {
      const nestedDir = join(tempDir, 'nested', 'data-dir');
      process.env.MEMINDEX_DATA_DIR = nestedDir;

      saveTelemetryConfig(disabledConfig);

      expect(existsSync(join(nestedDir, 'telemetry.json'))).toBe(true);
    });

    it('writes pretty-printed JSON', () => {
      saveTelemetryConfig(disabledConfig);

      const raw = readFileSync(join(tempDir, 'telemetry.json'), 'utf-8');
      expect(raw).toContain('\n  "enabled": false');
    });
  });

  describe('getOrCreateInstallId', () => {
    it('generates a UUID and persists it WITHOUT recording a consent decision', () => {
      const id = getOrCreateInstallId();

      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      const config = loadTelemetryConfig();
      expect(config?.installId).toBe(id);
      expect(config?.enabled).toBeUndefined();
      expect(explainTelemetryConsent({ ...KEY }, config)).toEqual({ enabled: true, source: 'default' });
    });

    it('returns the existing install ID on subsequent calls', () => {
      const first = getOrCreateInstallId();
      const second = getOrCreateInstallId();

      expect(second).toBe(first);
    });

    it('preserves enabled state from an existing config', () => {
      saveTelemetryConfig(enabledConfig);

      const id = getOrCreateInstallId();

      expect(id).toBe(enabledConfig.installId);
      expect(loadTelemetryConfig()?.enabled).toBe(true);
    });

    it('preserves a persisted opt-out across install ID lookups', () => {
      saveTelemetryConfig(disabledConfig);

      expect(getOrCreateInstallId()).toBe(disabledConfig.installId);
      expect(loadTelemetryConfig()).toEqual(disabledConfig);
      expect(explainTelemetryConsent({ ...KEY }, loadTelemetryConfig()))
        .toEqual({ enabled: false, source: 'config' });
    });

    it('preserves an opt-out when a later event first creates an install ID', () => {
      saveTelemetryConfig({ ...disabledConfig, installId: '' });

      const id = getOrCreateInstallId();

      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(loadTelemetryConfig()).toEqual({ ...disabledConfig, installId: id });
      expect(explainTelemetryConsent({ ...KEY }, loadTelemetryConfig()))
        .toEqual({ enabled: false, source: 'config' });
    });
  });
});
