
import { describe, it, expect, beforeEach, afterEach, afterAll, setSystemTime, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { removeTree } from '../../src/shared/safe-remove.js';
import { clearDependencyStatus, recordCodexCliSetupRequired } from '../../src/shared/dependency-health.js';
import { join } from 'path';
import {
  getSelectedProvider,
  quotaFallbackTarget,
  resetQuotaFallbackStateForTesting,
  selectProviderForGenerator,
} from '../../src/services/worker/provider-dispatch.js';
import {
  QUOTA_COOLDOWN_FILENAME,
  QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS,
  QUOTA_PROBE_STALE_MS,
  RATE_LIMIT_RECHECK_COOLDOWN_MS,
  clearQuotaCooldown,
  recordAuthCooldown,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
  tryAdmitQuotaProbe,
} from '../../src/shared/quota-cooldown.js';
import { setClaudeFallbackReadinessForTesting } from '../../src/shared/claude-fallback-readiness.js';
import { paths } from '../../src/shared/paths.js';
import { logger } from '../../src/utils/logger.js';
import {
  OBSERVER_HEALTH_FILENAME,
  readObserverHealth,
  renderObserverQuotaCooldownNotice,
} from '../../src/shared/observer-health.js';

const PERSONAL_KEY = 'sk-or-test-key';

const ENV_KEYS = [
  'CODEX_HOME',
  'MEMINDEX_PROVIDER',
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_GEMINI_API_KEY',
  'MEMINDEX_QUOTA_FALLBACK_PROVIDER',
  'MEMINDEX_QUOTA_FALLBACK_MODEL',
] as const;

describe('provider-dispatch', () => {
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  function pinOpenRouterEnv(overrides: Record<string, string> = {}): void {
    process.env.MEMINDEX_PROVIDER = 'openrouter';
    process.env.MEMINDEX_OPENROUTER_BASE_URL = '';
    process.env.MEMINDEX_OPENROUTER_API_KEY = PERSONAL_KEY;
    for (const [key, value] of Object.entries(overrides)) {
      process.env[key] = value;
    }
  }

  describe('getSelectedProvider', () => {
    it('returns openrouter when selected and keyed', () => {
      pinOpenRouterEnv();
      expect(getSelectedProvider()).toBe('openrouter');
    });

    it('falls through to claude when openrouter is selected but has no key', () => {
      pinOpenRouterEnv({ MEMINDEX_OPENROUTER_API_KEY: '' });
      expect(getSelectedProvider()).toBe('claude');
    });

    it('returns claude for the default provider selection', () => {
      process.env.MEMINDEX_PROVIDER = 'claude';
      process.env.MEMINDEX_GEMINI_API_KEY = '';
      process.env.MEMINDEX_OPENROUTER_API_KEY = '';
      expect(getSelectedProvider()).toBe('claude');
    });
  });

  describe('a personal openrouter key', () => {
    beforeEach(() => {
      resetQuotaCooldownsForTesting();
      resetQuotaFallbackStateForTesting();
    });

    afterEach(() => {
      resetQuotaCooldownsForTesting();
      resetQuotaFallbackStateForTesting();
    });

    it('is selected', () => {
      pinOpenRouterEnv();
      expect(selectProviderForGenerator()).toEqual({ provider: 'openrouter' });
    });
  });

  describe('quota fallback dispatch', () => {
    const expired = (): number => Date.now() - QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS - 1;
    let lines: string[];
    let spies: Array<ReturnType<typeof spyOn>>;

    function pinGeminiPrimary(fallback: string, overrides: Record<string, string> = {}): void {
      process.env.MEMINDEX_PROVIDER = 'gemini';
      process.env.MEMINDEX_GEMINI_API_KEY = 'gemini-test-key';
      process.env.MEMINDEX_OPENROUTER_API_KEY = '';
      process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = fallback;
      for (const [key, value] of Object.entries(overrides)) {
        process.env[key] = value;
      }
    }

    function quotaFallbackLines(): string[] {
      return lines.filter(message => message.startsWith('Primary '));
    }

    let previousClaudeReadiness: (() => boolean) | null;

    beforeEach(() => {
      resetQuotaCooldownsForTesting();
      resetQuotaFallbackStateForTesting();
      previousClaudeReadiness = setClaudeFallbackReadinessForTesting(() => true);
      lines = [];
      spies = [
        spyOn(logger, 'warn').mockImplementation((_component: string, message: string) => { lines.push(message); }),
        spyOn(logger, 'info').mockImplementation((_component: string, message: string) => { lines.push(message); }),
      ];
    });

    afterEach(() => {
      setClaudeFallbackReadinessForTesting(previousClaudeReadiness);
      spies.forEach(spy => spy.mockRestore());
      resetQuotaCooldownsForTesting();
      resetQuotaFallbackStateForTesting();
    });

    afterAll(() => {
      resetQuotaCooldownsForTesting();
    });

    it('with the fallback turned off, every primary is unchanged', () => {
      const primaries = [
        ['gemini', { MEMINDEX_PROVIDER: 'gemini', MEMINDEX_GEMINI_API_KEY: 'gemini-test-key', MEMINDEX_OPENROUTER_API_KEY: '' }],
        ['openrouter', { MEMINDEX_PROVIDER: 'openrouter', MEMINDEX_OPENROUTER_API_KEY: PERSONAL_KEY, MEMINDEX_OPENROUTER_BASE_URL: '' }],
        ['claude', { MEMINDEX_PROVIDER: 'claude', MEMINDEX_GEMINI_API_KEY: '', MEMINDEX_OPENROUTER_API_KEY: '' }],
      ] as const;
      for (const [provider, env] of primaries) {
        Object.assign(process.env, env, { MEMINDEX_QUOTA_FALLBACK_PROVIDER: 'off' });
        recordQuotaExhausted(provider, 'Allowance spent');
        expect(selectProviderForGenerator()).toEqual({ provider });
        expect(getSelectedProvider()).toBe(provider);
      }
      expect(quotaFallbackLines()).toEqual([]);
    });

    it('uses ChatGPT Codex only while Claude is held and the backup can serve', () => {
      const codexHome = mkdtempSync(join(tmpdir(), 'codex-fallback-test-'));
      process.env.CODEX_HOME = codexHome;
      process.env.MEMINDEX_PROVIDER = 'claude';
      process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = 'codex';
      const authPath = join(codexHome, 'auth.json');
      try {
        expect(getSelectedProvider()).toBe('claude');
        recordQuotaExhausted('claude', 'Weekly limit reached', 'seven_day');
        expect(quotaFallbackTarget('claude')).toBeNull();

        writeFileSync(authPath, JSON.stringify({ auth_mode: 'apikey' }), { mode: 0o600 });
        expect(quotaFallbackTarget('claude')).toBeNull();

        writeFileSync(authPath, JSON.stringify({ auth_mode: 'chatgpt', tokens: {} }), { mode: 0o600 });
        expect(selectProviderForGenerator()).toEqual({
          provider: 'codex', fallbackFrom: 'claude',
        });
        expect(quotaFallbackTarget('codex')).toBeNull();

        recordCodexCliSetupRequired('Codex CLI unavailable');
        expect(quotaFallbackTarget('claude')).toBeNull();
        clearDependencyStatus('codex_cli');

        recordQuotaExhausted('codex', 'ChatGPT limit reached');
        expect(quotaFallbackTarget('claude')).toBeNull();
        expect(getSelectedProvider()).toBe('claude');

        clearQuotaCooldown('codex');
        expect(getSelectedProvider()).toBe('codex');
        clearQuotaCooldown('claude');
        expect(getSelectedProvider()).toBe('claude');
      } finally {
        clearDependencyStatus('codex_cli');
        removeTree(codexHome, tmpdir());
      }
    });


    it('routes a holding primary to the fallback, naming what it stands in for', () => {
      pinGeminiPrimary('claude');
      recordQuotaExhausted('gemini', 'Daily limit reached');
      expect(selectProviderForGenerator()).toEqual({ provider: 'claude', fallbackFrom: 'gemini' });
      expect(getSelectedProvider()).toBe('claude');
    });

    it('holds a rate-limit window only for the short throttle cooldown', () => {
      pinGeminiPrimary('claude');
      const armedAt = Date.now() - RATE_LIMIT_RECHECK_COOLDOWN_MS - 1;
      recordQuotaExhausted('gemini', 'Provider rate limited the request', 'rate_limit', armedAt);
      expect(selectProviderForGenerator().provider).toBe('gemini');
    });

    it('does not route around a refused credential: the key is the problem, not the quota', () => {
      pinGeminiPrimary('claude');
      recordAuthCooldown('gemini', 'API key not valid');
      expect(selectProviderForGenerator()).toEqual({ provider: 'gemini' });
      expect(quotaFallbackLines()).toEqual([]);
    });

    it('skips a fallback whose own key was refused', () => {
      pinGeminiPrimary('openrouter', { MEMINDEX_OPENROUTER_API_KEY: PERSONAL_KEY, MEMINDEX_OPENROUTER_BASE_URL: '' });
      recordAuthCooldown('openrouter', 'User not found');
      recordQuotaExhausted('gemini', 'Daily limit reached');
      expect(selectProviderForGenerator().provider).toBe('gemini');
    });

    it('returns the primary once its window elapses with no probe in flight, so it can claim the probe', () => {
      pinGeminiPrimary('claude');
      recordQuotaExhausted('gemini', 'Daily limit reached', undefined, expired());
      expect(selectProviderForGenerator().provider).toBe('gemini');
    });

    it('keeps using the fallback while the primary probe is in flight', () => {
      pinGeminiPrimary('claude');
      recordQuotaExhausted('gemini', 'Daily limit reached', undefined, expired());
      expect(tryAdmitQuotaProbe('gemini').admitted).toBe(true);
      expect(selectProviderForGenerator().provider).toBe('claude');
    });

    it('returns the primary once that probe goes stale', () => {
      pinGeminiPrimary('claude');
      recordQuotaExhausted('gemini', 'Daily limit reached', undefined, expired() - QUOTA_PROBE_STALE_MS);
      expect(tryAdmitQuotaProbe('gemini', Date.now() - QUOTA_PROBE_STALE_MS - 1).admitted).toBe(true);
      expect(selectProviderForGenerator().provider).toBe('gemini');
    });

    it('stays on the primary when the fallback has no credentials', () => {
      pinGeminiPrimary('openrouter', { MEMINDEX_OPENROUTER_API_KEY: '' });
      recordQuotaExhausted('gemini', 'Daily limit reached');
      expect(selectProviderForGenerator().provider).toBe('gemini');
    });

    it('stays on the primary when the fallback is itself holding (both exhausted)', () => {
      pinGeminiPrimary('claude');
      recordQuotaExhausted('claude', 'Weekly limit reached', 'seven_day');
      recordQuotaExhausted('gemini', 'Daily limit reached');
      expect(selectProviderForGenerator()).toEqual({ provider: 'gemini' });
    });

    it('ignores a fallback equal to the primary', () => {
      pinGeminiPrimary('gemini');
      recordQuotaExhausted('gemini', 'Daily limit reached');
      expect(selectProviderForGenerator().provider).toBe('gemini');
    });

    it('treats an unrecognised fallback value as off, and tolerates surrounding spaces', () => {
      pinGeminiPrimary('anthropic');
      recordQuotaExhausted('gemini', 'Daily limit reached');
      expect(selectProviderForGenerator().provider).toBe('gemini');
      process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = ' claude ';
      expect(selectProviderForGenerator().provider).toBe('claude');
    });

    it('routes to the fallback on the first dispatch after a worker restart', () => {
      pinGeminiPrimary('claude');
      mkdirSync(paths.dataDir(), { recursive: true });
      writeFileSync(
        join(paths.dataDir(), QUOTA_COOLDOWN_FILENAME),
        JSON.stringify([{ provider: 'gemini', message: 'armed before the restart', armedAtMs: Date.now() - 60_000 }]),
      );
      expect(selectProviderForGenerator().provider).toBe('claude');
    });

    it('getSelectedProvider agrees with selectProviderForGenerator in every case', () => {
      pinGeminiPrimary('claude');
      const arrangements: Array<() => void> = [
        () => {},
        () => { recordQuotaExhausted('gemini', 'Daily limit reached'); },
        () => { recordQuotaExhausted('gemini', 'Daily limit reached', undefined, expired()); },
        () => {
          recordQuotaExhausted('gemini', 'Daily limit reached', undefined, expired());
          tryAdmitQuotaProbe('gemini');
        },
        () => {
          recordQuotaExhausted('claude', 'Weekly limit reached');
          recordQuotaExhausted('gemini', 'Daily limit reached');
        },
      ];
      for (const arrange of arrangements) {
        resetQuotaCooldownsForTesting();
        arrange();
        expect(getSelectedProvider()).toBe(selectProviderForGenerator().provider);
      }
    });

    it('logs each quota-fallback state change once, not per dispatch', () => {
      pinGeminiPrimary('claude');
      selectProviderForGenerator();
      recordQuotaExhausted('gemini', 'Daily limit reached');
      selectProviderForGenerator();
      selectProviderForGenerator();
      recordQuotaExhausted('gemini', 'Daily limit reached', undefined, expired());
      selectProviderForGenerator();
      clearQuotaCooldown('gemini');
      selectProviderForGenerator();
      expect(quotaFallbackLines()).toEqual([
        'Primary (Gemini) cannot serve right now; memory runs on the Anthropic plan (Claude), which spends your Anthropic account, until it recovers. To stop this, set MEMINDEX_QUOTA_FALLBACK_PROVIDER=off',
        'Primary quota cooldown elapsed; probing primary',
        'Primary recovered from quota cooldown',
      ]);
    });

    it('names the primary and the provider actually used when the backup is not Claude', () => {
      pinGeminiPrimary('openrouter', { MEMINDEX_OPENROUTER_API_KEY: PERSONAL_KEY, MEMINDEX_OPENROUTER_BASE_URL: '' });
      recordQuotaExhausted('gemini', 'Daily limit reached');
      selectProviderForGenerator();
      expect(quotaFallbackLines()).toEqual([
        'Primary (Gemini) cannot serve right now; memory runs on OpenRouter until it recovers. To stop this, set MEMINDEX_QUOTA_FALLBACK_PROVIDER=off',
      ]);
    });

    it('names the both-exhausted state instead of calling it a probe', () => {
      pinGeminiPrimary('claude');
      recordQuotaExhausted('claude', 'Weekly limit reached');
      recordQuotaExhausted('gemini', 'Daily limit reached');
      selectProviderForGenerator();
      selectProviderForGenerator();
      expect(quotaFallbackLines()).toEqual(['Primary and fallback both in quota cooldown; capture waits until one clears']);
    });

    it('does not claim both are exhausted when the fallback simply cannot serve', () => {
      pinGeminiPrimary('openrouter', { MEMINDEX_OPENROUTER_API_KEY: '' });
      recordQuotaExhausted('gemini', 'Daily limit reached');
      selectProviderForGenerator();
      expect(quotaFallbackLines()).toEqual(['Primary in quota cooldown and the quota fallback cannot serve; capture waits until it clears']);
    });

    it('mirrors the serving fallback for the session-start notice', () => {
      pinGeminiPrimary('claude');
      recordQuotaExhausted('gemini', 'Daily limit reached');
      const mirrored = readObserverHealth(join(paths.dataDir(), OBSERVER_HEALTH_FILENAME))!.quotaCooldown!;
      expect(mirrored.servingProvider).toBe('claude');
    });

    it('mirrors no serving provider when the fallback is turned off', () => {
      pinGeminiPrimary('off');
      recordQuotaExhausted('gemini', 'Daily limit reached');
      const mirrored = readObserverHealth(join(paths.dataDir(), OBSERVER_HEALTH_FILENAME))!.quotaCooldown!;
      expect(mirrored.servingProvider).toBeUndefined();
    });

    it('names the recovered primary once the fallback holds and the primary clears', () => {
      const healthFile = join(paths.dataDir(), OBSERVER_HEALTH_FILENAME);
      pinGeminiPrimary('claude');
      recordQuotaExhausted('gemini', 'Daily limit reached', undefined, Date.now() - 1000);
      recordQuotaExhausted('claude', 'Weekly limit reached');
      expect(readObserverHealth(healthFile)!.quotaCooldown!.servingProvider).toBeUndefined();
      clearQuotaCooldown('gemini');
      const mirrored = readObserverHealth(healthFile)!.quotaCooldown!;
      expect(mirrored.provider).toBe('claude');
      expect(mirrored.servingProvider).toBe('gemini');
      expect(renderObserverQuotaCooldownNotice(readObserverHealth(healthFile)!)).not.toMatch(/paused|restart/i);
    });

    it('never offers a provider as its own fallback', () => {
      pinGeminiPrimary('claude');
      expect(quotaFallbackTarget('gemini')).toBe('claude');
      expect(quotaFallbackTarget('claude')).toBeNull();
    });
  });
});
