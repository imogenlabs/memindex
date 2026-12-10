// SPDX-License-Identifier: Apache-2.0
import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildIsolatedEnvWithFreshOAuth } from '../../src/shared/EnvManager.js';
import * as oauth from '../../src/shared/oauth-token.js';
import { paths } from '../../src/shared/paths.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const readClaudeOAuthToken = oauth.readClaudeOAuthToken;

for (const store of ['credentials-file', 'libsecret'] as const) {
  test(`Linux near-expiry ${store} login carries its store's child-read capability through to spawn`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'linux-store-refresh-'));
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const keys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
      'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'MEMINDEX_CLAUDE_CONFIG_DIR',
      'MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR', 'MEMINDEX_ENV_FILE'];
    const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const profile = join(dir, 'profile');
    mkdirSync(profile);
    const payload = JSON.stringify({
      claudeAiOauth: { accessToken: 'sk-ant-oat01-store-refresh-fixture', expiresAt: Date.now() + 300_000 },
    });
    if (store === 'credentials-file') writeFileSync(join(profile, '.credentials.json'), payload);
    const settings = join(dir, 'settings.json');
    writeFileSync(settings, JSON.stringify({ MEMINDEX_CLAUDE_CONFIG_DIR: profile }));
    const settingsSpy = spyOn(paths, 'settings').mockReturnValue(settings);
    const dataSpy = spyOn(paths, 'dataDir').mockReturnValue(dir);
    // Keep the real profile selection, file reader and libsecret parser. Only the
    // external secret-tool process is replaced, so provenance comes from production.
    const login = spyOn(oauth, 'readClaudeOAuthToken').mockImplementation(() => readClaudeOAuthToken(
      (async (command: string) => {
        if (store !== 'libsecret' || command !== 'secret-tool') throw new Error('Unexpected credential-store subprocess');
        return { stdout: payload, stderr: '' };
      }) as Parameters<typeof readClaudeOAuthToken>[0],
    ));
    try {
      for (const key of keys) delete process.env[key];
      process.env.MEMINDEX_ENV_FILE = join(dir, 'missing.env');
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      oauth.writeStaleMarker('previous login expired');
      const env = await buildIsolatedEnvWithFreshOAuth();
      expect(env.CLAUDE_CONFIG_DIR).toBe(profile);
      if (store === 'libsecret') {
        expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-store-refresh-fixture');
      } else {
        expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      }
      expect(oauth.readStaleMarker()).toBeUndefined();
    } finally {
      login.mockRestore(); settingsSpy.mockRestore(); dataSpy.mockRestore();
      Object.defineProperty(process, 'platform', platform);
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      removeTree(dir, tmpdir());
    }
  });
}
