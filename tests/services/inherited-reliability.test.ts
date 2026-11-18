import { expect, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { InitPhaseTracker } from '../../src/services/server/init-phase.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getObservationsByFilePath } from '../../src/services/sqlite/observations/get.js';
import { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { SSEBroadcaster } from '../../src/services/worker/SSEBroadcaster.js';
import { ViewerRoutes } from '../../src/services/worker/http/routes/ViewerRoutes.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { parseAgentXml } from '../../src/sdk/parser.js';
import { acquireWorkerDatabaseLock } from '../../src/services/infrastructure/SnapshotService.js';

test('boot progress continues after a disconnected subscriber throws', () => {
  const tracker = new InitPhaseTracker();
  const phases: string[] = [];
  tracker.subscribeInitPhase(() => { throw new Error('connection closed'); });
  tracker.subscribeInitPhase(state => { phases.push(state.phase); });

  expect(() => tracker.setInitPhase('db_ready')).not.toThrow();
  tracker.setInitPhase('ready');
  expect(phases).toEqual(['db_ready', 'ready']);
});

test('a joining viewer receives its initial state without resetting an existing viewer', async () => {
  const broadcaster = new SSEBroadcaster();
  const routes = new ViewerRoutes(broadcaster, {
    getSessionStore: () => ({ getProjectCatalog: () => ({ projects: ['demo'], sources: ['claude-code'], projectsBySource: {} }) }),
  } as any, {
    isAnySessionProcessing: async () => true,
    getTotalActiveWork: async () => 2,
  } as any);
  let stream!: (req: Request, res: Response) => void;
  routes.setupRoutes({
    use() {},
    get(route: string, handler: typeof stream) { if (route === '/stream') stream = handler; },
  } as any);

  const response = () => {
    const frames: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      setHeader() {},
      write(frame: string) { frames.push(frame); return true; },
    }) as unknown as Response;
    return { res, frames };
  };
  const first = response();
  stream({} as Request, first.res);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(first.frames.map(frame => JSON.parse(frame.slice(6)).type)).toEqual(['connected', 'initial_load', 'processing_status']);
  const before = [...first.frames];
  const second = response();
  stream({} as Request, second.res);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(first.frames).toEqual(before);
  expect(second.frames.map(frame => JSON.parse(frame.slice(6)).type)).toEqual(['connected', 'initial_load', 'processing_status']);
  expect(JSON.parse(second.frames[2].slice(6))).toMatchObject({ isProcessing: true, queueDepth: 2 });
});

test('file lookup keeps the latest batch members when timestamps tie at the limit', () => {
  const store = new SessionStore(':memory:');
  try {
    const id = store.createSDKSession('file-tie-content', 'demo', 'prompt');
    store.updateMemorySessionId(id, 'file-tie-memory');
    const result = store.storeObservations('file-tie-memory', 'demo', [1, 2, 3].map(n => ({
      type: 'discovery', title: `Item ${n}`, subtitle: null, facts: [], narrative: null,
      concepts: [], files_read: ['src/file.ts'], files_modified: [],
    })), null, 0, 0, 1_700_000_000_000);
    const rows = getObservationsByFilePath(store.db, 'src/file.ts', { limit: 2 });
    expect(rows.map(row => row.id)).toEqual([result.observationIds[2], result.observationIds[1]]);
  } finally { store.close(); }
});

test('closing a session store invalidates outstanding prepared statements immediately', () => {
  const store = new SessionStore(':memory:');
  const statement = store.db.prepare('SELECT 42 AS answer');
  expect(statement.get()).toEqual({ answer: 42 });
  store.close();
  expect(() => statement.get()).toThrow();
  store.close();
});

test('observation tags permit whitespace before their closing angle bracket', () => {
  ModeManager.getInstance().loadMode('code');
  for (const gap of [' ', '\t', '\n']) {
    const result = parseAgentXml(`<observation${gap}><type>discovery</type><title>Valid observation</title></observation${gap}>`);
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.observations[0].title).toBe('Valid observation');
  }
});

test('database initialization retries busy schema work and closes the failed connection', async () => {
  const prototype = SessionStore.prototype as any;
  const initializeSchema = prototype.initializeSchema;
  let failedStatement: ReturnType<SessionStore['db']['prepare']> | undefined;
  let attempts = 0;
  const fault = spyOn(prototype, 'initializeSchema').mockImplementation(function(this: SessionStore) {
    if (++attempts === 1) {
      failedStatement = this.db.prepare('SELECT 1');
      throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY_RECOVERY' });
    }
    return initializeSchema.call(this);
  });
  const manager = new DatabaseManager();
  try {
    await manager.initialize();
    expect(manager.getSessionStore().createSDKSession('retry-content', 'retry-project', 'prompt')).toBeGreaterThan(0);
    expect(attempts).toBe(2);
    expect(() => failedStatement!.get()).toThrow();
  } finally {
    fault.mockRestore();
    await manager.close();
  }
});

test('database initialization stops retrying persistent busy errors and releases its lock', async () => {
  let attempts = 0;
  const fault = spyOn(SessionStore.prototype as any, 'initializeSchema').mockImplementation(() => {
    attempts++;
    throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
  });
  const manager = new DatabaseManager();
  try {
    await expect(manager.initialize()).rejects.toThrow('database is locked');
    expect(attempts).toBe(4);
    expect(() => manager.getConnection()).toThrow('Database not initialized');
    const release = acquireWorkerDatabaseLock();
    release();
  } finally {
    fault.mockRestore();
    await manager.close();
  }
}, 15_000);

test('database initialization propagates non-busy errors without retrying', async () => {
  let attempts = 0;
  const fault = spyOn(SessionStore.prototype as any, 'initializeSchema').mockImplementation(() => {
    attempts++;
    throw Object.assign(new Error('database is corrupt'), { code: 'SQLITE_CORRUPT' });
  });
  const manager = new DatabaseManager();
  try {
    await expect(manager.initialize()).rejects.toThrow('database is corrupt');
    expect(attempts).toBe(1);
    const release = acquireWorkerDatabaseLock();
    release();
  } finally {
    fault.mockRestore();
    await manager.close();
  }
});
