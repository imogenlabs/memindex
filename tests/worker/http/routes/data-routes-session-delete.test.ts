import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Request, Response } from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { CloudSync } from '../../../../src/services/sync/CloudSync.js';
import { MemoryRowImporter } from '../../../../src/services/import/row-importer.js';
import { SyncApply, type SyncOp } from '../../../../src/services/sync/SyncApply.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';

function seedSession(db: Database, contentSessionId: string, memorySessionId: string, project: string, platformSource = 'claude') {
  db.prepare(`
    INSERT INTO sdk_sessions
      (content_session_id, memory_session_id, project, platform_source, started_at, started_at_epoch, status)
    VALUES (?, ?, ?, ?, '2026-07-20T00:00:00.000Z', 1752969600000, 'completed')
  `).run(contentSessionId, memorySessionId, project, platformSource);
  const sessionDbId = (db.prepare(
    `SELECT id FROM sdk_sessions WHERE content_session_id = ? AND platform_source = ?`
  ).get(contentSessionId, platformSource) as { id: number }).id;
  db.prepare(`
    INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
    VALUES (?, ?, 'discovery', 'obs', '2026-07-20T00:00:00.000Z', 1752969600000)
  `).run(memorySessionId, project);
  db.prepare(`
    INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
    VALUES (?, ?, 'req', '2026-07-20T00:00:00.000Z', 1752969600000)
  `).run(memorySessionId, project);
  db.prepare(`
    INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
    VALUES (?, ?, 1, 'prompt', '2026-07-20T00:00:00.000Z', 1752969600000)
  `).run(sessionDbId, contentSessionId);
  db.prepare(`
    INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?, 'Bash', '{"command":"cat .env"}', '2026-07-20T00:00:00.000Z', 1752969600000)
  `).run(`tool-${contentSessionId}-${platformSource}`, contentSessionId, sessionDbId, project, platformSource);
  return sessionDbId;
}

const count = (db: Database, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('DELETE /api/sessions/:platformSource/:contentSessionId', () => {
  let db: Database;
  let tempDir: string;
  let store: SessionStore;
  let sync: CloudSync;
  let handlers: Map<string, (req: Request, res: Response) => void>;
  let broadcasts: Array<Record<string, unknown>>;
  let activeSessionIds: Set<number>;

  function setup(cloudSync: CloudSync | null) {
    broadcasts = [];
    const routes = new DataRoutes(
      {} as any,
      { getSessionStore: () => store, getCloudSync: () => cloudSync, getChromaSync: () => null } as any,
      { getSession: (sessionDbId: number) => (activeSessionIds.has(sessionDbId) ? {} : undefined) } as any,
      { broadcast: (event: Record<string, unknown>) => { broadcasts.push(event); } } as any,
      {} as any,
      Date.now(),
    );
    handlers = new Map();
    routes.setupRoutes({
      get: mock(() => {}),
      post: mock(() => {}),
      delete: mock((path: string, handler: (req: Request, res: Response) => void) => {
        handlers.set(path, handler);
      }),
    } as any);
  }

  function callDelete(platformSource: string, contentSessionId: string) {
    let status = 200;
    let body: any;
    const response = {
      status(code: number) { status = code; return this; },
      json(value: unknown) { body = value; return this; },
    } as unknown as Response;
    handlers.get('/api/sessions/:platformSource/:contentSessionId')!(
      { params: { platformSource, contentSessionId }, query: {}, path: '/api/sessions', get: () => undefined } as unknown as Request,
      response,
    );
    return { status, body };
  }

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-session-delete-'));
    db = new Database(join(tempDir, 'memory.db'));
    store = new SessionStore(db);
    activeSessionIds = new Set();
    sync = new CloudSync(db, {
      MEMINDEX_CLOUD_SYNC_TOKEN: 'test-token',
      MEMINDEX_CLOUD_SYNC_USER_ID: 'test-user',
      MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://hub.test',
      MEMINDEX_CLOUD_SYNC_DEVICE_ID: 'device-session-delete',
      MEMINDEX_CLOUD_SYNC_DEVICE_NAME: 'test',
    }, {
      settingsPath: join(tempDir, 'settings.json'),
      fetchImpl: mock(async () => new Response('{}', { status: 500 })) as typeof fetch,
    });
  });

  afterEach(() => {
    sync.stop();
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('deletes the session, tombstones every child row, drops its tool I/O and tells open tabs', () => {
    seedSession(db, 'content-del', 'memory-del', 'proj-del');
    setup(sync);

    const { status, body } = callDelete('claude', 'content-del');

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      platformSource: 'claude',
      contentSessionId: 'content-del',
      deletedCounts: { observations: 1, summaries: 1, prompts: 1, toolUses: 1 },
    });
    for (const table of ['observations', 'session_summaries', 'user_prompts', 'tool_uses', 'sdk_sessions']) {
      expect(count(db, table)).toBe(0);
    }
    const outbox = db.prepare(`SELECT kind, deleted FROM sync_content_outbox ORDER BY id`).all() as Array<{ kind: string; deleted: number }>;
    expect(outbox.map(row => row.kind).sort()).toEqual(['observation', 'prompt', 'summary']);
    expect(outbox.every(row => row.deleted === 1)).toBe(true);
    expect(broadcasts).toEqual([{ type: 'session_deleted', platformSource: 'claude', contentSessionId: 'content-del' }]);
  });

  it('keeps a deleted session deleted on replay after reopening the store', () => {
    seedSession(db, 'content-del', 'memory-del', 'proj-del');
    setup(null);
    expect(callDelete('claude', 'content-del').status).toBe(200);

    store.close();
    db = new Database(join(tempDir, 'memory.db'));
    store = new SessionStore(db);
    expect(store.createSDKSession('content-del', 'proj-del', 'replayed prompt', 'old title')).toBe(0);
    expect(count(db, 'sdk_sessions')).toBe(0);
    expect(count(db, 'sync_outbox')).toBe(0);
    expect(store.createSDKSession('content-del', 'proj-del', 'other platform', undefined, 'codex')).toBeGreaterThan(0);
  });

  it('skips deleted sessions and their imported children including stub parents', () => {
    seedSession(db, 'content-del', 'memory-del', 'proj-del');
    setup(null);
    expect(callDelete('claude', 'content-del').status).toBe(200);
    const session = {
      content_session_id: 'content-del', memory_session_id: 'memory-del', project: 'proj-del',
      user_prompt: 'old prompt', started_at: '2026-07-20T00:00:00.000Z', started_at_epoch: 1752969600000,
      completed_at: null, completed_at_epoch: null, status: 'completed',
    };
    expect(store.importSdkSession(session)).toEqual({ imported: false, id: 0 });
    for (const withSession of [true, false]) {
      const importer = new MemoryRowImporter(store, [session]);
      if (withSession) importer.importSessions([session]);
      importer.importObservations([{
        memory_session_id: 'memory-del', project: 'proj-del', type: 'discovery', title: 'replayed',
        created_at: session.started_at, created_at_epoch: session.started_at_epoch,
      }]);
      importer.importSummaries([{
        memory_session_id: 'memory-del', project: 'proj-del', request: 'replayed',
        created_at: session.started_at, created_at_epoch: session.started_at_epoch,
      }]);
      importer.importPrompts([{
        content_session_id: 'content-del', prompt_number: 2, prompt_text: 'replayed',
        created_at: session.started_at, created_at_epoch: session.started_at_epoch,
      }]);
      expect(importer.rejectedCounts()).toEqual({ sessionsRejected: 0, summariesRejected: 0, observationsRejected: 0, promptsRejected: 0 });
      expect(importer.stats.observationsSkipped).toBe(1);
      expect(importer.stats.summariesSkipped).toBe(1);
      expect(importer.stats.promptsSkipped).toBe(1);
      expect(importer.stubSessionsCreated).toBe(0);
    }
    for (const table of ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts']) expect(count(db, table)).toBe(0);
  });

  it('keeps platform identity on skipped imports and allows the other platform', () => {
    seedSession(db, 'shared-id', 'memory-codex', 'proj', 'codex');
    setup(null);
    expect(callDelete('codex', 'shared-id').status).toBe(200);
    const importer = new MemoryRowImporter(store);
    importer.importSessions([{
      content_session_id: 'shared-id', memory_session_id: 'memory-codex', project: 'proj', platform_source: 'codex',
      started_at: '2026-07-20T00:00:00.000Z', started_at_epoch: 1752969600000,
    }]);
    importer.importPrompts([{
      content_session_id: 'shared-id', prompt_number: 2, prompt_text: 'deleted codex prompt',
      created_at: '2026-07-20T00:00:00.000Z', created_at_epoch: 1752969600000,
    }]);
    expect(importer.stats.promptsSkipped).toBe(1);
    expect(count(db, 'user_prompts')).toBe(0);
    const id = store.createSDKSession('shared-id', 'proj', 'claude prompt');
    expect(id).toBeGreaterThan(0);
    expect(store.importUserPrompt({
      content_session_id: 'shared-id', session_db_id: id, prompt_number: 1, prompt_text: 'allowed',
      created_at: '2026-07-20T00:00:00.000Z', created_at_epoch: 1752969600000,
    }).imported).toBe(true);
  });

  it('retains a deleted platform context when stub and session imports repeat the same parent', () => {
    seedSession(db, 'shared-id', 'memory-codex', 'proj', 'codex');
    setup(null);
    expect(callDelete('codex', 'shared-id').status).toBe(200);
    const session = {
      content_session_id: 'shared-id', memory_session_id: 'memory-codex', project: 'proj', platform_source: 'codex',
      started_at: '2026-07-20T00:00:00.000Z', started_at_epoch: 1752969600000,
    };
    const importer = new MemoryRowImporter(store, [session]);
    importer.importSessions([session, session]);
    importer.importPrompts([{
      content_session_id: 'shared-id', prompt_number: 2, prompt_text: 'deleted codex prompt',
      created_at: '2026-07-20T00:00:00.000Z', created_at_epoch: 1752969600000,
    }]);
    expect(importer.stats.sessionsSkipped).toBe(2);
    expect(importer.stats.promptsSkipped).toBe(1);
    expect(count(db, 'user_prompts')).toBe(0);
    expect(count(db, 'sdk_sessions')).toBe(0);
  });

  it('skips platform-less prompt-only imports when the only known session identity is deleted', () => {
    seedSession(db, 'shared-id', 'memory-codex', 'proj', 'codex');
    setup(null);
    expect(callDelete('codex', 'shared-id').status).toBe(200);
    const importer = new MemoryRowImporter(store);
    importer.importPrompts([{
      content_session_id: 'shared-id', prompt_number: 2, prompt_text: 'deleted prompt without parent',
      created_at: '2026-07-20T00:00:00.000Z', created_at_epoch: 1752969600000,
    }]);
    expect(importer.stats.promptsSkipped).toBe(1);
    expect(count(db, 'user_prompts')).toBe(0);
    const id = store.createSDKSession('shared-id', 'proj', 'other platform');
    expect(store.importUserPrompt({
      content_session_id: 'shared-id', session_db_id: id, prompt_number: 1, prompt_text: 'allowed',
      created_at: '2026-07-20T00:00:00.000Z', created_at_epoch: 1752969600000,
    }).imported).toBe(true);
  });

  it('skips both sync stub paths and memory-only children after session deletion', () => {
    seedSession(db, 'content-del', 'memory-del', 'proj-del');
    setup(null);
    expect(callDelete('claude', 'content-del').status).toBe(200);
    const apply = new SyncApply(db, { deviceId: 'this-device' });
    const bodies: Array<[SyncOp['kind'], Record<string, unknown>]> = [
      ['observation', { memory_session_id: 'memory-del', type: 'discovery', title: 'replayed' }],
      ['summary', { memory_session_id: 'memory-del', request: 'replayed' }],
      ['prompt', { content_session_id: 'content-del', memory_session_id: 'memory-del', prompt_number: 2, prompt_text: 'replayed' }],
      ['prompt', { content_session_id: 'content-del', prompt_number: 3, prompt_text: 'replayed without memory id' }],
    ];
    const ops = bodies.map(([kind, body], index): SyncOp => ({
      seq: String(index + 1), kind, origin_device: 'other-device', origin_id: String(index + 1), rev: '1',
      server_ts: 1752969600000,
      body: JSON.stringify({ project: 'proj-del', created_at_epoch: 1752969600000, ...body }),
    }));
    const result = apply.applyOps(ops, { epoch: 'delete-replay' });
    expect(result).toMatchObject({ applied: 0, skippedStale: 4, quarantined: 0, cursor: '4' });
    for (const table of ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts']) expect(count(db, table)).toBe(0);
  });

  it('syncs platform-less prompts to a live parent while another platform stays deleted', () => {
    seedSession(db, 'shared-id', 'memory-codex', 'proj', 'codex');
    const liveId = seedSession(db, 'shared-id', 'memory-claude', 'proj', 'claude');
    setup(null);
    expect(callDelete('codex', 'shared-id').status).toBe(200);
    const apply = new SyncApply(db, { deviceId: 'this-device' });
    const ops = [true, false].map((withMemory, index): SyncOp => ({
      seq: String(index + 1), kind: 'prompt', origin_device: 'other-device', origin_id: String(index + 1),
      rev: '1', server_ts: 1752969600000,
      body: JSON.stringify({
        content_session_id: 'shared-id', ...(withMemory ? { memory_session_id: 'memory-claude' } : {}),
        project: 'proj', prompt_number: index + 2, prompt_text: 'allowed live prompt', created_at_epoch: 1752969600000,
      }),
    }));
    expect(apply.applyOps(ops, { epoch: 'mixed-platform' })).toMatchObject({ applied: 2, skippedStale: 0, quarantined: 0 });
    expect(db.query('SELECT session_db_id FROM user_prompts WHERE origin_device_id IS NOT NULL').all())
      .toEqual([{ session_db_id: liveId }, { session_db_id: liveId }]);
    expect(count(db, 'sdk_sessions')).toBe(1);
    expect(store.isSessionDeleted('shared-id', 'codex')).toBe(true);
  });

  it('allows recreation only after an explicit session restore', () => {
    seedSession(db, 'content-del', 'memory-del', 'proj-del');
    setup(null);
    expect(callDelete('claude', 'content-del').status).toBe(200);
    expect(store.isSessionDeleted('content-del', 'claude')).toBe(true);
    expect(store.restoreDeletedSession('content-del', 'codex')).toBe(false);
    expect(store.createSDKSession('content-del', 'proj-del', 'replay')).toBe(0);
    expect(store.restoreDeletedSession('content-del', 'claude')).toBe(true);
    expect(store.isSessionDeleted('content-del', 'claude')).toBe(false);
    expect(store.isSessionDeleted(null, undefined, 'memory-del')).toBe(false);
    expect(store.createSDKSession('content-del', 'proj-del', 'deliberate restore')).toBeGreaterThan(0);
  });

  it('identifies a session by platform and content id: the same id under another platform is untouched', () => {
    seedSession(db, 'shared-id', 'memory-claude', 'proj', 'claude');
    seedSession(db, 'shared-id', 'memory-codex', 'proj', 'codex');
    setup(null);

    const { status, body } = callDelete('codex', 'shared-id');

    expect(status).toBe(200);
    expect(body.deletedCounts).toEqual({ observations: 1, summaries: 1, prompts: 1, toolUses: 1 });
    const left = db.prepare(`SELECT platform_source FROM sdk_sessions`).all() as Array<{ platform_source: string }>;
    expect(left).toEqual([{ platform_source: 'claude' }]);
    expect(count(db, 'observations')).toBe(1);
    expect(count(db, 'tool_uses')).toBe(1);
  });

  it('refuses with 409 while the session holds rows synced from another device, deleting nothing', () => {
    seedSession(db, 'content-mixed', 'memory-mixed', 'proj-mixed');
    db.prepare(`
      INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch, origin_device_id, origin_local_id)
      VALUES ('memory-mixed', 'proj-mixed', 'discovery', 'from laptop', '2026-07-20T00:00:00.000Z', 1752969600000, 'other-device', '77')
    `).run();
    setup(sync);

    const { status, body } = callDelete('claude', 'content-mixed');

    expect(status).toBe(409);
    expect(body.remoteItemCount).toBe(1);
    // The FK cascade would have dropped the replicated row without a tombstone.
    expect(count(db, 'observations')).toBe(2);
    expect(count(db, 'sdk_sessions')).toBe(1);
    expect(count(db, 'sync_content_outbox')).toBe(0);
    expect(count(db, 'deleted_sessions')).toBe(0);
    expect(broadcasts).toEqual([]);
  });

  it('refuses with 409 while the session is still active in the worker', () => {
    const sessionDbId = seedSession(db, 'content-live', 'memory-live', 'proj-live');
    activeSessionIds.add(sessionDbId);
    setup(null);

    const { status } = callDelete('claude', 'content-live');

    expect(status).toBe(409);
    expect(count(db, 'sdk_sessions')).toBe(1);
    expect(count(db, 'observations')).toBe(1);
  });

  it('rolls back every tombstone and delete when one child fails part-way', () => {
    seedSession(db, 'content-fail', 'memory-fail', 'proj-fail');
    const realQueueDelete = sync.queueDelete.bind(sync);
    let calls = 0;
    sync.queueDelete = ((kind, originLocalId) => {
      calls++;
      if (calls === 2) throw new Error('disk full');
      return realQueueDelete(kind, originLocalId);
    }) as typeof sync.queueDelete;
    setup(sync);

    const { status } = callDelete('claude', 'content-fail');

    expect(status).toBe(500);
    for (const table of ['observations', 'session_summaries', 'user_prompts', 'tool_uses', 'sdk_sessions']) {
      expect(count(db, table)).toBe(1);
    }
    expect(count(db, 'sync_content_outbox')).toBe(0);
    expect(count(db, 'deleted_sessions')).toBe(0);
    expect(broadcasts).toEqual([]);
  });

  it('404s for an unknown session and deletes nothing', () => {
    seedSession(db, 'content-keep', 'memory-keep', 'proj-keep');
    setup(sync);
    expect(callDelete('claude', 'does-not-exist').status).toBe(404);
    expect(callDelete('codex', 'content-keep').status).toBe(404);
    expect(count(db, 'sdk_sessions')).toBe(1);
  });

  it('refuses and deletes nothing when a child row is already sync-acknowledged and cloud sync is unavailable', () => {
    seedSession(db, 'content-guard', 'memory-guard', 'proj-guard');
    const obsId = (db.prepare(`SELECT id FROM observations WHERE memory_session_id = 'memory-guard'`).get() as { id: number }).id;
    db.prepare(`
      INSERT INTO sync_entity_heads (entity_id, kind, origin_device_id, origin_local_id, entity_rev, operation_sha256, deleted, updated_at_epoch)
      VALUES ('entity-1', 'observation', 'some-other-device', ?, '1', 'sha', 0, 1752969600000)
    `).run(String(obsId));

    setup(null); // cloud sync unavailable

    const { status } = callDelete('claude', 'content-guard');

    expect(status).toBe(503);
    expect(count(db, 'observations')).toBe(1);
    expect(count(db, 'session_summaries')).toBe(1);
    expect(count(db, 'sdk_sessions')).toBe(1);
  });
});
