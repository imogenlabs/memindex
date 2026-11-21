import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from 'bun:test';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import { createHash } from 'crypto';
import { join } from 'path';
import { homedir } from 'os';
import {
  readClaudeOAuthToken,
  decodeJwtExpMs,
  writeStaleMarker,
  clearStaleMarker,
  readStaleMarker,
  resolveEffectiveClaudeConfigDir,
  resolveClaudeCredentialProfile,
  deriveMacKeychainServiceName,
  readMacOsKeychain,
  readLinuxLibsecret,
  readClaudeCredentialsFile,
  sanitizeMacOsKeychainAccount,
} from '../../src/shared/oauth-token.js';
import { paths, CLAUDE_CONFIG_DIR, DEFAULT_CLAUDE_CONFIG_DIR } from '../../src/shared/paths.js';
import { buildIsolatedEnvWithFreshOAuth } from '../../src/shared/EnvManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { logger } from '../../src/utils/logger.js';

const ORIGINAL_EXEC_FILE = childProcess.execFile;
const ORIGINAL_PLATFORM = process.platform;
const ORIGINAL_ENV_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN;
const ORIGINAL_DATA_DIR = process.env.MEMINDEX_DATA_DIR;

let dataDirSpy: ReturnType<typeof spyOn> | undefined;
let settingsSpy: ReturnType<typeof spyOn> | undefined;
let tempDir: string;

function isolatedConfigDir(): string {
  return join(tempDir, 'claude-config');
}

function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value, configurable: true });
}

function restorePlatform(): void {
  Object.defineProperty(process, 'platform', { value: ORIGINAL_PLATFORM, configurable: true });
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(join(fs.realpathSync(require('os').tmpdir()), 'memindex-oauth-test-'));
  dataDirSpy = spyOn(paths, 'dataDir').mockImplementation(() => tempDir);
  const settingsPath = join(tempDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CLAUDE_CONFIG_DIR: isolatedConfigDir() }));
  settingsSpy = spyOn(paths, 'settings').mockImplementation(() => settingsPath);
});

afterEach(() => {
  dataDirSpy?.mockRestore();
  settingsSpy?.mockRestore();
  settingsSpy = undefined;
  restorePlatform();
  if (ORIGINAL_ENV_TOKEN === undefined) {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  } else {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = ORIGINAL_ENV_TOKEN;
  }
  if (ORIGINAL_DATA_DIR === undefined) {
    delete process.env.MEMINDEX_DATA_DIR;
  } else {
    process.env.MEMINDEX_DATA_DIR = ORIGINAL_DATA_DIR;
  }
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
  }
});

describe('decodeJwtExpMs', () => {
  it('returns undefined for non-JWT tokens', () => {
    expect(decodeJwtExpMs('sk-ant-oat01-bare-token')).toBeUndefined();
    expect(decodeJwtExpMs('not.a.jwt.really')).toBeUndefined();
    expect(decodeJwtExpMs('')).toBeUndefined();
  });

  it('extracts exp claim from a real JWT and converts seconds to ms', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ exp: 9999999999 })).toString('base64url');
    const signature = 'sig';
    const jwt = `${header}.${payload}.${signature}`;
    expect(decodeJwtExpMs(jwt)).toBe(9999999999 * 1000);
  });

  it('returns undefined when JWT payload has no exp claim', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'user' })).toString('base64url');
    const jwt = `${header}.${payload}.sig`;
    expect(decodeJwtExpMs(jwt)).toBeUndefined();
  });

  it('returns undefined for malformed JWT', () => {
    expect(decodeJwtExpMs('not-base64.not-base64.sig')).toBeUndefined();
  });
});

describe('marker file scheme', () => {
  it('writeStaleMarker creates the marker file with the reason', () => {
    writeStaleMarker('token expired at 2026-01-01');
    const markerPath = join(tempDir, 'oauth-stale.marker');
    expect(fs.existsSync(markerPath)).toBe(true);
    expect(fs.readFileSync(markerPath, 'utf-8')).toBe('token expired at 2026-01-01');
  });

  it('readStaleMarker returns undefined when no marker exists', () => {
    expect(readStaleMarker()).toBeUndefined();
  });

  it('readStaleMarker returns the reason after writeStaleMarker', () => {
    writeStaleMarker('refresh me');
    expect(readStaleMarker()).toBe('refresh me');
  });

  it('clearStaleMarker removes an existing marker', () => {
    writeStaleMarker('temporary');
    expect(readStaleMarker()).toBe('temporary');
    clearStaleMarker();
    expect(readStaleMarker()).toBeUndefined();
  });

  it('clearStaleMarker is a no-op when no marker exists', () => {
    expect(() => clearStaleMarker()).not.toThrow();
  });
});

describe('readClaudeOAuthToken — env-fallback branch', () => {
  beforeEach(() => {
    setPlatform('aix' as NodeJS.Platform);
  });

  it('returns absent when no env token is set', async () => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const result = await readClaudeOAuthToken();
    expect(result.kind).toBe('absent');
    if (result.kind === 'absent') {
      expect(result.reason).toContain('Unsupported platform');
    }
  });

  it('returns present (env-fallback) when env token is set and not expired', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-fallback';
    const result = await readClaudeOAuthToken();
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('sk-ant-oat01-fallback');
      expect(result.source).toBe('env-fallback');
    }
  });

  it('returns expired when env token JWT exp claim is in the past', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url');
    const expiredJwt = `${header}.${payload}.sig`;
    process.env.CLAUDE_CODE_OAUTH_TOKEN = expiredJwt;
    const result = await readClaudeOAuthToken();
    expect(result.kind).toBe('expired');
    if (result.kind === 'expired') {
      expect(result.reason).toContain('expired');
      expect(result.expiresAt).toBe(1000);
    }
  });

  it('returns expired when sidecar metadata indicates env token is stale', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-bare';
    const sidecarPath = join(tempDir, 'oauth-token-meta.json');
    const stalePastMs = Date.now() - 60 * 60 * 1000;
    fs.writeFileSync(sidecarPath, JSON.stringify({ expiresAt: stalePastMs }));
    const result = await readClaudeOAuthToken();
    expect(result.kind).toBe('expired');
    if (result.kind === 'expired') {
      expect(result.expiresAt).toBe(stalePastMs);
    }
  });

  it('returns present when sidecar expiresAt is in the future', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-bare';
    const sidecarPath = join(tempDir, 'oauth-token-meta.json');
    const futureMs = Date.now() + 60 * 60 * 1000;
    fs.writeFileSync(sidecarPath, JSON.stringify({ expiresAt: futureMs }));
    const result = await readClaudeOAuthToken();
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.expiresAt).toBe(futureMs);
      expect(result.source).toBe('env-fallback');
    }
  });
});

describe('readClaudeOAuthToken — long-lived token in the data folder .env', () => {
  const originalEnvFile = process.env.MEMINDEX_ENV_FILE;

  beforeEach(() => {
    setPlatform('aix' as NodeJS.Platform);
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    process.env.MEMINDEX_ENV_FILE = join(tempDir, '.env');
  });

  afterEach(() => {
    if (originalEnvFile === undefined) delete process.env.MEMINDEX_ENV_FILE;
    else process.env.MEMINDEX_ENV_FILE = originalEnvFile;
  });

  it('uses CLAUDE_CODE_OAUTH_TOKEN from the .env when nothing else signs the worker in', async () => {
    fs.writeFileSync(join(tempDir, '.env'), 'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-from-dotenv\n');
    const result = await readClaudeOAuthToken();
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('sk-ant-oat01-from-dotenv');
      expect(result.source).toBe('env-fallback');
    }
  });

  it('prefers a token set in the environment over the .env', async () => {
    fs.writeFileSync(join(tempDir, '.env'), 'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-from-dotenv\n');
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-from-env';
    const result = await readClaudeOAuthToken();
    expect(result.kind === 'present' && result.token).toBe('sk-ant-oat01-from-env');
  });

  it('refuses an expired token from the .env and says where it came from', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url');
    fs.writeFileSync(join(tempDir, '.env'), `CLAUDE_CODE_OAUTH_TOKEN=${header}.${payload}.sig\n`);
    const result = await readClaudeOAuthToken();
    expect(result.kind).toBe('expired');
    if (result.kind === 'expired') expect(result.reason).toContain('data folder .env');
  });

  it('hands the .env token to the observer process', async () => {
    fs.writeFileSync(join(tempDir, '.env'), 'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-from-dotenv\n');
    const env = await buildIsolatedEnvWithFreshOAuth();
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-from-dotenv');
  });
});

describe('readClaudeOAuthToken — macOS keychain branch', () => {
  it('on macOS, falls back to env when keychain access fails or returns nothing', async () => {
    if (process.platform !== 'darwin') {
      return;
    }
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-test-fallback';
    setPlatform('darwin');
    const result = await readClaudeOAuthToken();
    expect(['present', 'expired', 'absent']).toContain(result.kind);
    if (result.kind === 'present') {
      expect(result.token.length).toBeGreaterThan(0);
      expect(['keychain', 'credentials-file', 'env-fallback']).toContain(result.source);
    }
  });
});

describe('readClaudeOAuthToken — Linux branch', () => {
  it('on linux without secret-tool, returns absent gracefully', async () => {
    if (process.platform !== 'linux') return;
    setPlatform('linux');
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const result = await readClaudeOAuthToken();
    expect(['present', 'expired', 'absent']).toContain(result.kind);
  });
});

describe('readClaudeOAuthToken — Windows branch', () => {
  it('on win32 without keychain entry, returns absent or env-fallback', async () => {
    if (process.platform !== 'win32') return;
    setPlatform('win32');
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const result = await readClaudeOAuthToken();
    expect(['present', 'expired', 'absent']).toContain(result.kind);
    if (result.kind === 'absent') {
      expect(result.reason).not.toContain('Windows Credential Manager read failed');
      expect(result.reason).toContain('Windows Credential Manager has no entry');
    }
  });
});

describe('buildIsolatedEnvWithFreshOAuth — absent token clears stale marker', () => {
  beforeEach(() => {
    setPlatform('aix' as NodeJS.Platform);
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  });

  it('clears a pre-existing stale marker when token is absent', async () => {
    writeStaleMarker('left over from previous run');
    expect(readStaleMarker()).toBe('left over from previous run');

    const origAnthropicKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      await buildIsolatedEnvWithFreshOAuth(true);
    } finally {
      if (origAnthropicKey !== undefined) {
        process.env.ANTHROPIC_API_KEY = origAnthropicKey;
      }
    }

    expect(readStaleMarker()).toBeUndefined();
  });
});

describe('resolveEffectiveClaudeConfigDir (#2753)', () => {
  it('returns the trimmed setting when it is non-empty', () => {
    expect(resolveEffectiveClaudeConfigDir('/custom/config/dir')).toBe('/custom/config/dir');
    expect(resolveEffectiveClaudeConfigDir('  /padded/dir  ')).toBe('/padded/dir');
  });

  it('falls through to the frozen CLAUDE_CONFIG_DIR for an empty, whitespace-only, or absent setting', () => {
    expect(resolveEffectiveClaudeConfigDir('')).toBe(CLAUDE_CONFIG_DIR);
    expect(resolveEffectiveClaudeConfigDir('   ')).toBe(CLAUDE_CONFIG_DIR);
    expect(resolveEffectiveClaudeConfigDir(undefined)).toBe(CLAUDE_CONFIG_DIR);
  });

  it('expands a leading ~ to the same effective dir as the equivalent absolute path', () => {
    const absolute = join(homedir(), '.ccs', 'instances', 'epsilon');
    const tilde = '~/.ccs/instances/epsilon';

    const resolvedFromTilde = resolveEffectiveClaudeConfigDir(tilde);
    const resolvedFromAbsolute = resolveEffectiveClaudeConfigDir(absolute);

    expect(resolvedFromTilde).toBe(resolvedFromAbsolute);
    expect(resolvedFromTilde).toBe(absolute);
    expect(deriveMacKeychainServiceName(resolveClaudeCredentialProfile(tilde))).toBe(
      deriveMacKeychainServiceName(resolveClaudeCredentialProfile(absolute)),
    );
  });

  it('expands a padded "~/..." setting value (trim then expand, not expand then trim)', () => {
    const absolute = join(homedir(), '.ccs', 'instances', 'epsilon');
    expect(resolveEffectiveClaudeConfigDir('  ~/.ccs/instances/epsilon  ')).toBe(absolute);
  });

  it('strips a trailing separator so "~/.claude/" resolves to the bare default, not a suffixed dir', () => {
    const resolvedFromTildeSlash = resolveEffectiveClaudeConfigDir('~/.claude/');
    expect(resolvedFromTildeSlash).toBe(DEFAULT_CLAUDE_CONFIG_DIR);
    expect(deriveMacKeychainServiceName(resolveClaudeCredentialProfile('~/.claude/'))).toBe('Claude Code-credentials');
  });

  it('strips a trailing separator from an already-absolute setting value with a trailing slash', () => {
    const absoluteWithSlash = `${DEFAULT_CLAUDE_CONFIG_DIR}/`;
    const resolved = resolveEffectiveClaudeConfigDir(absoluteWithSlash);
    expect(resolved).toBe(DEFAULT_CLAUDE_CONFIG_DIR);
    expect(deriveMacKeychainServiceName(resolveClaudeCredentialProfile(absoluteWithSlash))).toBe('Claude Code-credentials');
  });

  it('strips a trailing separator so an instance dir with a trailing slash matches its no-slash suffix', () => {
    const noSlash = '/Users/fixture/.ccs/instances/alpha';
    const withSlash = `${noSlash}/`;
    const resolvedNoSlash = resolveEffectiveClaudeConfigDir(noSlash);
    const resolvedWithSlash = resolveEffectiveClaudeConfigDir(withSlash);
    expect(resolvedWithSlash).toBe(resolvedNoSlash);
    expect(deriveMacKeychainServiceName(resolveClaudeCredentialProfile(withSlash))).toBe(
      deriveMacKeychainServiceName(resolveClaudeCredentialProfile(noSlash)),
    );
  });
});

describe('deriveMacKeychainServiceName (#2753) — suffix-derivation table', () => {
  it('returns the bare "Claude Code-credentials" for the literal default config dir', () => {
    expect(deriveMacKeychainServiceName({ configDir: DEFAULT_CLAUDE_CONFIG_DIR, explicitConfigDir: false })).toBe('Claude Code-credentials');
  });

  const syntheticPathTable: Array<{ instance: string; configDir: string; suffix: string }> = [
    { instance: 'alpha', configDir: '/Users/fixture/.ccs/instances/alpha', suffix: 'b5a8552a' },
    { instance: 'beta', configDir: '/Users/fixture/.ccs/instances/beta', suffix: '3015b83d' },
    { instance: 'gamma', configDir: '/Users/fixture/.ccs/instances/gamma', suffix: '7b7d706d' },
    { instance: 'delta', configDir: '/Users/fixture/.ccs/instances/delta', suffix: '68589e81' },
    { instance: 'epsilon', configDir: '/Users/fixture/.ccs/instances/epsilon', suffix: '3b97a396' },
    { instance: 'zeta', configDir: '/Users/fixture/.ccs/instances/zeta', suffix: '0f9aecd2' },
  ];

  for (const { instance, configDir, suffix } of syntheticPathTable) {
    it(`suffixes ${instance} (${configDir}) as "Claude Code-credentials-${suffix}"`, () => {
      expect(deriveMacKeychainServiceName({ configDir, explicitConfigDir: true })).toBe(`Claude Code-credentials-${suffix}`);
    });
  }

  it('suffixes the default dir when it is explicitly configured', () => {
    const expectedSuffix = createHash('sha256').update(DEFAULT_CLAUDE_CONFIG_DIR).digest('hex').slice(0, 8);
    expect(deriveMacKeychainServiceName({ configDir: DEFAULT_CLAUDE_CONFIG_DIR, explicitConfigDir: true })).toBe(
      `Claude Code-credentials-${expectedSuffix}`,
    );
  });

  it('hashes the NFC form of the config dir, as Claude Code does', () => {
    const decomposedConfigDir = '/Users/josé/.claude-work';
    const composedConfigDir = '/Users/josé/.claude-work';
    expect(deriveMacKeychainServiceName({ configDir: decomposedConfigDir, explicitConfigDir: true })).toBe(
      deriveMacKeychainServiceName({ configDir: composedConfigDir, explicitConfigDir: true }),
    );
  });
});

describe('resolveClaudeCredentialProfile (#4149)', () => {
  const originalProcessEnvConfigDir = process.env.CLAUDE_CONFIG_DIR;

  afterEach(() => {
    if (originalProcessEnvConfigDir === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = originalProcessEnvConfigDir;
    }
  });

  it('empty setting, nothing exported: the default profile', () => {
    delete process.env.CLAUDE_CONFIG_DIR;
    expect(resolveClaudeCredentialProfile('').explicitConfigDir).toBe(false);
  });

  it('empty setting, CLAUDE_CONFIG_DIR exported as the default dir: explicit, like Claude Code', () => {
    process.env.CLAUDE_CONFIG_DIR = DEFAULT_CLAUDE_CONFIG_DIR;
    const profile = resolveClaudeCredentialProfile('');
    expect(profile.explicitConfigDir).toBe(true);
    expect(profile.configDir).toBe(resolveEffectiveClaudeConfigDir(''));
  });

  it('empty setting, CLAUDE_CONFIG_DIR exported as "": the default profile', () => {
    process.env.CLAUDE_CONFIG_DIR = '';
    expect(resolveClaudeCredentialProfile('').explicitConfigDir).toBe(false);
  });

  it('a setting naming the default dir is the default profile even when CLAUDE_CONFIG_DIR is exported', () => {
    process.env.CLAUDE_CONFIG_DIR = '/Users/someone/.claude-work';
    expect(resolveClaudeCredentialProfile('~/.claude')).toEqual({
      configDir: DEFAULT_CLAUDE_CONFIG_DIR,
      explicitConfigDir: false,
    });
  });

  it('a setting naming any other dir is explicit', () => {
    delete process.env.CLAUDE_CONFIG_DIR;
    expect(resolveClaudeCredentialProfile('/custom/config/dir')).toEqual({
      configDir: '/custom/config/dir',
      explicitConfigDir: true,
    });
  });
});

describe('readMacOsKeychain with an injected execImpl (#2753)', () => {
  it('retries the explicit login keychain after a search-list miss without logging the credential', async () => {
    const serviceName = deriveMacKeychainServiceName({ configDir: '/profiles/isolated', explicitConfigDir: true });
    const token = 'sk-ant-oat01-login-retry-fixture';
    const payload = JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: Date.now() + 60_000 } });
    const loginKeychain = join(homedir(), 'Library', 'Keychains', 'login.keychain-db');
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    const info = spyOn(logger, 'info').mockImplementation(() => {});
    const calls: string[][] = [];
    const execImpl = mock(async (command: string, args: string[], options: { timeout: number }) => {
      expect(command).toBe('security');
      expect(options.timeout).toBe(5000);
      expect(args.slice(0, 6)).toEqual(['find-generic-password', '-s', serviceName, '-a', 'claude-code-user', '-w']);
      calls.push(args);
      if (args.length === 6) throw Object.assign(new Error('Credential lookup failed'), { stderr: Buffer.from('security: item not found') });
      expect(args).toEqual(['find-generic-password', '-s', serviceName, '-a', 'claude-code-user', '-w', loginKeychain]);
      return { stdout: payload, stderr: '' };
    });
    try {
      expect(await readMacOsKeychain(serviceName, execImpl as any, 'profile user')).toMatchObject({ kind: 'present', token, source: 'keychain' });
      expect(calls).toHaveLength(2);
      expect(JSON.stringify([...warn.mock.calls, ...info.mock.calls])).not.toContain(token);
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });

  it('does not retry the login keychain after permission errors or timeouts', async () => {
    for (const message of ['User interaction is not allowed', 'security timed out']) {
      const execImpl = mock(async () => { throw new Error(message); });
      expect(await readMacOsKeychain('Claude Code-credentials', execImpl as any)).toMatchObject({ kind: 'absent' });
      expect(execImpl).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the credentials-file fallback when both login keychain lookups miss', async () => {
    setPlatform('darwin');
    const configDir = isolatedConfigDir();
    fs.mkdirSync(configDir);
    const token = 'sk-ant-oat01-file-after-retry-fixture';
    fs.writeFileSync(join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: Date.now() + 60_000 } }));
    const execImpl = mock(async () => { throw new Error('The specified item could not be found in the keychain.'); });
    expect(await readClaudeOAuthToken(execImpl as any)).toMatchObject({ kind: 'present', token, source: 'credentials-file' });
    expect(execImpl).toHaveBeenCalledTimes(2);
  });

  it('the default service name returns absent while a per-config-dir suffixed service name returns present ("default item empty, instance item valid")', async () => {
    const instanceServiceName = deriveMacKeychainServiceName({
      configDir: '/Users/fixture/.ccs/instances/alpha',
      explicitConfigDir: true,
    });
    const futureExpiresAt = Date.now() + 60 * 60 * 1000;
    const instancePayload = JSON.stringify({
      claudeAiOauth: { accessToken: 'sk-ant-oat01-instance-token', expiresAt: futureExpiresAt },
    });

    const fakeExecImpl = mock((_cmd: string, args: readonly string[]) => {
      const serviceArgIndex = args.indexOf('-s');
      const serviceName = serviceArgIndex >= 0 ? args[serviceArgIndex + 1] : undefined;
      if (serviceName === instanceServiceName) {
        return Promise.resolve({ stdout: instancePayload, stderr: '' });
      }
      return Promise.reject(new Error(
        'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'
      ));
    }) as any;

    const defaultResult = await readMacOsKeychain('Claude Code-credentials', fakeExecImpl);
    expect(defaultResult.kind).toBe('absent');

    const instanceResult = await readMacOsKeychain(instanceServiceName, fakeExecImpl);
    expect(instanceResult.kind).toBe('present');
    if (instanceResult.kind === 'present') {
      expect(instanceResult.token).toBe('sk-ant-oat01-instance-token');
      expect(instanceResult.source).toBe('keychain');
      expect(instanceResult.expiresAt).toBe(futureExpiresAt);
    }

    expect(fakeExecImpl).toHaveBeenCalledTimes(3);
  });
});

describe('readClaudeOAuthToken (#2753) — darwin dispatch wires the derived service name through', () => {
  let settingsPathSpy: ReturnType<typeof spyOn> | undefined;

  beforeEach(() => {
    setPlatform('darwin');
  });

  afterEach(() => {
    settingsPathSpy?.mockRestore();
    settingsPathSpy = undefined;
  });

  function stubSettingsFile(configDirSetting: string): void {
    const settingsPath = join(tempDir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CLAUDE_CONFIG_DIR: configDirSetting }));
    settingsPathSpy = spyOn(paths, 'settings').mockImplementation(() => settingsPath);
  }

  function fakeExecFor(expectedServiceName: string, payload: string): any {
    return mock((_cmd: string, args: readonly string[]) => {
      const serviceArgIndex = args.indexOf('-s');
      const serviceName = serviceArgIndex >= 0 ? args[serviceArgIndex + 1] : undefined;
      if (serviceName === expectedServiceName) {
        return Promise.resolve({ stdout: payload, stderr: '' });
      }
      return Promise.reject(new Error(`unexpected keychain service name: ${serviceName}`));
    });
  }

  it('passes deriveMacKeychainServiceName(effectiveConfigDir) through — not the bare default — when the setting is non-empty', async () => {
    const instanceConfigDir = '/Users/fixture/.ccs/instances/alpha';
    stubSettingsFile(instanceConfigDir);
    const expectedServiceName = deriveMacKeychainServiceName(resolveClaudeCredentialProfile(instanceConfigDir));
    expect(expectedServiceName).not.toBe('Claude Code-credentials');

    const futureExpiresAt = Date.now() + 60 * 60 * 1000;
    const payload = JSON.stringify({
      claudeAiOauth: { accessToken: 'sk-ant-oat01-wired-token', expiresAt: futureExpiresAt },
    });
    const fakeExecImpl = fakeExecFor(expectedServiceName, payload);

    const result = await readClaudeOAuthToken(fakeExecImpl);

    expect(fakeExecImpl).toHaveBeenCalledTimes(1);
    const callArgs = fakeExecImpl.mock.calls[0][1] as string[];
    expect(callArgs).toContain(expectedServiceName);
    expect(callArgs).not.toContain('Claude Code-credentials');
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('sk-ant-oat01-wired-token');
      expect(result.source).toBe('keychain');
    }
  });

  it('falls through to deriveMacKeychainServiceName(CLAUDE_CONFIG_DIR) when the setting is empty', async () => {
    stubSettingsFile('');
    const expectedServiceName = deriveMacKeychainServiceName(resolveClaudeCredentialProfile(''));

    const futureExpiresAt = Date.now() + 60 * 60 * 1000;
    const payload = JSON.stringify({
      claudeAiOauth: { accessToken: 'sk-ant-oat01-default-token', expiresAt: futureExpiresAt },
    });
    const fakeExecImpl = fakeExecFor(expectedServiceName, payload);

    const result = await readClaudeOAuthToken(fakeExecImpl);

    expect(fakeExecImpl).toHaveBeenCalledTimes(1);
    const callArgs = fakeExecImpl.mock.calls[0][1] as string[];
    expect(callArgs).toContain(expectedServiceName);
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('sk-ant-oat01-default-token');
    }
  });

  it('#4149: reads the SUFFIXED entry when CLAUDE_CONFIG_DIR is explicitly exported as the default dir', async () => {
    stubSettingsFile('');
    const originalProcessEnvConfigDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = DEFAULT_CLAUDE_CONFIG_DIR;
    try {
      const expectedServiceName = deriveMacKeychainServiceName({
        configDir: resolveEffectiveClaudeConfigDir(''),
        explicitConfigDir: true,
      });
      expect(expectedServiceName).not.toBe('Claude Code-credentials');

      const payload = JSON.stringify({
        claudeAiOauth: { accessToken: 'sk-ant-oat01-explicit-default', expiresAt: Date.now() + 60 * 60 * 1000 },
      });
      const fakeExecImpl = fakeExecFor(expectedServiceName, payload);

      const result = await readClaudeOAuthToken(fakeExecImpl);

      const callArgs = fakeExecImpl.mock.calls[0][1] as string[];
      expect(callArgs).toContain(expectedServiceName);
      expect(result.kind).toBe('present');
    } finally {
      if (originalProcessEnvConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = originalProcessEnvConfigDir;
      }
    }
  });
});

describe('sanitizeMacOsKeychainAccount (#4037)', () => {
  it('returns the raw username when it matches Claude Code\'s safe charset', () => {
    expect(sanitizeMacOsKeychainAccount('alex')).toBe('alex');
    expect(sanitizeMacOsKeychainAccount('alex.newman')).toBe('alex.newman');
    expect(sanitizeMacOsKeychainAccount('alex_newman-1')).toBe('alex_newman-1');
    expect(sanitizeMacOsKeychainAccount('Runner.01')).toBe('Runner.01');
  });

  it('falls back to claude-code-user when the username contains @ or other illegal chars', () => {
    expect(sanitizeMacOsKeychainAccount('first.last@example.com')).toBe('claude-code-user');
    expect(sanitizeMacOsKeychainAccount('first last')).toBe('claude-code-user');
    expect(sanitizeMacOsKeychainAccount('alex+mem')).toBe('claude-code-user');
    expect(sanitizeMacOsKeychainAccount('')).toBe('claude-code-user');
  });
});

describe('readMacOsKeychain (#4037) — keychain -a account follows Claude Code sanitize', () => {
  const futureExpiresAt = Date.now() + 60 * 60 * 1000;
  const payload = JSON.stringify({
    claudeAiOauth: { accessToken: 'sk-ant-oat01-account-token', expiresAt: futureExpiresAt },
  });

  function fakeExecForAccount(expectedAccount: string) {
    return mock((_cmd: string, args: readonly string[]) => {
      const accountArgIndex = args.indexOf('-a');
      const account = accountArgIndex >= 0 ? args[accountArgIndex + 1] : undefined;
      if (account === expectedAccount) {
        return Promise.resolve({ stdout: payload, stderr: '' });
      }
      return Promise.reject(new Error(`unexpected keychain account: ${account}`));
    });
  }

  it('queries account claude-code-user when the Unix username contains @', async () => {
    const fakeExecImpl = fakeExecForAccount('claude-code-user');
    const result = await readMacOsKeychain(
      'Claude Code-credentials',
      fakeExecImpl,
      'first.last@example.com',
    );

    expect(fakeExecImpl).toHaveBeenCalledTimes(1);
    const callArgs = fakeExecImpl.mock.calls[0][1] as string[];
    expect(callArgs[callArgs.indexOf('-a') + 1]).toBe('claude-code-user');
    expect(callArgs).not.toContain('first.last@example.com');
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('sk-ant-oat01-account-token');
    }
  });

  it('queries the raw username when it is legal for Claude Code\'s keychain account', async () => {
    const fakeExecImpl = fakeExecForAccount('alex.newman');
    const result = await readMacOsKeychain(
      'Claude Code-credentials',
      fakeExecImpl,
      'alex.newman',
    );

    expect(fakeExecImpl).toHaveBeenCalledTimes(1);
    const callArgs = fakeExecImpl.mock.calls[0][1] as string[];
    expect(callArgs[callArgs.indexOf('-a') + 1]).toBe('alex.newman');
    expect(callArgs).not.toContain('claude-code-user');
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('sk-ant-oat01-account-token');
    }
  });
});

describe('readClaudeCredentialsFile (#4348) — on-disk credentials file', () => {
  let credDir: string;

  beforeEach(() => {
    credDir = fs.mkdtempSync(join(fs.realpathSync(require('os').tmpdir()), 'memindex-creds-test-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(credDir, { recursive: true, force: true });
    } catch {
    }
  });

  function writeCredentials(payload: unknown): void {
    const content = typeof payload === 'string' ? payload : JSON.stringify(payload);
    fs.writeFileSync(join(credDir, '.credentials.json'), content);
  }

  it('returns token + expiry from the credentials file when present', () => {
    const futureExpiresAt = Date.now() + 60 * 60 * 1000;
    writeCredentials({ claudeAiOauth: { accessToken: '<redacted>', expiresAt: futureExpiresAt } });
    const result = readClaudeCredentialsFile(credDir);
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('<redacted>');
      expect(result.source).toBe('credentials-file');
      expect(result.expiresAt).toBe(futureExpiresAt);
    }
  });

  it('returns absent when the file is missing (behavior unchanged)', () => {
    const result = readClaudeCredentialsFile(credDir);
    expect(result.kind).toBe('absent');
    if (result.kind === 'absent') {
      expect(result.reason).toContain('No credentials file');
    }
  });

  it('handles malformed JSON gracefully (absent, no throw)', () => {
    writeCredentials('{ this is not valid json');
    const result = readClaudeCredentialsFile(credDir);
    expect(result.kind).toBe('absent');
  });

  it('returns absent when the JSON has no claudeAiOauth.accessToken', () => {
    writeCredentials({ claudeAiOauth: { refreshToken: 'refresh-x' } });
    const result = readClaudeCredentialsFile(credDir);
    expect(result.kind).toBe('absent');
  });

  it('treats a JSON null or array payload as absent instead of throwing', () => {
    writeCredentials('null');
    expect(readClaudeCredentialsFile(credDir).kind).toBe('absent');
    writeCredentials('[]');
    expect(readClaudeCredentialsFile(credDir).kind).toBe('absent');
  });

  it('rejects non-string access tokens with and without an explicit expiry', () => {
    for (const accessToken of [42, true, {}, []]) {
      for (const expiresAt of [undefined, Date.now() + 3_600_000]) {
        writeCredentials({ claudeAiOauth: { accessToken, expiresAt } });
        expect(readClaudeCredentialsFile(credDir).kind).toBe('absent');
      }
    }
  });

  it('returns expired when the file token is past the grace window', () => {
    const pastMs = Date.now() - 10 * 60 * 1000;
    writeCredentials({ claudeAiOauth: { accessToken: '<redacted>', expiresAt: pastMs } });
    const result = readClaudeCredentialsFile(credDir);
    expect(result.kind).toBe('expired');
    if (result.kind === 'expired') {
      expect(result.expiresAt).toBe(pastMs);
    }
  });
});

describe('readLinuxLibsecret (#4348) — legacy store, read only when the credentials file is absent', () => {
  const futureExpiresAt = Date.now() + 60 * 60 * 1000;
  const libsecretPayload = JSON.stringify({
    claudeAiOauth: { accessToken: 'libsecret-token', expiresAt: futureExpiresAt },
  });

  it('returns the libsecret record when an entry exists', async () => {
    const fakeExecImpl = mock(() => Promise.resolve({ stdout: libsecretPayload, stderr: '' })) as any;
    const result = await readLinuxLibsecret(fakeExecImpl);
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('libsecret-token');
      expect(result.source).toBe('keychain');
      expect(result.expiresAt).toBe(futureExpiresAt);
    }
    expect(fakeExecImpl).toHaveBeenCalledTimes(1);
    const callArgs = fakeExecImpl.mock.calls[0][1] as string[];
    expect(callArgs[0]).toBe('lookup');
  });

  it('a miss is absent and no longer tells users to install secret-tool (Claude Code never writes libsecret)', async () => {
    const fakeExecImpl = mock(() => Promise.reject(new Error('spawn secret-tool ENOENT'))) as any;
    const result = await readLinuxLibsecret(fakeExecImpl);
    expect(result.kind).toBe('absent');
    if (result.kind === 'absent') {
      expect(result.reason).toContain('Linux libsecret lookup failed');
      expect(result.reason).not.toContain('is secret-tool installed?');
    }
  });
});

describe('test isolation (#4369 review) — no test reads the real Claude Code login', () => {
  it('resolves the credential profile inside the per-test temp dir', () => {
    const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
    const profile = resolveClaudeCredentialProfile(settings.MEMINDEX_CLAUDE_CONFIG_DIR);
    expect(profile.configDir.startsWith(tempDir)).toBe(true);
  });
});

const inAnHour = () => Date.now() + 60 * 60 * 1000;
const tenMinutesAgo = () => Date.now() - 10 * 60 * 1000;
const credentialJson = (accessToken: string, expiresAt: number = inAnHour()) =>
  JSON.stringify({ claudeAiOauth: { accessToken, expiresAt } });
const storeReturns = (stdout: string) => mock(() => Promise.resolve({ stdout, stderr: '' })) as any;
const storeMisses = () => mock(() => Promise.reject(new Error('no matching entry'))) as any;

function writeCredentialsFile(content: string): void {
  fs.mkdirSync(isolatedConfigDir(), { recursive: true });
  fs.writeFileSync(join(isolatedConfigDir(), '.credentials.json'), content);
}

describe('readClaudeOAuthToken (#4348, #4246) — reads the store Claude Code writes first', () => {
  beforeEach(() => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  });

  it('linux: reads the credentials file first and never queries libsecret', async () => {
    setPlatform('linux');
    writeCredentialsFile(credentialJson('sk-ant-oat01-file'));
    const execImpl = storeReturns(credentialJson('sk-ant-oat01-libsecret'));
    const result = await readClaudeOAuthToken(execImpl);
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-file', source: 'credentials-file' });
    expect(execImpl).not.toHaveBeenCalled();
  });

  it('linux: without a credentials file, a libsecret entry is still used', async () => {
    setPlatform('linux');
    const execImpl = storeReturns(credentialJson('sk-ant-oat01-libsecret'));
    const result = await readClaudeOAuthToken(execImpl);
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-libsecret', source: 'keychain' });
    expect(execImpl.mock.calls[0][0]).toBe('secret-tool');
  });

  it('linux: when both miss, the reason names the file it checked instead of sending users to install secret-tool', async () => {
    setPlatform('linux');
    const result = await readClaudeOAuthToken(storeMisses());
    expect(result.kind).toBe('absent');
    if (result.kind === 'absent') {
      expect(result.reason).toContain(join(isolatedConfigDir(), '.credentials.json'));
      expect(result.reason).not.toContain('is secret-tool installed?');
    }
  });

  it('win32: the live credentials file beats a stale Credential Manager entry (#4246)', async () => {
    setPlatform('win32');
    writeCredentialsFile(credentialJson('sk-ant-oat01-live-login'));
    const execImpl = storeReturns(credentialJson('sk-ant-oat01-previous-account'));
    const result = await readClaudeOAuthToken(execImpl);
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-live-login', source: 'credentials-file' });
    expect(execImpl).not.toHaveBeenCalled();
  });

  it('win32: without a credentials file, the Credential Manager entry is used', async () => {
    setPlatform('win32');
    const execImpl = storeReturns(credentialJson('sk-ant-oat01-credman'));
    const result = await readClaudeOAuthToken(execImpl);
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-credman', source: 'keychain' });
    expect(execImpl.mock.calls[0][0]).toBe('powershell.exe');
  });

  it('darwin: the keychain is read first and wins over the credentials file', async () => {
    setPlatform('darwin');
    writeCredentialsFile(credentialJson('sk-ant-oat01-file'));
    const result = await readClaudeOAuthToken(storeReturns(credentialJson('sk-ant-oat01-keychain')));
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-keychain', source: 'keychain' });
  });

  it('darwin: a keychain miss falls back to the credentials file', async () => {
    setPlatform('darwin');
    writeCredentialsFile(credentialJson('sk-ant-oat01-file'));
    const result = await readClaudeOAuthToken(storeMisses());
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-file', source: 'credentials-file' });
  });

  it('darwin: rereads the same keychain entry after a token refresh', async () => {
    setPlatform('darwin');
    let currentPayload = credentialJson('sk-ant-oat01-before-refresh');
    const execImpl = mock(async () => ({ stdout: currentPayload, stderr: '' }));
    expect(await readClaudeOAuthToken(execImpl as any)).toMatchObject({
      kind: 'present', token: 'sk-ant-oat01-before-refresh', source: 'keychain',
    });
    currentPayload = credentialJson('sk-ant-oat01-after-refresh');
    expect(await readClaudeOAuthToken(execImpl as any)).toMatchObject({
      kind: 'present', token: 'sk-ant-oat01-after-refresh', source: 'keychain',
    });
    expect(execImpl).toHaveBeenCalledTimes(2);
    expect(execImpl.mock.calls[0]).toEqual(execImpl.mock.calls[1]);
  });

  it('darwin: retries the login keychain again after refreshed credentials replace an expired entry', async () => {
    setPlatform('darwin');
    let currentPayload = credentialJson('sk-ant-oat01-expired', tenMinutesAgo());
    const execImpl = mock(async (_command: string, args: string[]) => {
      if (args.length === 6) throw new Error('The specified item could not be found in the keychain.');
      expect(args.at(-1)).toBe(join(homedir(), 'Library', 'Keychains', 'login.keychain-db'));
      return { stdout: currentPayload, stderr: '' };
    });
    expect(await readClaudeOAuthToken(execImpl as any)).toMatchObject({ kind: 'expired' });
    currentPayload = credentialJson('sk-ant-oat01-refreshed-login');
    expect(await readClaudeOAuthToken(execImpl as any)).toMatchObject({
      kind: 'present', token: 'sk-ant-oat01-refreshed-login', source: 'keychain',
    });
    expect(execImpl).toHaveBeenCalledTimes(4);
  });
});

describe('readClaudeOAuthToken (plan-19) — a usable env token beats an expired stored credential', () => {
  it('linux: expired credentials file + valid CLAUDE_CODE_OAUTH_TOKEN → the env token', async () => {
    setPlatform('linux');
    writeCredentialsFile(credentialJson('sk-ant-oat01-stale', tenMinutesAgo()));
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-env';
    const result = await readClaudeOAuthToken(storeMisses());
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-env', source: 'env-fallback' });
  });

  it('darwin: expired keychain entry + valid CLAUDE_CODE_OAUTH_TOKEN → the env token (#3121)', async () => {
    setPlatform('darwin');
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-env';
    const result = await readClaudeOAuthToken(storeReturns(credentialJson('sk-ant-oat01-stale', tenMinutesAgo())));
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-env', source: 'env-fallback' });
  });

  it('linux: expired credentials file and no env token → expired, so the stale-login marker still fires', async () => {
    setPlatform('linux');
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const expiresAt = tenMinutesAgo();
    writeCredentialsFile(credentialJson('sk-ant-oat01-stale', expiresAt));
    const result = await readClaudeOAuthToken(storeMisses());
    expect(result).toMatchObject({ kind: 'expired', expiresAt });
  });

  it('linux: a credentials file holding JSON null does not throw, and the env token is still used', async () => {
    setPlatform('linux');
    writeCredentialsFile('null');
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-env';
    const result = await readClaudeOAuthToken(storeMisses());
    expect(result).toMatchObject({ kind: 'present', token: 'sk-ant-oat01-env', source: 'env-fallback' });
  });
});


/**
 * #6319 — "Keychain payload has no claudeAiOauth.accessToken field" covered
 * three different stores: one that holds only other logins (MCP), one whose
 * Claude Code login has ENDED (the CLI blanks both tokens and records
 * `loginEnded`), and one that really lacks the token. The user saw one
 * reason, without the keychain item it came from, and could not tell them
 * apart.
 */
describe('stored-login shapes the CLI writes, and which item was read (#6319)', () => {
  const keychainHolds = (payload: unknown) =>
    mock(() => Promise.resolve({ stdout: JSON.stringify(payload), stderr: '' })) as any;

  it('a store holding only other logins (MCP) is absent, and says it holds no Claude Code login', async () => {
    const result = await readMacOsKeychain('Claude Code-credentials', keychainHolds({ mcpOAuth: {} }), 'finn');
    expect(result.kind).toBe('absent');
    expect(result.kind === 'absent' && result.reason).toContain('no Claude Code login');
  });

  it('a login the CLI ended (blank tokens, loginEnded) is expired and names why it ended', async () => {
    const result = await readMacOsKeychain('Claude Code-credentials', keychainHolds({
      mcpOAuth: {},
      claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit' },
    }), 'finn');
    expect(result).toMatchObject({ kind: 'expired', loginEnded: 'time_limit' });
    expect(result.kind === 'expired' && result.reason).toContain('has ended (loginEnded=time_limit)');
  });

  it('blank tokens without a loginEnded value still read as an ended login', () => {
    writeCredentialsFile(JSON.stringify({ claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0 } }));
    const result = readClaudeCredentialsFile(isolatedConfigDir());
    expect(result.kind).toBe('expired');
    expect(result.kind === 'expired' && result.loginEnded).toBeTruthy();
  });

  it('a keychain miss of any shape names the service and account it read', async () => {
    for (const payload of [{ mcpOAuth: {} }, { claudeAiOauth: { refreshToken: 'r' } }, { claudeAiOauth: { accessToken: '', refreshToken: '', loginEnded: 'logout' } }]) {
      const result = await readMacOsKeychain('Claude Code-credentials-1a2b3c4d', keychainHolds(payload), 'finn');
      expect(result.kind).not.toBe('present');
      expect(result.kind !== 'present' && result.reason).toContain('service "Claude Code-credentials-1a2b3c4d", account=finn');
    }
  });

  it('an empty keychain value names the account too', async () => {
    const result = await readMacOsKeychain('Claude Code-credentials', storeReturns('  \n'), 'finn');
    expect(result.kind === 'absent' && result.reason).toContain('account=finn');
  });
});
