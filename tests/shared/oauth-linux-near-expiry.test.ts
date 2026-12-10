// SPDX-License-Identifier: Apache-2.0
import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildIsolatedEnvWithFreshOAuth } from '../../src/shared/EnvManager.js';
import * as oauth from '../../src/shared/oauth-token.js';
import { paths } from '../../src/shared/paths.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('injects a valid near-expiry Linux libsecret login that the child cannot read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'linux-login-'));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const keys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
    'CLAUDE_CONFIG_DIR', 'MEMINDEX_CLAUDE_CONFIG_DIR', 'MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR', 'MEMINDEX_ENV_FILE'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const settings = join(dir, 'settings.json');
  writeFileSync(settings, JSON.stringify({ MEMINDEX_CLAUDE_CONFIG_DIR: join(dir, 'profile') }));
  const settingsSpy = spyOn(paths, 'settings').mockReturnValue(settings);
  const dataSpy = spyOn(paths, 'dataDir').mockReturnValue(dir);
  const loginResult = await oauth.readLinuxLibsecret((async () => ({
    stdout: JSON.stringify({ claudeAiOauth: {
      accessToken: 'fixture-libsecret-login', expiresAt: Date.now() + 300_000,
    } }),
    stderr: '',
  })) as Parameters<typeof oauth.readLinuxLibsecret>[0]);
  const login = spyOn(oauth, 'readClaudeOAuthToken').mockResolvedValue(loginResult);
  try {
    for (const key of keys) delete process.env[key];
    process.env.MEMINDEX_ENV_FILE = join(dir, 'missing.env');
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    const env = await buildIsolatedEnvWithFreshOAuth();
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(dir, 'profile'));
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('fixture-libsecret-login');
  } finally {
    login.mockRestore(); settingsSpy.mockRestore(); dataSpy.mockRestore();
    Object.defineProperty(process, 'platform', platform);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    removeTree(dir, tmpdir());
  }
});
