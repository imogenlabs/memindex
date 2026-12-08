import { afterEach, expect, it, spyOn } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { loadMovePlanFile, moveProjectSessions, runProjectMoveSessionsCommand } from '../../../src/services/infrastructure/ProjectSessionMove.js';
import { removeTree } from '../../../src/shared/safe-remove.js';
import { computeTitleNormKey, findTier0Canonical } from '../../../src/services/sqlite/dedup-store.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'move-review-'));
  cleanups.push(() => removeTree(root, tmpdir()));
  writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'true' }));
  const store = new SessionStore(path.join(root, 'memindex.db'));
  cleanups.push(() => store.close());
  const docs = new Map<string, { sqlite_id: number; doc_type: string; project: string }>();
  let beforeUpdate: (() => Promise<void>) | undefined;
  let beforeAdd: (() => Promise<void>) | undefined;
  const spy = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
    callTool: async (tool: string, args: any) => {
      if (tool === 'chroma_add_documents') {
        await beforeAdd?.();
        args.ids.forEach((id: string, i: number) => docs.set(id, { ...args.metadatas[i] }));
      }
      if (tool === 'chroma_get_documents') {
        const selected = [...docs].filter(([, meta]) => args.where.sqlite_id.$in.includes(meta.sqlite_id));
        return { ids: selected.map(([id]) => id), metadatas: selected.map(([, meta]) => ({ ...meta })) };
      }
      if (tool === 'chroma_update_documents') {
        await beforeUpdate?.();
        args.ids.forEach((id: string, i: number) => docs.set(id, { ...docs.get(id)!, ...args.metadatas[i] }));
      }
      return {};
    },
  } as any);
  cleanups.push(() => spy.mockRestore());
  function session(memoryId: string, project = 'a', contentId = memoryId, platform = 'claude') {
    const id = store.createSDKSession(contentId, project, 'prompt', undefined, platform);
    store.ensureMemorySessionIdRegistered(id, memoryId);
    return id;
  }
  function prompt(sessionId: number, contentId: string, project = 'a') {
    const row = store.db.query(`INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (?, ?, 1, 'hello', '2026-01-01', 1) RETURNING id`).get(sessionId, contentId) as { id: number };
    docs.set(`prompt_${row.id}`, { sqlite_id: row.id, doc_type: 'user_prompt', project });
    return `prompt_${row.id}`;
  }
  const move = (sessionIds: string[], from = 'a', to = 'b') =>
    moveProjectSessions({ from, to, sessionIds, dryRun: false, dataDirectory: root });
  return { root, store, docs, session, prompt, move,
    beforeUpdate: (fn: () => Promise<void>) => { beforeUpdate = fn; },
    beforeAdd: (fn: () => Promise<void>) => { beforeAdd = fn; } };
}

it('moves only prompts linked to the selected canonical session across platforms', async () => {
  const f = fixture();
  const selected = f.session('selected', 'a', 'shared', 'claude');
  const other = f.session('other', 'a', 'shared', 'codex');
  const selectedPrompt = f.prompt(selected, 'shared');
  const otherPrompt = f.prompt(other, 'shared');
  await f.move(['selected']);
  expect(f.docs.get(selectedPrompt)?.project).toBe('b');
  expect(f.docs.get(otherPrompt)?.project).toBe('a');
});

it('does not patch prompts from a third project when retrying an old plan', async () => {
  const f = fixture();
  const id = f.session('elsewhere', 'c');
  const prompt = f.prompt(id, 'elsewhere', 'c');
  expect((await f.move(['elsewhere'])).sessions[0].status).toBe('skipped');
  expect(f.docs.get(prompt)?.project).toBe('c');
});

it('skips a session split across both projects so reversal cannot move pre-existing rows', async () => {
  const f = fixture();
  f.session('split');
  for (const project of ['a', 'b']) {
    f.store.db.query(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES ('split', ?, 'discovery', 'note', '2026-01-01', 1)`).run(project);
  }
  const result = await f.move(['split']);
  expect(result.sessions[0].status).toBe('skipped');
  expect(result.sessions[0].reason).toContain('destination');
  expect(f.store.db.query('SELECT project FROM observations ORDER BY id').all()).toEqual([{ project: 'a' }, { project: 'b' }]);
  expect(f.store.db.query('SELECT * FROM sync_outbox').all()).toHaveLength(0);
});

it('keeps search at the final SQLite project when a reversal overlaps a paused patch', async () => {
  const f = fixture();
  const id = f.session('overlap');
  const prompt = f.prompt(id, 'overlap');
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let first = true;
  f.beforeUpdate(async () => {
    if (first) { first = false; entered.resolve(); await release.promise; }
  });
  const forward = f.move(['overlap']);
  await entered.promise;
  const reverse = f.move(['overlap'], 'b', 'a');
  // Allow the reverse lookup to run if move operations are not serialized.
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  await Promise.all([forward, reverse]);
  expect(f.store.db.query('SELECT project FROM sdk_sessions WHERE id = ?').get(id)).toEqual({ project: 'a' });
  expect(f.docs.get(prompt)?.project).toBe('a');
});

it('queues a session remap even when a registered session has only prompts', async () => {
  const f = fixture();
  const id = f.session('prompt-only');
  f.prompt(id, 'prompt-only');
  const result = await f.move(['prompt-only']);
  const rows = f.store.db.query('SELECT CAST(rev AS TEXT) AS rev, body FROM sync_outbox').all() as Array<{ rev: string; body: string }>;
  expect(rows).toHaveLength(1);
  expect(rows[0].rev).toBe('1');
  expect(JSON.parse(rows[0].body)).toEqual({ op: 'remap_project', where: { project: 'a', memory_session_id: 'prompt-only' }, fields: { project: 'b' } });
  expect(result.sessions[0].rev).toBe('1');
});

for (const legacy of [false, true]) {
  it(`refreshes destination title dedup keys on the ${legacy ? 'legacy' : 'sync'} move path`, async () => {
    const f = fixture();
    f.session('dedup');
    const key = computeTitleNormKey('a', 'claude', 'A useful note');
    const row = f.store.db.query(`INSERT INTO observations
      (memory_session_id, project, type, title, title_norm_key, created_at, created_at_epoch)
      VALUES ('dedup', 'a', 'discovery', 'A useful note', ?, '2026-01-01', 1) RETURNING id`).get(key) as { id: number };
    if (legacy) f.store.db.exec('DROP TABLE sync_outbox');
    await f.move(['dedup']);
    expect(findTier0Canonical(f.store.db, 'b', computeTitleNormKey('b', 'claude', 'A useful note'), 'A useful note')?.id).toBe(row.id);
  });
}

it('reports patched fragments and already-current documents instead of SQLite target counts', async () => {
  const f = fixture();
  const id = f.session('fragments');
  const prompt = f.prompt(id, 'fragments');
  const meta = f.docs.get(prompt)!;
  f.docs.set('fragment-2', { ...meta });
  f.docs.set('fragment-3', { ...meta });
  const result = await f.move(['fragments']);
  expect(result.chromaUpdates).toBe(3);
  const retry = await f.move(['fragments']);
  expect(retry.chromaUpdates).toBe(0);
  expect((retry as any).chromaAlreadyCurrent).toBe(3);
  f.docs.clear();
  expect((await f.move(['fragments'])).chromaUpdates).toBe(0);
});

it('reports the actual failed fragment count and preserves earlier successful patches', async () => {
  const f = fixture();
  const id = f.session('failed-fragments');
  const prompt = f.prompt(id, 'failed-fragments');
  f.docs.set('fragment-2', { ...f.docs.get(prompt)! });
  f.docs.set('observation', { sqlite_id: 100, doc_type: 'observation', project: 'a' });
  let writes = 0;
  f.beforeUpdate(async () => { if (++writes === 2) throw new Error('patch unavailable'); });
  const counts = await new ChromaSync('memindex').updateProject([
    { docType: 'observation', sqliteId: 100 },
    { docType: 'user_prompt', sqliteId: f.docs.get(prompt)!.sqlite_id },
  ], 'b');
  expect(counts).toEqual({ updated: 1, alreadyCurrent: 0, failed: 2 });
  expect(f.docs.get('observation')?.project).toBe('b');
});

function plan(root: string, sessionIds: string[]) {
  const file = path.join(root, 'plan.json');
  writeFileSync(file, JSON.stringify({ from: 'a', to: 'b', sessions: sessionIds.map(memorySessionId => ({ memorySessionId, classification: 'move' })) }));
  return file;
}

const refusedWorker = (async () => { throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }); }) as any;

it('rejects oversized session identities before applying any plan entry', () => {
  const f = fixture();
  const file = plan(f.root, ['valid', 'é'.repeat(2049)]);
  expect(() => loadMovePlanFile(file)).toThrow('4096');
});

it('checks the receipt destination before sending an apply request', async () => {
  const f = fixture();
  f.session('preflight');
  const file = plan(f.root, ['preflight']);
  let requested = false;
  chmodSync(f.root, 0o500);
  try {
    await expect(runProjectMoveSessionsCommand({ planPath: file, apply: true, dataDirectory: f.root },
      (async () => { requested = true; return new Response('{}'); }) as any)).rejects.toThrow();
    expect(requested).toBe(false);
    expect(f.store.db.query('SELECT project FROM sdk_sessions').get()).toEqual({ project: 'a' });
  } finally { chmodSync(f.root, 0o700); }
});

it('recovers the original moved sessions after a worker commits but its response times out', async () => {
  const f = fixture();
  f.session('timeout');
  const file = plan(f.root, ['timeout']);
  const timedOut = (async () => {
    await f.move(['timeout']);
    throw Object.assign(new Error('timeout after commit'), { name: 'TimeoutError' });
  }) as any;
  await expect(runProjectMoveSessionsCommand({ planPath: file, apply: true, dataDirectory: f.root }, timedOut)).rejects.toThrow('timeout');
  const worker = (async () => new Response(JSON.stringify(await f.move(['timeout'])))) as any;
  const recovered = await runProjectMoveSessionsCommand({ planPath: file, apply: true, dataDirectory: f.root }, worker);
  expect(recovered.sessions[0].status).toBe('skipped');
  const receipt = JSON.parse(readFileSync(recovered.receiptPath!, 'utf8'));
  expect(receipt.sessions[0]).toMatchObject({ memorySessionId: 'timeout', classification: 'move', status: 'moved' });
  expect(receipt.totals.sessionsMoved).toBe(1);
});

it('patches and receipts committed sessions before reporting a later transaction failure', async () => {
  const f = fixture();
  const good = f.session('good');
  const goodPrompt = f.prompt(good, 'good');
  f.session('bad');
  f.store.db.exec(`CREATE TRIGGER refuse_bad BEFORE UPDATE OF project ON sdk_sessions
    WHEN OLD.memory_session_id = 'bad' BEGIN SELECT RAISE(ABORT, 'blocked session'); END`);
  const file = plan(f.root, ['good', 'bad']);
  await expect(runProjectMoveSessionsCommand({ planPath: file, apply: true, dataDirectory: f.root }, refusedWorker)).rejects.toThrow('blocked session');
  const receipts = readdirSync(f.root).filter(name => name.includes('.applied-'));
  expect(receipts).toHaveLength(1);
  const receipt = JSON.parse(readFileSync(path.join(f.root, receipts[0]), 'utf8'));
  expect(receipt.sessions).toContainEqual(expect.objectContaining({ memorySessionId: 'good', classification: 'move' }));
  expect(receipt.error).toContain('blocked session');
  expect(f.docs.get(goodPrompt)?.project).toBe('b');
  expect(f.store.db.query("SELECT project FROM sdk_sessions WHERE memory_session_id = 'bad'").get()).toEqual({ project: 'a' });
});

it('recovers completed outcomes after the final receipt write fails', async () => {
  const f = fixture();
  f.session('receipt-failure');
  const file = plan(f.root, ['receipt-failure']);
  const original = fs.writeFileSync;
  const write = spyOn(fs, 'writeFileSync').mockImplementation(((target: any, contents: any, ...args: any[]) => {
    if (String(contents).includes('"appliedAt"')) throw new Error('receipt write failed');
    return (original as any)(target, contents, ...args);
  }) as any);
  try {
    await expect(runProjectMoveSessionsCommand({ planPath: file, apply: true, dataDirectory: f.root }, refusedWorker)).rejects.toThrow('receipt write failed');
  } finally { write.mockRestore(); }
  const retry = await runProjectMoveSessionsCommand({ planPath: file, apply: true, dataDirectory: f.root }, refusedWorker);
  const receipt = JSON.parse(readFileSync(retry.receiptPath!, 'utf8'));
  expect(receipt.sessions[0]).toMatchObject({ memorySessionId: 'receipt-failure', classification: 'move', status: 'moved' });
});

it('orders project patches after an older row sync so it cannot restore the source project', async () => {
  const f = fixture();
  const id = f.session('backfill-race');
  const prompt = f.prompt(id, 'backfill-race');
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.beforeAdd(async () => { entered.resolve(); await release.promise; });
  const sync = new ChromaSync('memindex').syncUserPrompt(f.docs.get(prompt)!.sqlite_id,
    'backfill-race', 'a', 'hello', 1, 1);
  await entered.promise;
  const move = f.move(['backfill-race']);
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  await Promise.all([sync, move]);
  expect(f.docs.get(prompt)?.project).toBe('b');
});
