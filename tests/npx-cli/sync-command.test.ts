import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { connectSync, describeStatus, disconnectSync, runSyncCommand } from '../../src/npx-cli/commands/sync.js';

const KEY = 'mi_' + 'a'.repeat(48);
const TEAM = 'e1ba4ad6-7f83-4aba-8afe-f930191a7796';

describe('npx memindex sync', () => {
  let dir: string;
  let settingsPath: string;
  const spies: Array<{ mockRestore(): void }> = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'memindex-sync-cmd-'));
    settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_MODEL: 'kept-model' }));
  });

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  const answer = (status: number, body: unknown = {}) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const saved = () => JSON.parse(readFileSync(settingsPath, 'utf8'));

  it('connect asks whose key it is, saves the three settings and keeps the rest', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init.headers).get('authorization') });
      return new Response(JSON.stringify({ userId: TEAM }), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await connectSync({ key: KEY, serverUrl: 'https://memindex.ai/', settingsPath, fetchImpl });

    expect(result).toEqual({ ok: true, userId: TEAM, hubUrl: 'https://memindex.ai' });
    expect(seen).toEqual([{ url: 'https://memindex.ai/v1/account/sync', auth: `Bearer ${KEY}` }]);
    expect(saved()).toEqual({
      MEMINDEX_MODEL: 'kept-model',
      MEMINDEX_CLOUD_SYNC_TOKEN: KEY,
      MEMINDEX_CLOUD_SYNC_USER_ID: TEAM,
      MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://memindex.ai',
    });
  });

  it.each([401, 403])('connect leaves sync off when the server answers %i', async (status) => {
    const result = await connectSync({ key: KEY, serverUrl: 'https://memindex.ai', settingsPath, fetchImpl: answer(status) });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toContain('cannot sync');
    expect(saved()).toEqual({ MEMINDEX_MODEL: 'kept-model' });
  });

  it('connect leaves sync off when the server is down or does not say whose key it is', async () => {
    const down = (async () => { throw new Error('connect ECONNREFUSED'); }) as unknown as typeof fetch;
    const unreachable = await connectSync({ key: KEY, serverUrl: 'https://memindex.ai', settingsPath, fetchImpl: down });
    expect(unreachable.ok === false && unreachable.message).toContain('ECONNREFUSED');
    expect((await connectSync({ key: KEY, serverUrl: 'https://memindex.ai', settingsPath, fetchImpl: answer(500) })).ok).toBe(false);
    expect((await connectSync({ key: KEY, serverUrl: 'https://memindex.ai', settingsPath, fetchImpl: answer(200, {}) })).ok).toBe(false);
    expect(saved()).toEqual({ MEMINDEX_MODEL: 'kept-model' });
  });

  it('connect refuses to overwrite a settings file it cannot read', async () => {
    writeFileSync(settingsPath, '{ not json');
    const result = await connectSync({ key: KEY, serverUrl: 'https://memindex.ai', settingsPath, fetchImpl: answer(200, { userId: TEAM }) });
    expect(result.ok).toBe(false);
    expect(readFileSync(settingsPath, 'utf8')).toBe('{ not json');
  });

  it('disconnect blanks the three sync settings and keeps the rest', async () => {
    await connectSync({ key: KEY, serverUrl: 'https://memindex.ai', settingsPath, fetchImpl: answer(200, { userId: TEAM }) });
    expect(disconnectSync(settingsPath)).toEqual({ ok: true });
    expect(saved()).toEqual({
      MEMINDEX_MODEL: 'kept-model',
      MEMINDEX_CLOUD_SYNC_TOKEN: '',
      MEMINDEX_CLOUD_SYNC_USER_ID: '',
      MEMINDEX_CLOUD_SYNC_HUB_URL: '',
    });
  });

  it('status says in plain words whether sync is off, healthy, waiting or refused', () => {
    expect(describeStatus({ configured: false })[0]).toContain('Sync is off');
    const healthy = describeStatus({ configured: true, deviceId: 'dev-1', hub: { reachable: true }, pending: { observations: 0, prompts: 0 } });
    expect(healthy).toEqual(['Sync is on. This machine is dev-1.', 'The hub answered just now.', 'Nothing is waiting to upload.']);
    const waiting = describeStatus({ configured: true, deviceId: 'dev-1', hub: { reachable: false, error: 'timeout' }, pending: { observations: 2, prompts: 1 }, lastError: 'boom', authError: 'x' });
    expect(waiting.join('\n')).toContain('3 items are waiting to upload.');
    expect(waiting.join('\n')).toContain('did not answer: timeout');
    expect(waiting.join('\n')).toContain('Last problem: boom');
    expect(waiting.join('\n')).toContain('refused this machine');
  });

  it('status ends on its own instead of stopping Node while the request is closing', async () => {
    const lines: string[] = [];
    const exit = spyOn(process, 'exit').mockImplementation(((code: number) => { throw new Error(`exit ${code}`); }) as never);
    spies.push(exit, spyOn(console, 'log').mockImplementation(value => { lines.push(String(value)); }));
    spies.push(spyOn(console, 'error').mockImplementation(value => { lines.push(String(value)); }));
    spies.push(spyOn(globalThis, 'fetch').mockImplementation((async () => { throw new Error('no worker'); }) as unknown as typeof fetch));
    const before = process.exitCode;
    try {
      await runSyncCommand(['status']);
      expect(exit).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      expect(lines).not.toHaveLength(0);
    } finally {
      process.exitCode = before ?? 0;
    }
  });

  it('an unknown sync command says what the choices are and exits 1', async () => {
    const errors: string[] = [];
    spies.push(spyOn(console, 'error').mockImplementation(value => { errors.push(String(value)); }));
    spies.push(spyOn(process, 'exit').mockImplementation(((code: number) => { throw new Error(`exit ${code}`); }) as never));
    await expect(runSyncCommand(['sideways'])).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain('connect | status | disconnect');
  });

  it('is registered in the real command line: a wrong choice prints the list and exits 1', () => {
    const run = Bun.spawnSync([process.execPath, resolve(import.meta.dir, '../../src/npx-cli/index.ts'), 'sync', 'sideways'], {
      env: { ...process.env, MEMINDEX_DATA_DIR: dir, HOME: dir },
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr.toString()).toContain('connect | status | disconnect');
  });
});
