import { removeTree } from '../../src/shared/safe-remove.js';
import { HOOK_TIMEOUTS, getTimeout } from '../../src/shared/hook-constants.js';
import { answeringWorkerChallenge } from '../helpers/worker-identity.js';
import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarnessWorkerClient, readHarnessBooleanSetting, resolveHarnessContextTimeoutMs, resolveHarnessWorkerUrl } from '../../src/integrations/harness-worker.js';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';

let dir: string;
let previous: Record<string, string | undefined>;
const keys = [
  'MEMINDEX_DATA_DIR', 'MEMINDEX_WORKER_HOST', 'MEMINDEX_WORKER_PORT',
  'AGENT_MEM_WORKER_PORT',
];
beforeEach(() => {
  previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  dir = mkdtempSync(join(tmpdir(), 'memindex-harness-settings-'));
  getOrCreateWorkerSecret(dir);
  process.env.MEMINDEX_DATA_DIR = dir;
  delete process.env.MEMINDEX_WORKER_HOST; delete process.env.MEMINDEX_WORKER_PORT;
  delete process.env.AGENT_MEM_WORKER_PORT;
});
afterEach(() => {
  for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  removeTree(dir, tmpdir());
});
it('honors BOM and nested settings, normalizes localhost, and prefers environment overrides', () => {
  writeFileSync(join(dir, 'settings.json'), '\uFEFF' + JSON.stringify({ env: { MEMINDEX_WORKER_PORT: '40500', MEMINDEX_WORKER_HOST: 'localhost' } }));
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40500');
  process.env.MEMINDEX_WORKER_PORT = '40501';
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40501');
});
it('brackets IPv6 and resolves flat settings', () => {
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '40500', MEMINDEX_WORKER_HOST: '::1' }));
  expect(resolveHarnessWorkerUrl()).toBe('http://[::1]:40500');
});
it('still reads the older AGENT_MEM_ name', () => {
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ AGENT_MEM_WORKER_PORT: '40701' }));
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40701');
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ AGENT_MEM_WORKER_PORT: '40701', MEMINDEX_WORKER_PORT: '40702' }));
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40702');
  process.env.AGENT_MEM_WORKER_PORT = '40704';
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40704');
  process.env.MEMINDEX_WORKER_PORT = '40705';
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40705');
});

it('gives context renders the hooks API budget, configurable like the hooks', () => {
  const key = 'MEMINDEX_API_TIMEOUT_MS';
  const before = process.env[key];
  delete process.env[key];
  try {
    expect(resolveHarnessContextTimeoutMs()).toBe(getTimeout(HOOK_TIMEOUTS.API_REQUEST));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { [key]: '45000' } }));
    expect(resolveHarnessContextTimeoutMs()).toBe(45_000);
    process.env[key] = '60000';
    expect(resolveHarnessContextTimeoutMs()).toBe(60_000);
    for (const bad of ['abc', '10', '999999999']) {
      process.env[key] = bad;
      expect(resolveHarnessContextTimeoutMs()).toBe(getTimeout(HOOK_TIMEOUTS.API_REQUEST));
    }
  } finally {
    if (before === undefined) delete process.env[key]; else process.env[key] = before;
  }
});

it('uses that budget for the context request instead of the 5 s cap', async () => {
  const key = 'MEMINDEX_API_TIMEOUT_MS';
  const before = process.env[key];
  const realFetch = globalThis.fetch;
  // Stand-in for a busy worker: every response would arrive after 2 s.
  globalThis.fetch = answeringWorkerChallenge(((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const signal = init?.signal;
    const timer = setTimeout(() => resolve(new Response('memory')), 2_000);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); });
  })) as typeof fetch);
  try {
    process.env[key] = '600';
    const client = createHarnessWorkerClient();
    const started = Date.now();
    await expect(client.context(new URLSearchParams({ cwd: '/tmp' }))).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1_500);
    process.env[key] = '4000';
    client.reset();
    expect(await client.context(new URLSearchParams({ cwd: '/tmp' }))).toBe('memory');
  } finally {
    globalThis.fetch = realFetch;
    if (before === undefined) delete process.env[key]; else process.env[key] = before;
  }
});

it('reads boolean harness settings with env override over settings.json and default fallback', () => {
  const key = 'MEMINDEX_PI_TOOL_HINT_ENABLED';
  const before = process.env[key];
  delete process.env[key];
  try {
    expect(readHarnessBooleanSetting(key, false)).toBe(false);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ [key]: 'true' }));
    expect(readHarnessBooleanSetting(key, false)).toBe(true);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ [key]: true }));
    expect(readHarnessBooleanSetting(key, false)).toBe(true);
    process.env[key] = 'false';
    expect(readHarnessBooleanSetting(key, false)).toBe(false);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ [key]: 'false' }));
    process.env[key] = 'true';
    expect(readHarnessBooleanSetting(key, false)).toBe(true);
  } finally {
    if (before === undefined) delete process.env[key]; else process.env[key] = before;
  }
});

it('disables connection reuse on live POSTs without changing context reads', async () => {
  const original = globalThis.fetch;
  const requests: RequestInit[] = [];
  globalThis.fetch = answeringWorkerChallenge(async (_url: string, init: RequestInit = {}) => {
    requests.push(init);
    return new Response('{}');
  }) as typeof fetch;
  try {
    const worker = createHarnessWorkerClient();
    await worker.post('/api/sessions/summarize', { contentSessionId: 'session' });
    await worker.context(new URLSearchParams());
    expect(requests[0]).toMatchObject({ method: 'POST', keepalive: false });
    expect(requests[1].keepalive).toBeUndefined();
  } finally { globalThis.fetch = original; }
});
