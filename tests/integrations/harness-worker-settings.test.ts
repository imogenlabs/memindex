import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveHarnessWorkerUrl } from '../../src/integrations/harness-worker.js';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';

let dir: string;
let previous: Record<string, string | undefined>;
const keys = [
  'MEMINDEX_DATA_DIR', 'MEMINDEX_WORKER_HOST', 'MEMINDEX_WORKER_PORT',
  'AGENT_MEM_WORKER_PORT', 'CLAUDE_MEM_WORKER_PORT',
];
beforeEach(() => {
  previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  dir = mkdtempSync(join(tmpdir(), 'cmem-harness-settings-'));
  getOrCreateWorkerSecret(dir);
  process.env.MEMINDEX_DATA_DIR = dir;
  delete process.env.MEMINDEX_WORKER_HOST; delete process.env.MEMINDEX_WORKER_PORT;
  delete process.env.AGENT_MEM_WORKER_PORT; delete process.env.CLAUDE_MEM_WORKER_PORT;
});
afterEach(() => {
  for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  rmSync(dir, { recursive: true, force: true });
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
it('still reads the older AGENT_MEM_ and CLAUDE_MEM_ names, in that order', () => {
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '40700' }));
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40700');
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '40700', AGENT_MEM_WORKER_PORT: '40701' }));
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40701');
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '40700', AGENT_MEM_WORKER_PORT: '40701', MEMINDEX_WORKER_PORT: '40702' }));
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40702');
  process.env.CLAUDE_MEM_WORKER_PORT = '40703';
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40703');
  process.env.AGENT_MEM_WORKER_PORT = '40704';
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40704');
  process.env.MEMINDEX_WORKER_PORT = '40705';
  expect(resolveHarnessWorkerUrl()).toBe('http://127.0.0.1:40705');
});
