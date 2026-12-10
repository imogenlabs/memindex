import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, realpathSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildIsolatedEnvWithFreshOAuth } from '../../src/shared/EnvManager.js';
import * as oauthToken from '../../src/shared/oauth-token.js';
import { DEFAULT_CLAUDE_CONFIG_DIR, paths } from '../../src/shared/paths.js';
import { removeTree } from '../../src/shared/safe-remove.js';

describe('buildIsolatedEnvWithFreshOAuth near-expiry stored login (#6650)', () => {
  const origApiKey = process.env.ANTHROPIC_API_KEY;
  const origAuthToken = process.env.ANTHROPIC_AUTH_TOKEN;
  const origBaseUrl = process.env.ANTHROPIC_BASE_URL;
  const origEnvFile = process.env.MEMINDEX_ENV_FILE;
  const origConfigDir = process.env.CLAUDE_CONFIG_DIR;
  const origCredentialDir = process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
  const origObserverDir = process.env.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR;
  let readSpy: ReturnType<typeof spyOn> | undefined;
  let settingsSpy: ReturnType<typeof spyOn>;
  let dataDirSpy: ReturnType<typeof spyOn>;
  let tempDir: string;
  let settingsPath: string;

  beforeEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
    delete process.env.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR;
    tempDir = mkdtempSync(join(realpathSync(tmpdir()), 'memindex-oauth-near-expiry-'));
    settingsPath = join(tempDir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CLAUDE_CONFIG_DIR: join(tempDir, 'claude-profile') }));
    settingsSpy = spyOn(paths, 'settings').mockReturnValue(settingsPath);
    dataDirSpy = spyOn(paths, 'dataDir').mockReturnValue(tempDir);
    process.env.MEMINDEX_ENV_FILE = join(tempDir, 'empty.env');
    writeFileSync(process.env.MEMINDEX_ENV_FILE, '');
    oauthToken.clearStaleMarker();
  });

  afterEach(() => {
    readSpy?.mockRestore();
    readSpy = undefined;
    oauthToken.clearStaleMarker();
    settingsSpy.mockRestore();
    dataDirSpy.mockRestore();
    removeTree(tempDir, realpathSync(tmpdir()));
    if (origApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = origApiKey;
    if (origAuthToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
    else process.env.ANTHROPIC_AUTH_TOKEN = origAuthToken;
    if (origBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = origBaseUrl;
    if (origEnvFile === undefined) delete process.env.MEMINDEX_ENV_FILE;
    else process.env.MEMINDEX_ENV_FILE = origEnvFile;
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir;
    if (origCredentialDir === undefined) delete process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
    else process.env.MEMINDEX_CLAUDE_CONFIG_DIR = origCredentialDir;
    if (origObserverDir === undefined) delete process.env.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR;
    else process.env.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR = origObserverDir;
  });

  it('leaves a stored login within 15 minutes of expiry to the CLI and clears any stale marker', async () => {
    oauthToken.writeStaleMarker('old expired reason');
    readSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue({
      kind: 'present',
      token: 'sk-ant-oat01-near-expiry',
      source: 'keychain',
      expiresAt: Date.now() + 5 * 60_000,
    });

    const env = await buildIsolatedEnvWithFreshOAuth(true);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(oauthToken.readStaleMarker()).toBeUndefined();
  });

  it('still injects a stored login with more than 15 minutes remaining', async () => {
    readSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue({
      kind: 'present',
      token: 'sk-ant-oat01-plenty-of-time',
      source: 'keychain',
      expiresAt: Date.now() + 30 * 60_000,
    });

    const env = await buildIsolatedEnvWithFreshOAuth(true);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-plenty-of-time');
  });

  it('keeps injecting a near-expiry default login when the observer uses another directory', async () => {
    const observerDir = join(tempDir, 'observer');
    writeFileSync(settingsPath, JSON.stringify({
      MEMINDEX_CLAUDE_CONFIG_DIR: DEFAULT_CLAUDE_CONFIG_DIR,
      MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR: observerDir,
    }));
    readSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue({
      kind: 'present',
      token: 'sk-ant-oat01-default-near-expiry',
      source: 'keychain',
      expiresAt: Date.now() + 5 * 60_000,
    });

    const env = await buildIsolatedEnvWithFreshOAuth(true);
    expect(env.CLAUDE_CONFIG_DIR).toBe(observerDir);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-default-near-expiry');
    expect(oauthToken.readStaleMarker()).toBeUndefined();
  });

  it('keeps injecting when the directory matches but the child uses an explicit Keychain profile', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      MEMINDEX_CLAUDE_CONFIG_DIR: DEFAULT_CLAUDE_CONFIG_DIR,
      MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR: DEFAULT_CLAUDE_CONFIG_DIR,
    }));
    readSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue({
      kind: 'present',
      token: 'sk-ant-oat01-default-profile-near-expiry',
      source: 'keychain',
      expiresAt: Date.now() + 5 * 60_000,
    });

    const env = await buildIsolatedEnvWithFreshOAuth(true);
    expect(env.CLAUDE_CONFIG_DIR).toBe(DEFAULT_CLAUDE_CONFIG_DIR);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-default-profile-near-expiry');
  });

  it('defers refresh when an explicit credential profile also selects the child directory', async () => {
    const credentialDir = join(tempDir, 'claude-profile');
    writeFileSync(settingsPath, JSON.stringify({
      MEMINDEX_CLAUDE_CONFIG_DIR: `${credentialDir}/`,
      MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR: join(tempDir, 'ignored-observer'),
    }));
    readSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue({
      kind: 'present',
      token: 'sk-ant-oat01-matching-profile-near-expiry',
      source: 'credentials-file',
      expiresAt: Date.now() + 5 * 60_000,
    });

    const env = await buildIsolatedEnvWithFreshOAuth(true);
    expect(env.CLAUDE_CONFIG_DIR).toBe(credentialDir);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('still injects an env-fallback token even when within 15 minutes of expiry', async () => {
    readSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue({
      kind: 'present',
      token: 'sk-ant-oat01-env-near-expiry',
      source: 'env-fallback',
      expiresAt: Date.now() + 5 * 60_000,
    });

    const env = await buildIsolatedEnvWithFreshOAuth(true);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-env-near-expiry');
  });
});
