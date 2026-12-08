import { afterAll, afterEach, describe, expect, it, mock } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { removeTree } from '../../../src/shared/safe-remove.js';
import * as realChromaMcpManager from '../../../src/services/sync/ChromaMcpManager.js';

const realChromaMcpManagerSnapshot = { ...realChromaMcpManager };

type MockChromaCall = { tool: string; args: Record<string, any> };
let chromaCalls: MockChromaCall[] = [];
let chromaDocs: Map<string, { sqlite_id: number; doc_type: string; project: string }> = new Map();
let chromaShouldFail = false;

mock.module('../../../src/services/sync/ChromaMcpManager.js', () => ({
  ChromaMcpManager: {
    getInstance: () => ({
      callTool: async (tool: string, args: Record<string, any>) => {
        chromaCalls.push({ tool, args });
        if (chromaShouldFail && (tool === 'chroma_get_documents' || tool === 'chroma_update_documents')) {
          throw new Error('simulated chroma failure');
        }
        if (tool === 'chroma_create_collection') return {};
        if (tool === 'chroma_get_documents') {
          const wantedIds: number[] = args?.where?.sqlite_id?.$in ?? [];
          const ids: string[] = [];
          const metadatas: Array<Record<string, any>> = [];
          for (const [docId, meta] of chromaDocs.entries()) {
            if (wantedIds.includes(meta.sqlite_id)) {
              ids.push(docId);
              metadatas.push({ ...meta });
            }
          }
          return { ids, metadatas };
        }
        if (tool === 'chroma_update_documents') {
          const ids: string[] = args.ids ?? [];
          const metadatas: Array<Record<string, any>> = args.metadatas ?? [];
          ids.forEach((id, idx) => {
            const existing = chromaDocs.get(id);
            if (existing) {
              chromaDocs.set(id, { ...existing, ...metadatas[idx] });
            }
          });
          return {};
        }
        return {};
      },
    }),
  },
}));

import {
  formatProjectSessionMoveResult,
  moveProjectSessions,
  parseProjectMoveApplyArgs,
  runProjectMoveSessionsCommand,
  type ProjectSessionMoveReceipt,
} from '../../../src/services/infrastructure/ProjectSessionMove.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    removeTree(dir, tmpdir());
  }
  chromaCalls = [];
  chromaDocs = new Map();
  chromaShouldFail = false;
});

afterAll(() => {
  mock.module('../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpManagerSnapshot);
});

function freshWorkspace(): { root: string; dataDirectory: string; dbPath: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'memindex-session-move-'));
  tempRoots.push(root);
  const dataDirectory = path.join(root, 'data');
  mkdirSync(dataDirectory, { recursive: true });
  return { root, dataDirectory, dbPath: path.join(dataDirectory, 'memindex.db') };
}

function seedSession(
  store: SessionStore,
  opts: {
    memoryId: string;
    project: string;
    obsCount?: number;
    withSummary?: boolean;
    syncedAt?: string | null;
    syncRev?: number;
    originDeviceId?: string | null;
  }
): { sessionDbId: number; obsIds: number[]; summaryIds: number[] } {
  const sessionDbId = store.createSDKSession(`content-${opts.memoryId}`, opts.project, `prompt for ${opts.memoryId}`);
  store.ensureMemorySessionIdRegistered(sessionDbId, opts.memoryId);

  const obsIds: number[] = [];
  const count = opts.obsCount ?? 1;
  for (let i = 0; i < count; i++) {
    const obsId = store.importObservation({
      memory_session_id: opts.memoryId,
      project: opts.project,
      text: `note ${i + 1}`,
      type: 'discovery',
      title: `${opts.memoryId} note ${i + 1}`,
      subtitle: null,
      facts: null,
      narrative: null,
      concepts: null,
      files_read: null,
      files_modified: null,
      prompt_number: i + 1,
      discovery_tokens: 0,
      created_at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      created_at_epoch: 1_700_000_000_000 + i * 1000,
    }).id;
    obsIds.push(obsId);
    if (opts.syncedAt !== undefined || opts.syncRev !== undefined || opts.originDeviceId !== undefined) {
      store.db.prepare(
        'UPDATE observations SET synced_at = ?, sync_rev = ?, origin_device_id = ? WHERE id = ?'
      ).run(
        opts.syncedAt ?? null,
        opts.syncRev ?? 0,
        opts.originDeviceId ?? null,
        obsId
      );
    }
    chromaDocs.set(`obs_${obsId}`, { sqlite_id: obsId, doc_type: 'observation', project: opts.project });
  }

  const summaryIds: number[] = [];
  if (opts.withSummary !== false) {
    const summaryId = store.storeSummary(
      opts.memoryId,
      opts.project,
      {
        request: `request ${opts.memoryId}`,
        investigated: 'investigated',
        learned: 'learned',
        completed: 'completed',
        next_steps: 'next',
        notes: null,
      },
      1,
      0,
      1_700_000_005_000
    ).id;
    summaryIds.push(summaryId);
    if (opts.syncedAt !== undefined || opts.syncRev !== undefined || opts.originDeviceId !== undefined) {
      store.db.prepare(
        'UPDATE session_summaries SET synced_at = ?, sync_rev = ?, origin_device_id = ? WHERE id = ?'
      ).run(
        opts.syncedAt ?? null,
        opts.syncRev ?? 0,
        opts.originDeviceId ?? null,
        summaryId
      );
    }
    chromaDocs.set(`sum_${summaryId}`, { sqlite_id: summaryId, doc_type: 'session_summary', project: opts.project });
  }

  return { sessionDbId, obsIds, summaryIds };
}

function writePlan(
  root: string,
  from: string,
  to: string,
  sessions: Array<{ memorySessionId: string | null; classification: 'move' | 'stay' | 'undecided' }>,
  filename = 'move-plan.json'
): string {
  const planPath = path.join(root, filename);
  writeFileSync(
    planPath,
    JSON.stringify({ dryRun: true, from, to, database: 'memindex.db', sessions }, null, 2),
    'utf8'
  );
  return planPath;
}

const refusedWorker = (async () => {
  const err = new Error('connect ECONNREFUSED 127.0.0.1:37777') as NodeJS.ErrnoException;
  err.code = 'ECONNREFUSED';
  throw err;
}) as unknown as typeof import('../../../src/shared/worker-utils.js').workerHttpRequest;

describe('projects move (apply step for plan-move)', () => {
  it('dry run writes nothing to sqlite, sync_outbox, chroma, or disk and prints "Nothing was written"', async () => {
    const { root, dataDirectory, dbPath } = freshWorkspace();
    const store = new SessionStore(dbPath);
    seedSession(store, { memoryId: 'mem-move', project: 'proj-a', obsCount: 2, withSummary: true });
    seedSession(store, { memoryId: 'mem-stay', project: 'proj-a', obsCount: 1, withSummary: true });
    store.close();

    const planPath = writePlan(root, 'proj-a', 'proj-b', [
      { memorySessionId: 'mem-move', classification: 'move' },
      { memorySessionId: 'mem-stay', classification: 'stay' },
    ]);

    const result = await runProjectMoveSessionsCommand({ planPath, apply: false, dataDirectory }, refusedWorker);
    expect(result.dryRun).toBe(true);
    expect(result.ranIn).toBe('cli');
    expect(result.receiptPath).toBeUndefined();
    expect(result.sessions).toEqual([
      {
        memorySessionId: 'mem-move',
        status: 'would-move',
        observations: 2,
        summaries: 1,
        sdkSessions: 1,
        rev: '0',
      },
    ]);
    expect(result.totals).toEqual({
      sessionsMoved: 1,
      sessionsSkipped: 0,
      observations: 2,
      summaries: 1,
      sdkSessions: 1,
    });

    const formatted = formatProjectSessionMoveResult(result);
    expect(formatted).toContain('mem-move');
    expect(formatted).toContain('Nothing was written');

    // No receipt written next to the plan file
    expect(readdirSync(root).filter(f => f.includes('.applied-'))).toEqual([]);

    // SQLite rows and sync_outbox untouched
    const verify = new SessionStore(dbPath);
    const obsProjects = verify.db.prepare('SELECT DISTINCT project FROM observations').all() as Array<{ project: string }>;
    const sumProjects = verify.db.prepare('SELECT DISTINCT project FROM session_summaries').all() as Array<{ project: string }>;
    const sdkProjects = verify.db.prepare('SELECT DISTINCT project FROM sdk_sessions').all() as Array<{ project: string }>;
    const outboxCount = (verify.db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number }).n;
    verify.close();

    expect(obsProjects).toEqual([{ project: 'proj-a' }]);
    expect(sumProjects).toEqual([{ project: 'proj-a' }]);
    expect(sdkProjects).toEqual([{ project: 'proj-a' }]);
    expect(outboxCount).toBe(0);
    expect(chromaCalls).toEqual([]);
  });

  it('apply moves only classification=move sessions, leaves stay/undecided/unlisted sessions alone, queues per-session remap_project, and preserves foreign synced_at', async () => {
    const { root, dataDirectory, dbPath } = freshWorkspace();
    const store = new SessionStore(dbPath);
    const nativeMove = seedSession(store, {
      memoryId: 'mem-native',
      project: 'proj-a',
      obsCount: 2,
      withSummary: true,
      syncedAt: '2026-12-01T00:00:00.000Z',
      syncRev: 4,
      originDeviceId: null,
    });
    const foreignMove = seedSession(store, {
      memoryId: 'mem-foreign',
      project: 'proj-a',
      obsCount: 1,
      withSummary: true,
      syncedAt: '2026-12-01T00:00:00.000Z',
      syncRev: 7,
      originDeviceId: 'other-device-1',
    });
    seedSession(store, { memoryId: 'mem-stay', project: 'proj-a', obsCount: 1, withSummary: true });
    seedSession(store, { memoryId: 'mem-undecided', project: 'proj-a', obsCount: 1, withSummary: true });
    seedSession(store, { memoryId: 'mem-unlisted', project: 'proj-a', obsCount: 1, withSummary: true });
    store.close();

    const planPath = writePlan(root, 'proj-a', 'proj-b', [
      { memorySessionId: 'mem-native', classification: 'move' },
      { memorySessionId: 'mem-foreign', classification: 'move' },
      { memorySessionId: 'mem-stay', classification: 'stay' },
      { memorySessionId: 'mem-undecided', classification: 'undecided' },
    ]);

    const result = await runProjectMoveSessionsCommand({ planPath, apply: true, dataDirectory }, refusedWorker);
    expect(result.dryRun).toBe(false);
    expect(result.totals).toEqual({
      sessionsMoved: 2,
      sessionsSkipped: 0,
      observations: 3,
      summaries: 2,
      sdkSessions: 2,
    });
    expect(result.chromaUpdates).toBe(5);
    expect(result.chromaFailed).toBe(0);
    expect(result.receiptPath).toBeDefined();
    expect(existsSync(result.receiptPath!)).toBe(true);

    const verify = new SessionStore(dbPath);
    const obsRows = verify.db.prepare(
      'SELECT memory_session_id, project, CAST(sync_rev AS TEXT) AS sync_rev, synced_at, origin_device_id FROM observations ORDER BY id'
    ).all() as Array<{
      memory_session_id: string;
      project: string;
      sync_rev: string;
      synced_at: string | null;
      origin_device_id: string | null;
    }>;
    const sumRows = verify.db.prepare(
      'SELECT memory_session_id, project, CAST(sync_rev AS TEXT) AS sync_rev, synced_at, origin_device_id FROM session_summaries ORDER BY id'
    ).all() as Array<{
      memory_session_id: string;
      project: string;
      sync_rev: string;
      synced_at: string | null;
      origin_device_id: string | null;
    }>;
    const sdkRows = verify.db.prepare(
      'SELECT memory_session_id, project FROM sdk_sessions ORDER BY id'
    ).all() as Array<{ memory_session_id: string; project: string }>;
    const outboxRows = verify.db.prepare(
      'SELECT CAST(rev AS TEXT) AS rev, body FROM sync_outbox ORDER BY id'
    ).all() as Array<{ rev: string; body: string }>;
    verify.close();

    // Native rows: moved to proj-b, sync_rev bumped 4 -> 5, synced_at re-nulled
    for (const row of obsRows.filter(r => r.memory_session_id === 'mem-native')) {
      expect(row.project).toBe('proj-b');
      expect(row.sync_rev).toBe('5');
      expect(row.synced_at).toBeNull();
    }
    const nativeSum = sumRows.find(r => r.memory_session_id === 'mem-native')!;
    expect(nativeSum.project).toBe('proj-b');
    expect(nativeSum.sync_rev).toBe('5');
    expect(nativeSum.synced_at).toBeNull();

    // Foreign rows: moved to proj-b, sync_rev bumped 7 -> 8, synced_at preserved
    const foreignObs = obsRows.find(r => r.memory_session_id === 'mem-foreign')!;
    expect(foreignObs.project).toBe('proj-b');
    expect(foreignObs.sync_rev).toBe('8');
    expect(foreignObs.synced_at).toBe('2026-12-01T00:00:00.000Z');
    const foreignSum = sumRows.find(r => r.memory_session_id === 'mem-foreign')!;
    expect(foreignSum.project).toBe('proj-b');
    expect(foreignSum.sync_rev).toBe('8');
    expect(foreignSum.synced_at).toBe('2026-12-01T00:00:00.000Z');

    // stay, undecided, and unlisted sessions remain in proj-a across all tables
    for (const untouched of ['mem-stay', 'mem-undecided', 'mem-unlisted']) {
      expect(obsRows.filter(r => r.memory_session_id === untouched).every(r => r.project === 'proj-a')).toBe(true);
      expect(sumRows.filter(r => r.memory_session_id === untouched).every(r => r.project === 'proj-a')).toBe(true);
      expect(sdkRows.find(r => r.memory_session_id === untouched)?.project).toBe('proj-a');
    }

    // sdk_sessions moved for moved sessions
    expect(sdkRows.find(r => r.memory_session_id === 'mem-native')?.project).toBe('proj-b');
    expect(sdkRows.find(r => r.memory_session_id === 'mem-foreign')?.project).toBe('proj-b');

    // One remap_project mutation queued per moved session with where {project, memory_session_id}
    expect(outboxRows.map(r => ({ rev: r.rev, body: JSON.parse(r.body) }))).toEqual([
      {
        rev: '5',
        body: {
          op: 'remap_project',
          where: { project: 'proj-a', memory_session_id: 'mem-native' },
          fields: { project: 'proj-b' },
        },
      },
      {
        rev: '8',
        body: {
          op: 'remap_project',
          where: { project: 'proj-a', memory_session_id: 'mem-foreign' },
          fields: { project: 'proj-b' },
        },
      },
    ]);

    // Chroma metadata patched for moved docs only
    for (const id of nativeMove.obsIds) expect(chromaDocs.get(`obs_${id}`)?.project).toBe('proj-b');
    for (const id of foreignMove.obsIds) expect(chromaDocs.get(`obs_${id}`)?.project).toBe('proj-b');
    for (const id of nativeMove.summaryIds) expect(chromaDocs.get(`sum_${id}`)?.project).toBe('proj-b');
    for (const id of foreignMove.summaryIds) expect(chromaDocs.get(`sum_${id}`)?.project).toBe('proj-b');

    // Receipt content and reversibility by swapping from/to
    const receipt = JSON.parse(readFileSync(result.receiptPath!, 'utf8')) as ProjectSessionMoveReceipt;
    expect(receipt.from).toBe('proj-a');
    expect(receipt.to).toBe('proj-b');
    expect(receipt.sessions).toEqual([
      {
        memorySessionId: 'mem-native',
        classification: 'move',
        status: 'moved',
        observations: 2,
        summaries: 1,
        sdkSessions: 1,
        rev: '5',
      },
      {
        memorySessionId: 'mem-foreign',
        classification: 'move',
        status: 'moved',
        observations: 1,
        summaries: 1,
        sdkSessions: 1,
        rev: '8',
      },
    ]);

    // Reverse using the receipt with from/to swapped
    const reversePlanPath = path.join(root, 'reverse-plan.json');
    writeFileSync(reversePlanPath, JSON.stringify({ ...receipt, from: receipt.to, to: receipt.from }, null, 2));
    const reversed = await runProjectMoveSessionsCommand({ planPath: reversePlanPath, apply: true, dataDirectory }, refusedWorker);
    expect(reversed.totals.sessionsMoved).toBe(2);
    expect(reversed.totals.observations).toBe(3);

    const verifyBack = new SessionStore(dbPath);
    const backProjects = verifyBack.db.prepare('SELECT DISTINCT project FROM observations').all() as Array<{ project: string }>;
    verifyBack.close();
    expect(backProjects).toEqual([{ project: 'proj-a' }]);
  });

  it('re-running apply is a no-op and skips sessions no longer in from', async () => {
    const { root, dataDirectory, dbPath } = freshWorkspace();
    const store = new SessionStore(dbPath);
    seedSession(store, { memoryId: 'mem-1', project: 'proj-a', obsCount: 1, withSummary: true });
    seedSession(store, { memoryId: 'mem-already-elsewhere', project: 'proj-c', obsCount: 1, withSummary: true });
    store.close();

    const planPath = writePlan(root, 'proj-a', 'proj-b', [
      { memorySessionId: 'mem-1', classification: 'move' },
      { memorySessionId: 'mem-already-elsewhere', classification: 'move' },
      { memorySessionId: 'mem-missing', classification: 'move' },
    ]);

    const first = await runProjectMoveSessionsCommand({ planPath, apply: true, dataDirectory }, refusedWorker);
    expect(first.totals.sessionsMoved).toBe(1);
    expect(first.totals.sessionsSkipped).toBe(2);
    expect(first.sessions[1]).toMatchObject({
      memorySessionId: 'mem-already-elsewhere',
      status: 'skipped',
      reason: 'already moved / not found',
    });
    expect(first.sessions[2]).toMatchObject({
      memorySessionId: 'mem-missing',
      status: 'skipped',
      reason: 'already moved / not found',
    });

    const verifyAfterFirst = new SessionStore(dbPath);
    const outboxAfterFirst = (verifyAfterFirst.db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number }).n;
    verifyAfterFirst.close();
    expect(outboxAfterFirst).toBe(1);

    // Re-running apply is a complete no-op
    chromaCalls = [];
    const second = await runProjectMoveSessionsCommand({ planPath, apply: true, dataDirectory }, refusedWorker);
    expect(second.totals).toEqual({
      sessionsMoved: 0,
      sessionsSkipped: 3,
      observations: 0,
      summaries: 0,
      sdkSessions: 0,
    });
    expect(second.sessions.every(s => s.status === 'skipped' && s.reason === 'already moved / not found')).toBe(true);
    // A re-run may re-read Chroma to repeat a failed patch, but already-patched documents are not rewritten.
    expect(chromaCalls.filter(call => call.tool === 'chroma_update_documents')).toEqual([]);

    const verifyAfterSecond = new SessionStore(dbPath);
    const outboxAfterSecond = (verifyAfterSecond.db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number }).n;
    verifyAfterSecond.close();
    expect(outboxAfterSecond).toBe(1);
  });

  it('skips Chroma when disabled in settings and warns without rolling back when Chroma fails', async () => {
    const { dataDirectory, dbPath } = freshWorkspace();
    const store = new SessionStore(dbPath);
    seedSession(store, { memoryId: 'mem-disabled', project: 'proj-a', obsCount: 1, withSummary: true });
    seedSession(store, { memoryId: 'mem-fail', project: 'proj-a', obsCount: 1, withSummary: true });
    store.close();

    // Chroma disabled in settings
    writeFileSync(path.join(dataDirectory, 'settings.json'), JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'false' }));
    const disabledRes = await moveProjectSessions({
      from: 'proj-a',
      to: 'proj-b',
      sessionIds: ['mem-disabled'],
      dataDirectory,
      dryRun: false,
    });
    expect(disabledRes.totals.sessionsMoved).toBe(1);
    expect(disabledRes.chromaUpdates).toBe(0);
    expect(disabledRes.chromaFailed).toBe(0);
    expect(chromaCalls).toEqual([]);

    // Chroma enabled but failing after SQLite commit
    writeFileSync(path.join(dataDirectory, 'settings.json'), JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'true' }));
    chromaShouldFail = true;
    const failedRes = await moveProjectSessions({
      from: 'proj-a',
      to: 'proj-b',
      sessionIds: ['mem-fail'],
      dataDirectory,
      dryRun: false,
    });
    expect(failedRes.totals.sessionsMoved).toBe(1);
    expect(failedRes.chromaUpdates).toBe(0);
    expect(failedRes.chromaFailed).toBe(2);
    expect(formatProjectSessionMoveResult({ ...failedRes, ranIn: 'cli' })).toContain('run again to retry');

    // SQLite commit still persisted
    const verify = new SessionStore(dbPath);
    const row = verify.db.prepare('SELECT project FROM observations WHERE memory_session_id = ?').get('mem-fail') as { project: string };
    verify.close();
    expect(row.project).toBe('proj-b');

    // Running again after the failure repeats the Chroma patch for the moved rows
    chromaShouldFail = false;
    const retryRes = await moveProjectSessions({
      from: 'proj-a',
      to: 'proj-b',
      sessionIds: ['mem-fail'],
      dataDirectory,
      dryRun: false,
    });
    expect(retryRes.totals.sessionsMoved).toBe(0);
    expect(retryRes.totals.sessionsSkipped).toBe(1);
    expect(retryRes.chromaFailed).toBe(0);
    expect(retryRes.chromaUpdates).toBe(2);
  });

  it('delegates to running worker and does not fall back on timeout after accepted request', async () => {
    const { root, dataDirectory, dbPath } = freshWorkspace();
    const store = new SessionStore(dbPath);
    seedSession(store, { memoryId: 'mem-worker', project: 'proj-a', obsCount: 1, withSummary: true });
    store.close();

    const planPath = writePlan(root, 'proj-a', 'proj-b', [
      { memorySessionId: 'mem-worker', classification: 'move' },
    ]);

    // 1. Worker answers: uses worker result and writes receipt locally
    let postedPath = '';
    let postedBody: Record<string, unknown> = {};
    const okWorker = (async (endpoint: string, init?: { body?: string }) => {
      postedPath = endpoint;
      postedBody = JSON.parse(init?.body ?? '{}');
      return new Response(
        JSON.stringify({
          from: 'proj-a',
          to: 'proj-b',
          dryRun: false,
          sessions: [
            { memorySessionId: 'mem-worker', status: 'moved', observations: 1, summaries: 1, sdkSessions: 1, rev: '1' },
          ],
          totals: { sessionsMoved: 1, sessionsSkipped: 0, observations: 1, summaries: 1, sdkSessions: 1 },
          chromaUpdates: 2,
          chromaFailed: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof import('../../../src/shared/worker-utils.js').workerHttpRequest;

    const workerResult = await runProjectMoveSessionsCommand({ planPath, apply: true, dataDirectory }, okWorker);
    expect(postedPath).toBe('/api/projects/move-sessions');
    expect(postedBody).toEqual({ from: 'proj-a', to: 'proj-b', sessionIds: ['mem-worker'], dryRun: false });
    expect(workerResult.ranIn).toBe('worker');
    expect(workerResult.receiptPath).toBeDefined();
    expect(existsSync(workerResult.receiptPath!)).toBe(true);

    // 2. Worker times out: MUST throw and MUST NOT fall back to running locally
    const timeoutWorker = (async () => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    }) as unknown as typeof import('../../../src/shared/worker-utils.js').workerHttpRequest;

    await expect(
      runProjectMoveSessionsCommand({ planPath, apply: true, dataDirectory }, timeoutWorker)
    ).rejects.toThrow('timeout');

    // Verify local DB was NOT touched by fallback
    const verify = new SessionStore(dbPath);
    const row = verify.db.prepare('SELECT project FROM observations WHERE memory_session_id = ?').get('mem-worker') as { project: string };
    verify.close();
    expect(row.project).toBe('proj-a');
  });

  it('moves the search entries of a moved session\'s prompts to the new project', async () => {
    const { dataDirectory, dbPath } = freshWorkspace();
    const store = new SessionStore(dbPath);
    const moved = seedSession(store, { memoryId: 'mem-prompts', project: 'proj-a', obsCount: 1, withSummary: true });
    store.saveUserPrompt('content-mem-prompts', 2, 'a later request in the moved session', moved.sessionDbId);
    const kept = seedSession(store, { memoryId: 'mem-prompts-stay', project: 'proj-a', obsCount: 1, withSummary: true });
    store.saveUserPrompt('content-mem-prompts-stay', 2, 'a request that stays', kept.sessionDbId);
    const promptRows = store.db.prepare(
      `SELECT up.id, s.memory_session_id AS mem FROM user_prompts up
         JOIN sdk_sessions s ON s.content_session_id = up.content_session_id`
    ).all() as Array<{ id: number; mem: string }>;
    store.close();
    for (const row of promptRows) {
      chromaDocs.set(`prompt_${row.id}`, { sqlite_id: row.id, doc_type: 'user_prompt', project: 'proj-a' });
    }
    expect(promptRows.some(row => row.mem === 'mem-prompts')).toBe(true);

    const res = await moveProjectSessions({ from: 'proj-a', to: 'proj-b', sessionIds: ['mem-prompts'], dataDirectory, dryRun: false });
    expect(res.chromaFailed).toBe(0);
    for (const row of promptRows) {
      expect(chromaDocs.get(`prompt_${row.id}`)?.project).toBe(row.mem === 'mem-prompts' ? 'proj-b' : 'proj-a');
    }
  });

  it('parses CLI args strictly', () => {
    expect(parseProjectMoveApplyArgs(['--plan', 'p.json'])).toEqual({ planPath: 'p.json', apply: false });
    expect(parseProjectMoveApplyArgs(['--plan', 'p.json', '--apply'])).toEqual({ planPath: 'p.json', apply: true });
    expect(() => parseProjectMoveApplyArgs([])).toThrow('Usage:');
    expect(() => parseProjectMoveApplyArgs(['--plan', 'p.json', '--bogus'])).toThrow();
  });
});
