import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import * as fs from 'fs';
import { join, resolve } from 'path';
import * as pathsModule from '../../../../src/shared/paths.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { ChromaMcpManager } from '../../../../src/services/sync/ChromaMcpManager.js';
import { ChromaRoutes } from '../../../../src/services/worker/http/routes/ChromaRoutes.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';

let root: string;
let store: SessionStore;
let server: Server;
let endpoint: string;
let spies: ReturnType<typeof spyOn>[];
let previousChromaEnabled: string | undefined;

beforeEach(async () => {
  spies = [];
  previousChromaEnabled = process.env.MEMINDEX_CHROMA_ENABLED;
  root = fs.mkdtempSync(join(process.cwd(), '.tmp-status-routes-'));
  store = new SessionStore(join(root, 'memory.db'));
  fs.writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.2.3-route-fixture' }));
  spies.push(spyOn(pathsModule, 'getPackageRoot').mockReturnValue(root));
  spies.push(spyOn(pathsModule.paths, 'database').mockReturnValue(join(root, 'memory.db')));
  const app = express();
  new ChromaRoutes().setupRoutes(app);
  new DataRoutes({} as any, { getSessionStore: () => store } as any,
    { getActiveSessionCount: () => 2 } as any, { getClientCount: () => 3 } as any,
    {} as any, Date.now() - 10_000).setupRoutes(app);
  new SearchRoutes({} as any).setupRoutes(app);
  server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  for (const spy of spies.reverse()) spy.mockRestore();
  store?.close();
  if (root) removeTree(root, process.cwd());
  if (previousChromaEnabled === undefined) delete process.env.MEMINDEX_CHROMA_ENABLED;
  else process.env.MEMINDEX_CHROMA_ENABLED = previousChromaEnabled;
});

describe('GET /api/chroma/status', () => {
  it('reports disabled without contacting Chroma', async () => {
    process.env.MEMINDEX_CHROMA_ENABLED = 'false';
    const instance = spyOn(ChromaMcpManager, 'getInstance');
    spies.push(instance);
    const response = await fetch(`${endpoint}/api/chroma/status?deep=1`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'disabled', connected: false, timestamp: expect.any(String),
      details: 'Chroma is disabled via MEMINDEX_CHROMA_ENABLED=false', deep: true,
    });
    expect(instance).not.toHaveBeenCalled();
  });

  it('runs a health check and only runs semantic search when deep probing is requested', async () => {
    process.env.MEMINDEX_CHROMA_ENABLED = 'true';
    const isHealthy = mock(async () => true);
    const probe = { ok: false, stage: 'query', message: 'fixture query failure' };
    const probeSemanticSearch = mock(async () => probe);
    spies.push(spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({ isHealthy, probeSemanticSearch, usesBuiltInSearch: () => false } as any));
    const shallow = await fetch(`${endpoint}/api/chroma/status`);
    expect(shallow.status).toBe(200);
    expect(await shallow.json()).toEqual({
      status: 'healthy', connected: true, timestamp: expect.any(String),
      details: 'chroma-mcp is responding to tool calls', deep: false,
    });
    expect(isHealthy).toHaveBeenCalledTimes(1);
    expect(probeSemanticSearch).not.toHaveBeenCalled();
    const deep = await fetch(`${endpoint}/api/chroma/status?deep=1`);
    expect(deep.status).toBe(200);
    expect(await deep.json()).toEqual({
      status: 'unhealthy', connected: true, timestamp: expect.any(String),
      details: "chroma-mcp deep probe failed at stage 'query'", deep: true, probe,
    });
    expect(isHealthy).toHaveBeenCalledTimes(2);
    expect(probeSemanticSearch).toHaveBeenCalledTimes(1);
  });

  it('names the built-in search when that is what answers', async () => {
    process.env.MEMINDEX_CHROMA_ENABLED = 'true';
    spies.push(spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
      isHealthy: async () => true, probeSemanticSearch: async () => ({ ok: true, stage: 'done' }), usesBuiltInSearch: () => true,
    } as any));
    const shallow = await fetch(`${endpoint}/api/chroma/status`);
    expect((await shallow.json() as any).details).toBe('built-in search is responding to tool calls');
    const deep = await fetch(`${endpoint}/api/chroma/status?deep=1`);
    expect((await deep.json() as any).details).toBe('built-in search round-trip succeeded');
  });
});

describe('GET /api/stats', () => {
  it('reads current database counts and runtime state without changing stored observations', async () => {
    const first = await fetch(`${endpoint}/api/stats`);
    expect(first.status).toBe(200);
    expect((await first.json() as any).database).toMatchObject({ observations: 0, sessions: 0, summaries: 0, firstObservationAt: null });
    const id = store.createSDKSession('stats-content', 'stats-project', 'remember something');
    store.updateMemorySessionId(id, 'stats-memory');
    const timestamp = Date.parse('2026-01-02T03:04:05.000Z');
    store.storeObservation('stats-memory', 'stats-project', {
      type: 'discovery', title: 'Stored route fixture', subtitle: null, narrative: 'A real database row',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, timestamp);
    const before = store.db.query('SELECT * FROM observations').all();
    const response = await fetch(`${endpoint}/api/stats`);
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.worker).toMatchObject({ version: '1.2.3-route-fixture', activeSessions: 2, sseClients: 3 });
    expect(body.worker.uptime).toBeGreaterThanOrEqual(10);
    expect(body.worker.port).toBeGreaterThan(0);
    expect(body.database).toEqual({
      path: join(root, 'memory.db'), size: fs.statSync(join(root, 'memory.db')).size,
      observations: 1, sessions: 1, summaries: 0, firstObservationAt: '2026-01-02T03:04:05.000Z',
    });
    expect(store.db.query('SELECT * FROM observations').all()).toEqual(before);
  });
});

describe('GET /api/onboarding/explainer', () => {
  it('serves the real explainer as markdown and caches its first read', async () => {
    const source = fs.readFileSync(resolve(import.meta.dir, '../../../../src/services/worker/onboarding-explainer.md'), 'utf8');
    const expectedPath = resolve(import.meta.dir, '../../../../src/services/worker/http/skills/how-it-works/onboarding-explainer.md');
    const read = fs.readFileSync;
    const reader = spyOn(fs, 'readFileSync').mockImplementation(((file: any, ...args: any[]) =>
      String(file) === expectedPath ? source : (read as any)(file, ...args)) as any);
    spies.push(reader);
    const response = await fetch(`${endpoint}/api/onboarding/explainer`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/markdown');
    expect(await response.text()).toBe(source);
    const assetReads = () => reader.mock.calls.filter(call => String(call[0]) === expectedPath).length;
    expect(assetReads()).toBe(1);
    const again = await fetch(`${endpoint}/api/onboarding/explainer`);
    expect(again.status).toBe(200);
    expect(await again.text()).toBe(source);
    expect(assetReads()).toBe(1);
  });
});
