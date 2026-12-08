import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { buildIsolatedEnvWithFreshOAuth } from '../../src/shared/EnvManager.js';
import * as oauthToken from '../../src/shared/oauth-token.js';

describe('buildIsolatedEnvWithFreshOAuth near-expiry stored login (#6650)', () => {
  const origApiKey = process.env.ANTHROPIC_API_KEY;
  const origAuthToken = process.env.ANTHROPIC_AUTH_TOKEN;
  const origBaseUrl = process.env.ANTHROPIC_BASE_URL;
  let readSpy: ReturnType<typeof spyOn> | undefined;

  beforeEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_BASE_URL;
    oauthToken.clearStaleMarker();
  });

  afterEach(() => {
    readSpy?.mockRestore();
    readSpy = undefined;
    oauthToken.clearStaleMarker();
    if (origApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = origApiKey;
    if (origAuthToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
    else process.env.ANTHROPIC_AUTH_TOKEN = origAuthToken;
    if (origBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = origBaseUrl;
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
