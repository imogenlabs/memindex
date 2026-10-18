import { expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

// Worker readiness and child exit are the completion events; this only bounds a
// hung boot on a busy runner, whose normal cold starts can exceed 30 seconds.
const HANG_GUARD_MS = 90_000;

const fixture = String.raw`
  import { strict as assert } from 'node:assert';
  import { mock } from 'bun:test';
  import { readFileSync } from 'node:fs';
  import { join, resolve } from 'node:path';
  // Source imports must not install tools into the checkout or download them.
  mock.module(resolve('src/services/worker/tree-sitter-cli-provisioning.ts'), () => ({
    provisionTreeSitterCliForPluginRoot: async () => {},
  }));
  const externalRequests = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== '127.0.0.1') {
      externalRequests.push(url.hostname);
      return Promise.reject(new Error('External network disabled by startup fixture'));
    }
    return realFetch(input, init);
  };
  const { WorkerService } = await import(resolve('src/services/worker-service.ts'));
  const worker = new WorkerService();
  try {
    await worker.start();
    await worker.initializationComplete;
    const base = 'http://127.0.0.1:' + worker.server.boundPort();
    const readiness = await fetch(base + '/api/readiness');
    assert.equal(readiness.status, 200);
    assert.equal((await readiness.json()).status, 'ready');
    assert.equal((await fetch(base + '/api/sync/status')).status, 404);
    const secret = readFileSync(join(process.env.MEMINDEX_DATA_DIR, 'worker-secret'), 'utf8');
    const saved = await fetch(base + '/api/memory/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Memindex-Secret': secret },
      body: JSON.stringify({ project: 'retired-sync-startup', title: 'Capture after startup', text: 'Old settings do not stop memory capture.' }),
    });
    assert.equal(saved.status, 200);
    const result = await saved.json();
    assert.equal(typeof result.id, 'number');
    const row = worker.dbManager.getConnection().prepare('SELECT title FROM observations WHERE id = ?').get(result.id);
    assert.deepEqual(row, { title: 'Capture after startup' });
    assert.deepEqual(externalRequests, []);
    console.log('Retired Cloud Sync settings: worker ready, memory captured, no external requests');
  } finally {
    await worker.shutdown('stop');
  }
  // The daemon CLI exits after graceful shutdown; imported WorkerService leaves
  // optional integration intervals alive, so this owned child does the same.
  process.exit(0);
`;

it('starts the worker and captures memory while ignoring retired Cloud Sync settings and environment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'retired-sync-startup-'));
  const dataDir = join(root, 'data');
  const home = join(root, 'home');
  mkdirSync(dataDir);
  mkdirSync(home);
  writeFileSync(join(dataDir, 'worker-secret'), randomBytes(32).toString('hex'), { mode: 0o600 });
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
    env: {
      MEMINDEX_CLOUD_SYNC_TOKEN: 'retired-settings-token',
      MEMINDEX_CLOUD_SYNC_USER_ID: 'retired-user',
      MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://retired-hub.invalid',
      MEMINDEX_CLOUD_SYNC_DEVICE_ID: 'retired-device',
      MEMINDEX_CLOUD_SYNC_WS: 'true',
      MEMINDEX_CHROMA_ENABLED: 'false',
      MEMINDEX_TRANSCRIPTS_ENABLED: 'false',
      MEMINDEX_FOLDER_CLAUDEMD_ENABLED: 'false',
    },
  }));
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    child = Bun.spawn([process.execPath, '-e', fixture], {
      cwd: resolve(import.meta.dir, '../..'),
      env: {
        PATH: process.env.PATH ?? '', HOME: home, TMPDIR: tmpdir(),
        MEMINDEX_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: join(home, '.claude'),
        CLAUDE_PLUGIN_ROOT: resolve(import.meta.dir, '../../plugin'),
        MEMINDEX_WORKER_PORT: '0', MEMINDEX_WORKER_HOST: '127.0.0.1',
        MEMINDEX_TELEMETRY_DISABLED: 'true', MEMINDEX_CHROMA_ENABLED: 'false',
        MEMINDEX_TRANSCRIPTS_ENABLED: 'false', MEMINDEX_IDLE_EXIT_SEC: '0',
        MEMINDEX_CLOUD_SYNC_TOKEN: 'retired-env-token',
        MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://retired-env-hub.invalid',
        MEMINDEX_CLOUD_SYNC_USER_ID: 'retired-env-user',
        MSGPACKR_NATIVE_ACCELERATION_DISABLED: 'true',
      },
      stdout: 'pipe', stderr: 'pipe', timeout: HANG_GUARD_MS,
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect(exitCode, stdout + stderr).toBe(0);
    expect(stdout + stderr).toContain('worker ready, memory captured, no external requests');
  } finally {
    if (child && child.exitCode === null) { child.kill(); await child.exited; }
    rmSync(root, { recursive: true, force: true });
  }
}, HANG_GUARD_MS + 15_000);
