import { describe, it, expect, mock } from 'bun:test';
import { homedir, userInfo } from 'os';
import { join } from 'path';
import { readMacOsKeychain, sanitizeMacOsKeychainAccount } from '../../src/shared/oauth-token.js';

const futureExpiresAt = Date.now() + 60 * 60 * 1000;
const validPayload = JSON.stringify({
  claudeAiOauth: {
    accessToken: 'sk-ant-oat01-account-token',
    expiresAt: futureExpiresAt,
  },
});

describe('readMacOsKeychain account fallback and exit code 44 retry', () => {
  it('falls back to claude-code-user when the username item has no claudeAiOauth', async () => {
    const noLogin = JSON.stringify({ mcpOAuth: {} });
    const fakeExecImpl = mock((_cmd: string, args: readonly string[]) => {
      const account = args[args.indexOf('-a') + 1];
      return Promise.resolve({ stdout: account === 'claude-code-user' ? validPayload : noLogin, stderr: '' });
    }) as any;

    const result = await readMacOsKeychain('Claude Code-credentials', fakeExecImpl, 'alice');
    const accounts = fakeExecImpl.mock.calls.map((c: unknown[]) => (c[1] as string[])[(c[1] as string[]).indexOf('-a') + 1]);
    expect(accounts).toEqual(['alice', 'claude-code-user']);
    expect(result.kind).toBe('present');
  });

  it('falls back to the raw username when claude-code-user has only mcpOAuth', async () => {
    const noLogin = JSON.stringify({ mcpOAuth: {} });
    const rawUser = 'first.last@example.com';
    const fakeExecImpl = mock((_cmd: string, args: readonly string[]) => {
      const account = args[args.indexOf('-a') + 1];
      return Promise.resolve({ stdout: account === rawUser ? validPayload : noLogin, stderr: '' });
    }) as any;

    const result = await readMacOsKeychain('Claude Code-credentials', fakeExecImpl, rawUser);
    const accounts = fakeExecImpl.mock.calls.map((c: unknown[]) => (c[1] as string[])[(c[1] as string[]).indexOf('-a') + 1]);
    expect(accounts).toEqual(['claude-code-user', rawUser]);
    expect(result.kind).toBe('present');
  });

  it('falls back to the alternate account when the primary item is expired', async () => {
    const expired = JSON.stringify({
      claudeAiOauth: { accessToken: 'sk-ant-oat01-expired', expiresAt: Date.now() - 10 * 60 * 1000 },
    });
    const fakeExecImpl = mock((_cmd: string, args: readonly string[]) => {
      const account = args[args.indexOf('-a') + 1];
      return Promise.resolve({ stdout: account === 'claude-code-user' ? validPayload : expired, stderr: '' });
    }) as any;

    const result = await readMacOsKeychain('Claude Code-credentials', fakeExecImpl, 'alice');
    expect(result.kind).toBe('present');
    if (result.kind === 'present') {
      expect(result.token).toBe('sk-ant-oat01-account-token');
    }
  });

  it('checks $USER before the OS username and falls back to the OS username', async () => {
    const origUser = process.env.USER;
    const osUser = userInfo().username;
    const envUser = sanitizeMacOsKeychainAccount(osUser) === 'fixture-env-user'
      ? 'fixture-env-user-other' : 'fixture-env-user';
    process.env.USER = envUser;
    try {
      const noLogin = JSON.stringify({ mcpOAuth: {} });
      const fakeExecImpl = mock((_cmd: string, args: readonly string[]) => {
        const account = args[args.indexOf('-a') + 1];
        return Promise.resolve({ stdout: account === sanitizeMacOsKeychainAccount(osUser) ? validPayload : noLogin, stderr: '' });
      }) as any;

      const result = await readMacOsKeychain('Claude Code-credentials', fakeExecImpl);
      const accounts = fakeExecImpl.mock.calls.map((c: unknown[]) => (c[1] as string[])[(c[1] as string[]).indexOf('-a') + 1]);
      expect(accounts[0]).toBe(sanitizeMacOsKeychainAccount(envUser));
      expect(accounts[1]).toBe(sanitizeMacOsKeychainAccount(osUser));
      expect(result.kind).toBe('present');
    } finally {
      if (origUser === undefined) delete process.env.USER;
      else process.env.USER = origUser;
    }
  });

  it('reports the primary account reason when neither item has a login', async () => {
    const fakeExecImpl = mock(() => Promise.resolve({ stdout: JSON.stringify({ mcpOAuth: {} }), stderr: '' })) as any;
    const result = await readMacOsKeychain('Claude Code-credentials', fakeExecImpl, 'alice');
    expect(result.kind).toBe('absent');
    if (result.kind === 'absent') expect(result.reason).toContain('account=alice');
  });

  it('retries the explicit login keychain on exit code 44 even with localized stderr', async () => {
    const calls: string[][] = [];
    const fakeExecImpl = mock(async (_cmd: string, args: readonly string[]) => {
      calls.push([...args]);
      if (calls.length === 1) {
        throw Object.assign(new Error('Command failed: security find-generic-password'), {
          code: 44,
          stderr: 'security: SecKeychainSearchCopyNext: 지정된 항목을 키체인에서 찾을 수 없습니다.',
        });
      }
      return { stdout: validPayload, stderr: '' };
    }) as any;

    const result = await readMacOsKeychain('Claude Code-credentials', fakeExecImpl, 'kirat');
    expect(result.kind).toBe('present');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain(join(homedir(), 'Library', 'Keychains', 'login.keychain-db'));
  });
});

describe('expired alternate logins', () => {
  for (const login of [
    { accessToken: 'expired-fixture', expiresAt: Date.now() - 600_000 },
    { accessToken: 'ended-fixture', loginEnded: 'revoked' },
  ]) {
    it(`retains the expired alternate when the primary is absent (${Object.keys(login)[1]})`, async () => {
      const exec = async (_cmd: string, args: readonly string[]) => ({
        stdout: JSON.stringify(args[args.indexOf('-a') + 1] === 'claude-code-user'
          ? { claudeAiOauth: login } : { mcpOAuth: {} }), stderr: '',
      });
      const result = await readMacOsKeychain('Claude Code-credentials', exec as any, 'alice');
      expect(result).toMatchObject({ kind: 'expired', ...('expiresAt' in login ? { expiresAt: login.expiresAt } : { loginEnded: 'revoked' }) });
    });
  }
});
