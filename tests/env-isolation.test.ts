import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, spyOn } from 'bun:test';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  envFilePath,
  loadMemIndexEnv,
  saveMemIndexEnv,
  buildIsolatedEnv,
  buildIsolatedEnvWithFreshOAuth,
} from '../src/shared/EnvManager.js';
import { logger } from '../src/utils/logger.js';
import { sanitizeEnv } from '../src/supervisor/env-sanitizer.js';
import * as oauthToken from '../src/shared/oauth-token.js';
import { SettingsDefaultsManager } from '../src/shared/SettingsDefaultsManager.js';
import { paths, CLAUDE_CONFIG_DIR, DEFAULT_CLAUDE_CONFIG_DIR, MARKETPLACE_ROOT } from '../src/shared/paths.js';
import { createRequire } from 'module';
const requireCjs = createRequire(import.meta.url);
const { findViolations } = requireCjs('../scripts/check-spawn-env-discipline.cjs') as {
  findViolations: () => Array<{ file: string; line: number }>;
};

const TEST_DATA_DIR = fs.mkdtempSync(join(tmpdir(), 'memindex-env-isolation-'));
const TEST_ENV_FILE = join(TEST_DATA_DIR, '.env');
const ORIGINAL_ENV_FILE = process.env.MEMINDEX_ENV_FILE;

const ORIGINAL_BASE_URL = process.env.ANTHROPIC_BASE_URL;
const ORIGINAL_API_KEY = process.env.ANTHROPIC_API_KEY;
const ORIGINAL_AUTH_TOKEN = process.env.ANTHROPIC_AUTH_TOKEN;
const ORIGINAL_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN;

function clearEnvFile(): void {
  if (fs.existsSync(TEST_ENV_FILE)) {
    fs.unlinkSync(TEST_ENV_FILE);
  }
}

function clearAnthropicEnv(): void {
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
}

function restoreOriginalEnv(): void {
  if (ORIGINAL_BASE_URL === undefined) {
    delete process.env.ANTHROPIC_BASE_URL;
  } else {
    process.env.ANTHROPIC_BASE_URL = ORIGINAL_BASE_URL;
  }
  if (ORIGINAL_API_KEY === undefined) {
    delete process.env.ANTHROPIC_API_KEY;
  } else {
    process.env.ANTHROPIC_API_KEY = ORIGINAL_API_KEY;
  }
  if (ORIGINAL_AUTH_TOKEN === undefined) {
    delete process.env.ANTHROPIC_AUTH_TOKEN;
  } else {
    process.env.ANTHROPIC_AUTH_TOKEN = ORIGINAL_AUTH_TOKEN;
  }
  if (ORIGINAL_OAUTH_TOKEN === undefined) {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  } else {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = ORIGINAL_OAUTH_TOKEN;
  }
}

describe('Issue #2375: ANTHROPIC_BASE_URL env-var isolation', () => {
  beforeAll(() => {
    fs.mkdirSync(TEST_DATA_DIR, { recursive: true, mode: 0o700 });
    process.env.MEMINDEX_ENV_FILE = TEST_ENV_FILE;
    expect(envFilePath()).toBe(TEST_ENV_FILE);
  });

  afterAll(() => {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
    if (ORIGINAL_ENV_FILE === undefined) {
      delete process.env.MEMINDEX_ENV_FILE;
    } else {
      process.env.MEMINDEX_ENV_FILE = ORIGINAL_ENV_FILE;
    }
  });

  beforeEach(() => {
    clearEnvFile();
    clearAnthropicEnv();
  });

  afterEach(() => {
    clearEnvFile();
    restoreOriginalEnv();
  });

  it('leaked ANTHROPIC_BASE_URL is stripped from isolatedEnv', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://shouldnotleak.example';

    const result = buildIsolatedEnv();

    expect(result.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('~/.memindex/.env BASE_URL + AUTH_TOKEN reaches isolatedEnv', () => {
    fs.writeFileSync(
      TEST_ENV_FILE,
      'ANTHROPIC_BASE_URL=https://gateway.example\nANTHROPIC_AUTH_TOKEN=test-token\n',
      { mode: 0o600 },
    );

    const result = buildIsolatedEnv();

    expect(result.ANTHROPIC_BASE_URL).toBe('https://gateway.example');
    expect(result.ANTHROPIC_AUTH_TOKEN).toBe('test-token');
  });

  it('reads the first key of a BOM-prefixed .env (Notepad / PowerShell "UTF-8")', () => {
    fs.writeFileSync(
      TEST_ENV_FILE,
      '\uFEFFANTHROPIC_BASE_URL=https://gateway.example\nANTHROPIC_AUTH_TOKEN=test-token\n',
      { mode: 0o600 },
    );

    const result = buildIsolatedEnv();

    expect(result.ANTHROPIC_BASE_URL).toBe('https://gateway.example');
    expect(result.ANTHROPIC_AUTH_TOKEN).toBe('test-token');
  });

  it('saveMemIndexEnv narrows an existing permissive .env to owner-only atomically', () => {
    // A pre-existing world-readable .env must not stay readable while new keys
    // land: the write goes through the atomic writer with the mode from the
    // first byte, and the previous contents survive-or-replace whole.
    fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-old\n', { mode: 0o644 });
    try { fs.chmodSync(TEST_ENV_FILE, 0o644); } catch { /* Windows: mode is a no-op */ }
    const inodeBefore = fs.statSync(TEST_ENV_FILE).ino;

    saveMemIndexEnv({ GEMINI_API_KEY: 'gemini-key' });

    if (process.platform !== 'win32') {
      expect(fs.statSync(TEST_ENV_FILE).mode & 0o777).toBe(0o600);
      // A new inode means the file was replaced by rename, not truncated in place
      // (a truncate-write keeps the inode and the old permissive window).
      expect(fs.statSync(TEST_ENV_FILE).ino).not.toBe(inodeBefore);
    }
    expect(loadMemIndexEnv()).toMatchObject({ ANTHROPIC_API_KEY: 'sk-ant-old', GEMINI_API_KEY: 'gemini-key' });
    // No temp residue from the atomic write.
    expect(fs.readdirSync(TEST_DATA_DIR).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('leaked process.env BASE_URL never reaches the OAuth-skip predicate', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://leaked-from-shell.example';

    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken');
    try {
      const result = await buildIsolatedEnvWithFreshOAuth();
      expect(result.ANTHROPIC_BASE_URL).toBeUndefined();
    } finally {
      oauthSpy.mockRestore();
    }
  });

  it('bare .env BASE_URL alone does not trigger OAuth fetch', async () => {
    fs.writeFileSync(
      TEST_ENV_FILE,
      'ANTHROPIC_BASE_URL=https://gateway.example\n',
      { mode: 0o600 },
    );

    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken');

    try {
      const result = await buildIsolatedEnvWithFreshOAuth();

      expect(result.ANTHROPIC_BASE_URL).toBe('https://gateway.example');
      expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      expect(oauthSpy).not.toHaveBeenCalled();
    } finally {
      oauthSpy.mockRestore();
    }
  });
});

describe('Issue #2357: CLAUDE_CODE_EFFORT_* env-var isolation', () => {
  const ORIGINAL_EFFORT = process.env.CLAUDE_CODE_EFFORT_LEVEL;
  const ORIGINAL_ALWAYS = process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT;

  afterEach(() => {
    if (ORIGINAL_EFFORT === undefined) delete process.env.CLAUDE_CODE_EFFORT_LEVEL;
    else process.env.CLAUDE_CODE_EFFORT_LEVEL = ORIGINAL_EFFORT;
    if (ORIGINAL_ALWAYS === undefined) delete process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT;
    else process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT = ORIGINAL_ALWAYS;
  });

  it('buildIsolatedEnv strips CLAUDE_CODE_EFFORT_LEVEL via BLOCKED_ENV_VARS (layer 1)', () => {
    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'MAX';
    process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT = 'true';

    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(result.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT).toBeUndefined();
  });

  it('sanitizeEnv(buildIsolatedEnv()) strips CLAUDE_CODE_EFFORT_LEVEL (both layers)', () => {
    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'MAX';

    const result = sanitizeEnv(buildIsolatedEnv());

    expect(result.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
  });

  it('sanitizeEnv alone strips CLAUDE_CODE_EFFORT_LEVEL via the CLAUDE_CODE_* prefix (layer 2)', () => {
    const result = sanitizeEnv({ CLAUDE_CODE_EFFORT_LEVEL: 'MAX', PATH: '/usr/bin' });

    expect(result.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(result.PATH).toBe('/usr/bin');
  });
});

describe('spawn-env discipline (CI guard)', () => {
  it('no spawn site hands raw process.env to a child without sanitizeEnv', () => {
    const violations = findViolations();
    expect(violations).toEqual([]);
  });
});

describe('#2753: buildIsolatedEnv resolves CLAUDE_CONFIG_DIR for the SDK subprocess only', () => {
  let loadFromFileSpy: ReturnType<typeof spyOn> | undefined;

  function stubConfigDirSetting(value: string): void {
    loadFromFileSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(
      () => ({ ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_CLAUDE_CONFIG_DIR: value }) as any
    );
  }

  afterEach(() => {
    loadFromFileSpy?.mockRestore();
    loadFromFileSpy = undefined;
  });

  it('the MEMINDEX_CLAUDE_CONFIG_DIR setting wins over the frozen CLAUDE_CONFIG_DIR fallback', () => {
    stubConfigDirSetting('/tmp/from-setting');

    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/from-setting');
    expect(result.CLAUDE_CONFIG_DIR).not.toBe(CLAUDE_CONFIG_DIR);
  });

  function withProcessEnvConfigDir(value: string | undefined, run: () => void): void {
    const originalProcessEnvConfigDir = process.env.CLAUDE_CONFIG_DIR;
    if (value === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = value;
    }
    try {
      run();
    } finally {
      if (originalProcessEnvConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = originalProcessEnvConfigDir;
      }
    }
  }

  it('#4149: with the setting empty and nothing exported, the SDK subprocess gets NO CLAUDE_CONFIG_DIR', () => {
    stubConfigDirSetting('');

    withProcessEnvConfigDir(undefined, () => {
      expect(buildIsolatedEnv().CLAUDE_CONFIG_DIR).toBeUndefined();
    });
  });

  it('#4149: with the setting empty, an explicit CLAUDE_CONFIG_DIR export of the default dir is still stamped', () => {
    stubConfigDirSetting('');

    withProcessEnvConfigDir(DEFAULT_CLAUDE_CONFIG_DIR, () => {
      const result = buildIsolatedEnv();

      expect(result.CLAUDE_CONFIG_DIR).toBeDefined();
      expect(result.CLAUDE_CONFIG_DIR).toBe(oauthToken.resolveEffectiveClaudeConfigDir(''));
    });
  });

  it('#4149: an empty CLAUDE_CONFIG_DIR export counts as unset, as it does for Claude Code', () => {
    stubConfigDirSetting('');

    withProcessEnvConfigDir('', () => {
      expect(buildIsolatedEnv().CLAUDE_CONFIG_DIR).toBeUndefined();
    });
  });

  it('#4149: stamps NO CLAUDE_CONFIG_DIR on the SDK subprocess for a default-profile setting', () => {
    stubConfigDirSetting('~/.claude');

    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('#4149: a default-dir SETTING deletes a blanket-copied process.env.CLAUDE_CONFIG_DIR', () => {
    stubConfigDirSetting(DEFAULT_CLAUDE_CONFIG_DIR);

    withProcessEnvConfigDir(DEFAULT_CLAUDE_CONFIG_DIR, () => {
      expect(buildIsolatedEnv().CLAUDE_CONFIG_DIR).toBeUndefined();
    });
  });

  it('never touches the worker\'s own paths.CLAUDE_CONFIG_DIR / MARKETPLACE_ROOT module constants, nor the real process.env.CLAUDE_CONFIG_DIR', () => {
    const beforeConfigDir = CLAUDE_CONFIG_DIR;
    const beforeMarketplaceRoot = MARKETPLACE_ROOT;
    const beforeProcessEnvConfigDir = process.env.CLAUDE_CONFIG_DIR;

    stubConfigDirSetting('/tmp/subprocess-only-override');
    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/subprocess-only-override');
    expect(CLAUDE_CONFIG_DIR).toBe(beforeConfigDir);
    expect(MARKETPLACE_ROOT).toBe(beforeMarketplaceRoot);
    expect(paths.supervisorRegistry()).toContain(paths.dataDir());
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(beforeProcessEnvConfigDir);
  });

  it('buildIsolatedEnvWithFreshOAuth(false) inherits the same CLAUDE_CONFIG_DIR resolution as buildIsolatedEnv', async () => {
    stubConfigDirSetting('/tmp/from-setting-via-fresh-oauth');

    const result = await buildIsolatedEnvWithFreshOAuth(false);

    expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/from-setting-via-fresh-oauth');
  });

  it('strips a trailing separator from a MEMINDEX_CLAUDE_CONFIG_DIR setting before stamping it onto the subprocess env', () => {
    stubConfigDirSetting('/tmp/from-setting-with-slash/');

    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/from-setting-with-slash');
  });
});

describe('proxy and beta settings kept only in Claude settings.json reach the observer', () => {
  const PASSED = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'];
  const saved: Record<string, string | undefined> = {};
  let configDir: string;
  let loadFromFileSpy: ReturnType<typeof spyOn> | undefined;

  function writeClaudeSettings(env: Record<string, unknown>): void {
    fs.writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ env, model: 'x' }));
  }

  beforeEach(() => {
    for (const key of PASSED) { saved[key] = process.env[key]; delete process.env[key]; }
    configDir = fs.mkdtempSync(join(tmpdir(), 'memindex-claude-settings-'));
    loadFromFileSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(
      () => ({ ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_CLAUDE_CONFIG_DIR: configDir }) as any
    );
  });

  afterEach(() => {
    loadFromFileSpy?.mockRestore();
    loadFromFileSpy = undefined;
    for (const key of PASSED) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('a proxy set only in settings.json env reaches the observer env', () => {
    writeClaudeSettings({ HTTPS_PROXY: 'http://proxy.test:3128', http_proxy: 'http://proxy.test:3128', NO_PROXY: 'localhost,127.0.0.1' });

    const result = buildIsolatedEnv();

    expect(result.HTTPS_PROXY).toBe('http://proxy.test:3128');
    expect(result.http_proxy).toBe('http://proxy.test:3128');
    expect(result.NO_PROXY).toBe('localhost,127.0.0.1');
  });

  it('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS from settings.json survives the spawn sanitizer', () => {
    writeClaudeSettings({ CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: 1 });

    const result = sanitizeEnv(buildIsolatedEnv());

    expect(result.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBe('1');
  });

  it('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS from the process env survives the spawn sanitizer', () => {
    process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = '1';

    const result = sanitizeEnv(buildIsolatedEnv());

    expect(result.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBe('1');
  });

  it('a value already in the process env wins, whatever the letter case of the name', () => {
    process.env.https_proxy = 'http://from-process.test:1';
    writeClaudeSettings({ HTTPS_PROXY: 'http://from-settings.test:2' });

    const result = buildIsolatedEnv();

    expect(result.https_proxy).toBe('http://from-process.test:1');
    expect(result.HTTPS_PROXY).toBeUndefined();
  });

  it('passes proxy settings without passing unrelated settings.json env variables', () => {
    writeClaudeSettings({
      HTTPS_PROXY: 'http://proxy.test:3128',
      ANTHROPIC_AUTH_TOKEN: 'secret-token',
      ANTHROPIC_BASE_URL: 'https://gateway.example',
      MY_OWN_VAR: 'yes',
      CLAUDE_CODE_EFFORT_LEVEL: 'high',
      NODE_USE_ENV_PROXY: '1',
      ALL_PROXY: 'socks5://other.test:1080',
    });

    const result = buildIsolatedEnv();

    expect(result.HTTPS_PROXY).toBe('http://proxy.test:3128');
    expect(result.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(result.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(result.MY_OWN_VAR).toBeUndefined();
    expect(result.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(result.NODE_USE_ENV_PROXY).toBe('1');
    expect(result.ALL_PROXY).toBe('socks5://other.test:1080');
  });

  it('a missing, broken or env-less settings.json changes nothing', () => {
    expect(() => buildIsolatedEnv()).not.toThrow();
    fs.writeFileSync(join(configDir, 'settings.json'), '{ not json');
    expect(buildIsolatedEnv().HTTPS_PROXY).toBeUndefined();
    fs.writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ env: ['HTTPS_PROXY'] }));
    expect(buildIsolatedEnv().HTTPS_PROXY).toBeUndefined();
  });

  it('a malformed settings.json is skipped without writing its contents to the log', () => {
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      fs.writeFileSync(join(configDir, 'settings.json'), '{"env":{"HTTPS_PROXY":"http://user:hunter2pw@proxy.test:3128" oops');

      expect(buildIsolatedEnv().HTTPS_PROXY).toBeUndefined();

      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('hunter2pw');
    } finally {
      warn.mockRestore();
    }
  });
});


/**
 * #6319 — when the credential store held no usable login, the read was logged
 * only at DEBUG, so the INFO log went quiet while every observer call answered
 * "Not logged in". It is a WARN now whenever the child will run on the CLI's
 * own login, and the spawn notes why for the session notice.
 */
describe('#6319: a stored login the observer cannot use is loud', () => {
  const UNREADABLE = 'No Claude Code login could be read for the observer';
  const absentStore: oauthToken.OAuthTokenResult = { kind: 'absent', reason: 'The credential store holds no Claude Code login (macOS keychain service "Claude Code-credentials", account=finn)' };
  const endedStore: oauthToken.OAuthTokenResult = { kind: 'expired', reason: 'The Claude Code login stored in this credential store has ended (loginEnded=time_limit)', loginEnded: 'time_limit' };

  beforeAll(() => {
    fs.mkdirSync(TEST_DATA_DIR, { recursive: true, mode: 0o700 });
    process.env.MEMINDEX_ENV_FILE = TEST_ENV_FILE;
  });

  afterAll(() => {
    if (ORIGINAL_ENV_FILE === undefined) delete process.env.MEMINDEX_ENV_FILE;
    else process.env.MEMINDEX_ENV_FILE = ORIGINAL_ENV_FILE;
  });

  beforeEach(() => {
    clearEnvFile();
    clearAnthropicEnv();
  });

  afterEach(() => {
    clearEnvFile();
    restoreOriginalEnv();
  });

  async function spawnWith(store: oauthToken.OAuthTokenResult) {
    const warnSpy = spyOn(logger, 'warn');
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(store);
    // An expired result writes the stale-login marker; keep it out of the
    // shared data dir, where later SessionStart tests would read it.
    const dataDirSpy = spyOn(paths, 'dataDir').mockImplementation(() => TEST_DATA_DIR);
    try {
      let unusableLogin: string | null = null;
      const env = await buildIsolatedEnvWithFreshOAuth(true, { onUnusableLogin: reason => { unusableLogin = reason; } });
      const warnings = warnSpy.mock.calls.map(call => String(call[1]));
      return { env, warnings, unusableLogin };
    } finally {
      dataDirSpy.mockRestore();
      oauthSpy.mockRestore();
      warnSpy.mockRestore();
    }
  }

  it('an absent login is a WARN with the reason and the setup-token remedy, and is noted for the notice', async () => {
    const { env, warnings, unusableLogin } = await spawnWith(absentStore);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    const warning = warnings.find(message => message.includes(UNREADABLE));
    expect(warning).toContain(absentStore.reason);
    expect(warning).toContain('claude setup-token');
    expect(warning).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(unusableLogin).toBe(absentStore.reason);
  });

  it('no such WARN when the .env API key stands in for the missing login', async () => {
    fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-standin\n', { mode: 0o600 });
    const { env, warnings, unusableLogin } = await spawnWith(absentStore);
    expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-standin');
    expect(warnings.some(message => message.includes(UNREADABLE))).toBe(false);
    expect(unusableLogin).toBeNull();
  });

  it('an ended login is noted too, and keeps the .env key a subscription stand-in can use', async () => {
    const alone = await spawnWith(endedStore);
    expect(alone.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(alone.unusableLogin).toBe(endedStore.reason);

    // An ended login has no refresh token left, so the CLI cannot renew it
    // the way it renews a lapsed one: the key it would have billed stays.
    fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-standin\n', { mode: 0o600 });
    const standIn = await spawnWith(endedStore);
    expect(standIn.env.ANTHROPIC_API_KEY).toBe('sk-ant-standin');
    expect(standIn.unusableLogin).toBeNull();
  });

  it('a spawn that finds the login reports nothing', async () => {
    const { env, warnings, unusableLogin } = await spawnWith({ kind: 'present', token: 'store-token', source: 'keychain' });
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('store-token');
    expect(warnings.some(message => message.includes(UNREADABLE))).toBe(false);
    expect(unusableLogin).toBeNull();
  });

  it('a lapsed (not ended) login is left to the CLI refresh and is not reported', async () => {
    const { unusableLogin } = await spawnWith({ kind: 'expired', reason: 'The Claude Code login in the credential store has expired', expiresAt: 1 });
    expect(unusableLogin).toBeNull();
  });
});
