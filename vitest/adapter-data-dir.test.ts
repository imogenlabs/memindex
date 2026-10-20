import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import memIndexPlugin from '../integrations/openclaw/src/index';
import memIndexBridge from '../integrations/omp/hooks/memindex';

const fixture = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', () => ({ homedir: () => fixture.home }));
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each(['win32', 'linux'])('resolves OpenClaw ~\\ data directories according to platform: %s', async platformName => {
  fixture.home = path.resolve('.scratch/auth-tests/openclaw-home');
  const dataDir = path.join(fixture.home, 'memory');
  mkdirSync(dataDir, { recursive: true });
  const secret = 'ab'.repeat(32);
  writeFileSync(path.join(dataDir, 'worker-secret'), secret, { mode: 0o600 });
  Object.defineProperty(process, 'platform', { value: platformName });
  vi.stubEnv('MEMINDEX_DATA_DIR', '~\\memory');
  const requests: Array<{ url: string; secret: string | null }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const header = new Headers(init?.headers).get('X-Memindex-Secret');
    requests.push({ url: String(input), secret: header });
    return new Response('{}', { status: header === secret ? 200 : 401 });
  });
  const handlers = new Map<string, Function>();
  memIndexPlugin({
    pluginConfig: {}, logger: { info() {}, warn() {}, error() {} },
    registerService() {}, registerCommand() {},
    on(name: string, handler: Function) { handlers.set(name, handler); },
  } as any);
  const ctx = { sessionKey: 'windows-data-dir', workspaceDir: 'C:\\project' };
  await handlers.get('session_start')!({ sessionId: 'windows' }, ctx);
  await handlers.get('after_tool_call')!({ toolName: 'Read', result: 'memory' }, ctx);
  const expected = platformName === 'win32' ? [{ url: expect.any(String), secret }] : [];
  expect(requests.filter(r => r.url.endsWith('/api/sessions/init'))).toEqual(expected);
  expect(requests.filter(r => r.url.endsWith('/api/sessions/observations'))).toEqual(expected);
});

it.each(['~\\memory', '~/memory', '~'])('authenticates OMP capture with a home-relative data directory: %s', async configured => {
  fixture.home = path.resolve('.scratch/auth-tests/omp-home');
  const dataDir = configured === '~' ? fixture.home : path.join(fixture.home, 'memory');
  mkdirSync(dataDir, { recursive: true });
  const secret = 'cd'.repeat(32);
  writeFileSync(path.join(dataDir, 'worker-secret'), secret, { mode: 0o600 });
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.stubEnv('MEMINDEX_DATA_DIR', configured);
  const requests: Array<{ url: string; secret: string | null }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const header = new Headers(init?.headers).get('X-Memindex-Secret');
    requests.push({ url: String(input), secret: header });
    return new Response('{}', { status: header === secret ? 200 : 401 });
  });
  const handlers = new Map<string, Function>();
  memIndexBridge({ on(name: string, handler: Function) { handlers.set(name, handler); } } as any);
  await handlers.get('session_start')!();
  await handlers.get('before_agent_start')!({ prompt: 'Remember this prompt' }, { cwd: 'C:\\project' });
  // Context is awaited; its request lets the detached init chain finish first.
  await handlers.get('context')!({ messages: [] }, { cwd: 'C:\\project' });
  expect(requests.filter(r => r.url.endsWith('/api/sessions/init'))).toEqual([
    { url: expect.any(String), secret },
  ]);
});
