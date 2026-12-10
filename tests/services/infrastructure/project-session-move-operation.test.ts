import { afterEach, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { moveProjectSessions, runProjectMoveSessionsCommand } from '../../../src/services/infrastructure/ProjectSessionMove.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const refusedWorker = (async () => { throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }); }) as any;

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'move-operation-'));
  cleanups.push(() => removeTree(root, tmpdir()));
  writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'false' }));
  const store = new SessionStore(path.join(root, 'memindex.db'));
  cleanups.push(() => store.close());
  for (const memoryId of ['shared', 'other']) {
    const id = store.createSDKSession(memoryId, 'a', 'prompt');
    store.ensureMemorySessionIdRegistered(id, memoryId);
  }
  const plan = (name: string, ids: string[], from = 'a', to = 'b') => {
    const file = path.join(root, name);
    writeFileSync(file, JSON.stringify({ from, to, sessions: ids.map(memorySessionId => ({ memorySessionId, classification: 'move' })) }));
    return file;
  };
  const run = (planPath: string) => runProjectMoveSessionsCommand({ planPath, apply: true, dataDirectory: root }, refusedWorker);
  return { root, store, plan, run };
}

it('reverses only the sessions moved by the overlapping plan that owns the receipt', async () => {
  const f = fixture();
  await f.run(f.plan('first.json', ['shared']));
  const second = await f.run(f.plan('second.json', ['shared', 'other']));
  const receipt = JSON.parse(readFileSync(second.receiptPath!, 'utf8'));
  expect(receipt.sessions).toEqual([
    expect.objectContaining({ memorySessionId: 'shared', classification: 'skipped' }),
    expect.objectContaining({ memorySessionId: 'other', classification: 'move' }),
  ]);
  const reverse = f.plan('reverse.json', receipt.sessions.filter((s: any) => s.classification === 'move').map((s: any) => s.memorySessionId), 'b', 'a');
  await f.run(reverse);
  expect(f.store.db.query('SELECT memory_session_id, project FROM sdk_sessions ORDER BY memory_session_id').all()).toEqual([
    { memory_session_id: 'other', project: 'a' },
    { memory_session_id: 'shared', project: 'b' },
  ]);
});

it('recovers a lost response from an unchanged plan copied to a different path', async () => {
  const f = fixture();
  const original = f.plan('original.json', ['shared', 'other']);
  const lostResponse = (async (_url: string, init: RequestInit) => {
    await moveProjectSessions({ ...JSON.parse(init.body as string), dataDirectory: f.root });
    throw Object.assign(new Error('response lost'), { name: 'TimeoutError' });
  }) as any;
  await expect(runProjectMoveSessionsCommand({ planPath: original, apply: true, dataDirectory: f.root }, lostResponse)).rejects.toThrow('response lost');
  const copy = path.join(f.root, 'copy.json');
  copyFileSync(original, copy);
  const recovered = await f.run(copy);
  const receipt = JSON.parse(readFileSync(recovered.receiptPath!, 'utf8'));
  expect(receipt.sessions.map((s: any) => s.classification)).toEqual(['move', 'move']);
  expect(receipt.totals.sessionsMoved).toBe(2);
});

it('recovers the same selection regardless of order and duplicate session IDs', async () => {
  const f = fixture();
  await f.run(f.plan('original.json', ['shared', 'other']));
  const retry = await f.run(f.plan('retry.json', ['other', 'shared', 'other']));
  expect(retry.receiptSessions?.map(s => s.status)).toEqual(['moved', 'moved']);
});
