import { test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import { answeringWorkerChallenge } from '../helpers/worker-identity.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import assert from 'node:assert/strict';
import { WorkerClient } from '../../src/integrations/dsh-plugin/worker.js';

const originalFetch = globalThis.fetch;
let dataDir: string;
let previousDataDir: string | undefined;
beforeEach(() => {
  previousDataDir = process.env.MEMINDEX_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), 'dsh-worker-errors-'));
  getOrCreateWorkerSecret(dataDir);
  process.env.MEMINDEX_DATA_DIR = dataDir;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = previousDataDir;
  removeTree(dataDir, tmpdir());
});
async function withWorker(body: unknown, run: (client: WorkerClient) => Promise<void>) {
  globalThis.fetch = answeringWorkerChallenge(async () => Response.json(body));
  await run(new WorkerClient({ baseUrl: 'http://127.0.0.1:39999', timeoutMs: 1_000 }));
}

test('timeline rejects the worker MCP error envelope even when HTTP succeeds', async () => {
  await withWorker({ isError: true, content: [{ type: 'text', text: 'Invalid observation anchor: must be a positive safe integer' }] }, async client => {
    await assert.rejects(client.timeline({ anchor: -1 }), {
      code: 'MEM_PROVIDER_ERROR',
      message: 'Invalid observation anchor: must be a positive safe integer',
    });
  });
});

test('query errors without readable text remain errors', async () => {
  await withWorker({ isError: true, content: [{ type: 'image', data: 'ignored' }] }, async client => {
    await assert.rejects(client.search({ query: 'missing' }), { code: 'MEM_PROVIDER_ERROR' });
  });
});

test('successful MCP text and observation arrays retain their existing projections', async () => {
  await withWorker({ isError: false, content: [{ type: 'text', text: 'No observations found.' }] }, async client => {
    assert.deepEqual(await client.search({ query: 'missing' }), { items: [], content: 'No observations found.' });
  });
  await withWorker([{ id: 7, title: 'Saved result' }], async client => {
    assert.deepEqual((await client.getObservations({ ids: [7] })).items, [{ id: 7, title: 'Saved result' }]);
  });
});
