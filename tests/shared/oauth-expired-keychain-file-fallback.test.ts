// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClaudeOAuthToken } from '../../src/shared/oauth-token.js';
import { paths } from '../../src/shared/paths.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const tokenPayload = (accessToken: string, expiresAt: number) => JSON.stringify({
  claudeAiOauth: { accessToken, expiresAt },
});

describe('expired alternate keychain and profile credentials precedence', () => {
  let configOverride: string | undefined;
  beforeEach(() => {
    configOverride = process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
    delete process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
  });
  afterEach(() => {
    if (configOverride === undefined) delete process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
    else process.env.MEMINDEX_CLAUDE_CONFIG_DIR = configOverride;
  });
  for (const file of ['usable', 'absent', 'expired', 'malformed'] as const) {
    it(`checks the ${file} profile file before returning an expired alternate login`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'oauth-expired-file-'));
      const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
      const originalEnv = { token: process.env.CLAUDE_CODE_OAUTH_TOKEN, user: process.env.USER,
        file: process.env.MEMINDEX_ENV_FILE };
      const settings = join(dir, 'settings.json');
      writeFileSync(settings, JSON.stringify({ MEMINDEX_CLAUDE_CONFIG_DIR: dir }));
      const past = Date.now() - 600_000;
      if (file !== 'absent') writeFileSync(join(dir, '.credentials.json'), file === 'malformed'
        ? '{invalid' : tokenPayload('fixture-file', file === 'usable' ? Date.now() + 600_000 : past - 100));
      const settingsSpy = spyOn(paths, 'settings').mockReturnValue(settings);
      const dataSpy = spyOn(paths, 'dataDir').mockReturnValue(dir);
      try {
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
        process.env.USER = 'fixture-primary';
        process.env.MEMINDEX_ENV_FILE = join(dir, 'missing.env');
        const exec = async (_cmd: string, args: readonly string[]) => ({
          stdout: args[args.indexOf('-a') + 1] === 'claude-code-user'
            ? tokenPayload('fixture-expired', past) : JSON.stringify({ mcpOAuth: {} }),
          stderr: '',
        });
        const result = await readClaudeOAuthToken(exec as any);
        expect(result).toMatchObject(file === 'usable'
          ? { kind: 'present', token: 'fixture-file', source: 'credentials-file' }
          : { kind: 'expired', expiresAt: past });
      } finally {
        settingsSpy.mockRestore();
        dataSpy.mockRestore();
        Object.defineProperty(process, 'platform', originalPlatform);
        for (const [key, value] of Object.entries({ CLAUDE_CODE_OAUTH_TOKEN: originalEnv.token,
          USER: originalEnv.user, MEMINDEX_ENV_FILE: originalEnv.file })) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        removeTree(dir, tmpdir());
      }
    });
  }

  it('keeps a usable keychain login ahead of a usable file token', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oauth-present-file-'));
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const settings = join(dir, 'settings.json');
    writeFileSync(settings, JSON.stringify({ MEMINDEX_CLAUDE_CONFIG_DIR: dir }));
    writeFileSync(join(dir, '.credentials.json'), tokenPayload('fixture-file', Date.now() + 600_000));
    const settingsSpy = spyOn(paths, 'settings').mockReturnValue(settings);
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      const exec = async () => ({ stdout: tokenPayload('fixture-keychain', Date.now() + 600_000), stderr: '' });
      expect(await readClaudeOAuthToken(exec as any))
        .toMatchObject({ kind: 'present', token: 'fixture-keychain', source: 'keychain' });
    } finally {
      settingsSpy.mockRestore();
      Object.defineProperty(process, 'platform', originalPlatform);
      removeTree(dir, tmpdir());
    }
  });
});
