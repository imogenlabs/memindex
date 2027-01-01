import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkCodexHookTrust,
  trustCodexHooks,
  type CodexHook,
} from '../../src/services/integrations/CodexHookTrust.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { buildSpawnSyncInvocation } from '../../src/shared/spawn.js';
import { offerCodexHookTrust } from '../../src/npx-cli/commands/codex.js';

const directories: string[] = [];
const fixturePath = fileURLToPath(new URL('../fixtures/codex/fake-app-server.cjs', import.meta.url));
const hooks: CodexHook[] = [
  { key: 'memindex-hooks@memindex-local:session-start', currentHash: 'new-start', trustStatus: 'untrusted' },
  { key: 'memindex-hooks@memindex-local:stop', currentHash: 'new-stop', trustStatus: 'modified' },
  { key: 'memindex-hooks@memindex-local:prompt', currentHash: 'same-prompt', trustStatus: 'trusted' },
  { key: 'another@plugin:stop', currentHash: 'unrelated', trustStatus: 'untrusted' },
];

function fake(mode = 'normal', initialHooks = hooks, windowsWrapper = false) {
  const root = mkdtempSync(join(tmpdir(), 'memindex-hook-trust-'));
  directories.push(root);
  const statePath = join(root, 'hooks.json');
  const tracePath = join(root, 'trace.jsonl');
  writeFileSync(statePath, JSON.stringify(initialHooks));
  writeFileSync(tracePath, '');
  const wrapperPath = join(root, 'codex.cmd');
  if (windowsWrapper) writeFileSync(wrapperPath, '@node %*\r\n');
  return {
    options: {
      homeDir: root,
      timeoutMs: 2_000,
      resolveInvocation: () => buildSpawnSyncInvocation(
        windowsWrapper ? wrapperPath : 'node',
        [fixturePath, statePath, tracePath, mode],
        { encoding: 'utf-8' },
      ),
    },
    state: (): CodexHook[] => JSON.parse(readFileSync(statePath, 'utf8')),
    requests: (): Array<{ method: string; params?: any; pid?: number }> =>
      readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)),
  };
}

async function expectStopped(server: ReturnType<typeof fake>): Promise<void> {
  const pid = server.requests().find(request => request.method === 'process/start')?.pid;
  expect(pid).toBeDefined();
  const alive = () => {
    try { process.kill(pid!, 0); return true; } catch { return false; }
  };
  for (let attempt = 0; attempt < 100 && alive(); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const stillAlive = alive();
  if (stillAlive) process.kill(pid!, 'SIGKILL');
  expect(stillAlive).toBe(false);
}

afterEach(() => {
  for (const directory of directories.splice(0)) removeTree(directory, tmpdir());
});

describe('Codex hook trust app-server protocol', () => {
  it('initializes and lists only MemIndex hooks without writing configuration', async () => {
    const server = fake();
    expect(await checkCodexHookTrust(server.options)).toEqual({ status: 'checked', hooks: hooks.slice(0, 3) });
    const requests = server.requests();
    expect(requests.map(request => request.method)).toEqual(['process/start', 'initialize', 'initialized', 'hooks/list']);
    expect(requests[1].params).toEqual({ clientInfo: { name: 'memindex-setup', title: null, version: '1' } });
    expect(requests[3].params).toEqual({ cwds: [server.options.homeDir] });
    expect(server.state()).toEqual(hooks);
    await expectStopped(server);
  });

  it('trusts untrusted and modified MemIndex hashes and leaves every other hook alone', async () => {
    const server = fake();
    const result = await trustCodexHooks(server.options);
    expect(result).toEqual({ status: 'checked', hooks: hooks.slice(0, 3).map(hook => ({ ...hook, trustStatus: 'trusted' })) });
    const writes = server.requests().filter(request => request.method === 'config/batchWrite');
    expect(writes).toHaveLength(1);
    expect(writes[0].params).toEqual({
      edits: [{ keyPath: 'hooks.state', value: {
        [hooks[0].key]: { trusted_hash: hooks[0].currentHash },
        [hooks[1].key]: { trusted_hash: hooks[1].currentHash },
      }, mergeStrategy: 'upsert' }],
      filePath: null, expectedVersion: null, reloadUserConfig: true,
    });
    expect(server.state()[3]).toEqual(hooks[3]);
    expect(server.requests().filter(request => request.method === 'hooks/list')).toHaveLength(2);
  });

  it('does not rewrite already trusted hooks or unknown trust states', async () => {
    const initial = [{ ...hooks[0], trustStatus: 'trusted' }, { ...hooks[1], trustStatus: 'disabled' }, hooks[3]];
    const server = fake('normal', initial);
    expect(await trustCodexHooks(server.options)).toEqual({ status: 'checked', hooks: initial.slice(0, 2) });
    expect(server.requests().some(request => request.method === 'config/batchWrite')).toBe(false);
    expect(server.state()).toEqual(initial);
  });

  it.each(['initialize-error', 'unsupported', 'list-error', 'invalid-list', 'write-error', 'ignore-write', 'exit', 'malformed'])
    ('reports unavailable instead of claiming trust when the server mode is %s', async mode => {
      const server = fake(mode);
      const result = await trustCodexHooks(server.options);
      expect(result.status).toBe('unavailable');
      if (result.status !== 'checked') expect(result.reason.length).toBeGreaterThan(0);
    });

  it('does not write a MemIndex hook without a current hash', async () => {
    const server = fake('normal', [{ ...hooks[0], currentHash: '' }]);
    expect((await trustCodexHooks(server.options)).status).toBe('unavailable');
    expect(server.requests().some(request => request.method === 'config/batchWrite')).toBe(false);
  });

  it('leaves fake server configuration untouched when the user declines trust', async () => {
    const server = fake();
    const messages: string[] = [];
    await offerCodexHookTrust({ interactive: true, yes: false }, {
      check: () => checkCodexHookTrust(server.options),
      trust: () => trustCodexHooks(server.options),
      confirm: async () => false,
      report: message => { messages.push(message); },
    });
    expect(server.state()).toEqual(hooks);
    expect(server.requests().some(request => request.method === 'config/batchWrite')).toBe(false);
    expect(server.requests().filter(request => request.method === 'process/start')).toHaveLength(1);
    expect(messages.join('\n')).toContain('npx memindex codex trust-hooks');
  });

  (process.platform === 'win32' ? it : it.skip)('stops app-server behind a Windows command wrapper', async () => {
    const server = fake('normal', hooks, true);
    expect((await checkCodexHookTrust(server.options)).status).toBe('checked');
    await expectStopped(server);
  });

  it('returns unavailable within the timeout when app-server never responds', async () => {
    const server = fake('hang');
    const started = Date.now();
    const result = await checkCodexHookTrust({ ...server.options, timeoutMs: 500 });
    expect(result.status).toBe('unavailable');
    expect(Date.now() - started).toBeLessThan(5_000);
    await expectStopped(server);
  });

  it('reports missing Codex without throwing', async () => {
    const result = await checkCodexHookTrust({
      resolveInvocation: () => ({ command: join(tmpdir(), 'no-such-memindex-codex-executable'), args: [], options: { encoding: 'utf-8' } }),
    });
    expect(result.status).toBe('missing');
    if (result.status !== 'checked') expect(result.reason.length).toBeGreaterThan(0);
  });
});
