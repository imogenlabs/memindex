// SPDX-License-Identifier: Apache-2.0
//
// The server extension point: an extension's table, routes (before and after
// the body parser) and background work all take part in a real server, and a
// module named in MEMINDEX_SERVER_EXTENSIONS is loaded.

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { ServerService } from '../../src/server/runtime/ServerService.js';
import { DisabledServerGenerationWorkerManager, DisabledServerQueueManager } from '../../src/server/runtime/types.js';
import { bootstrapServerPostgresSchema } from '../../src/storage/postgres/index.js';
import { loadServerExtensions, type ServerExtension } from '../../src/server/extensions.js';
import { logger } from '../../src/utils/logger.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../sdk/pg-isolation.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('loadServerExtensions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memindex-ext-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('loads a default export, an object or a factory, and nothing when unset', async () => {
    const a = join(dir, 'a.mjs');
    const b = join(dir, 'b.mjs');
    writeFileSync(a, "export default { name: 'a' };\n");
    writeFileSync(b, "export const extension = () => ({ name: 'b' });\n");
    expect(await loadServerExtensions({})).toEqual([]);
    const loaded = await loadServerExtensions({ MEMINDEX_SERVER_EXTENSIONS: `${a}, ${b}` });
    expect(loaded.map(e => e.name)).toEqual(['a', 'b']);
  });

  it('refuses a relative path, a missing module and a module with no extension', async () => {
    const bad = join(dir, 'bad.mjs');
    writeFileSync(bad, 'export default 42;\n');
    await expect(loadServerExtensions({ MEMINDEX_SERVER_EXTENSIONS: 'relative.mjs' })).rejects.toThrow('absolute');
    await expect(loadServerExtensions({ MEMINDEX_SERVER_EXTENSIONS: join(dir, 'missing.mjs') })).rejects.toThrow();
    await expect(loadServerExtensions({ MEMINDEX_SERVER_EXTENSIONS: bad })).rejects.toThrow('does not export');
  });
});

describe('extension lifecycle failures', () => {
  const graphWith = (events: string[]) => ({
    runtime: 'server-beta' as const,
    postgres: { pool: { end: async () => { events.push('pool.end'); } } as never, bootstrap: { initialized: true, schemaVersion: 1, appliedAt: '' } },
    authMode: 'api-key' as const,
    queueManager: new DisabledServerQueueManager('lifecycle test'),
    generationWorkerManager: new DisabledServerGenerationWorkerManager('lifecycle test'),
  });
  const quiet = () => (['info', 'warn', 'error', 'debug'] as const).map(l => spyOn(logger, l).mockImplementation(() => {}));

  it('a failing start hook takes back the listener and the extensions already started', async () => {
    const spies = quiet();
    const events: string[] = [];
    const service = new ServerService({
      graph: graphWith(events), port: 0, host: '127.0.0.1', persistRuntimeState: false,
      extensions: [
        { name: 'a', startBackground: () => ({ stop: () => { events.push('a.stop'); } }) },
        { name: 'b', startBackground: () => { throw new Error('background failed'); } },
      ],
    });
    await expect(service.start()).rejects.toThrow('background failed');
    expect(events).toContain('a.stop');
    expect(service.listRoutes()).toEqual([]);
    spies.forEach(s => s.mockRestore());
  });

  it('an extension that fails to stop does not keep the others or the pool open', async () => {
    const spies = quiet();
    const events: string[] = [];
    const service = new ServerService({
      graph: graphWith(events), port: 0, host: '127.0.0.1', persistRuntimeState: false,
      extensions: [
        { name: 'a', startBackground: () => ({ stop: () => { events.push('a.stop'); throw new Error('no'); } }) },
        { name: 'b', startBackground: () => ({ stop: () => { events.push('b.stop'); } }) },
      ],
    });
    await service.start();
    await service.stop();
    expect(events).toEqual(['a.stop', 'b.stop', 'pool.end']);
    spies.forEach(s => s.mockRestore());
  });
});

describe.skipIf(!DATABASE_URL)('server extension in a running server', () => {
  let schema: string;
  let pool: ReturnType<typeof poolForSchema>;
  let servicePool: ReturnType<typeof poolForSchema>;
  let service: ServerService;
  let base: string;
  const events: string[] = [];
  const spies: ReturnType<typeof spyOn>[] = [];

  const extension: ServerExtension = {
    name: 'test-extension',
    async migrate({ pool: p }) {
      events.push('migrate');
      await p.query('CREATE TABLE IF NOT EXISTS ext_notes (id TEXT PRIMARY KEY)');
    },
    preBodyParserRoutes: ({ env }) => [{
      setupRoutes(app) {
        app.post('/ext/raw', express.raw({ type: () => true }), (req, res) => {
          res.json({ bytes: (req.body as Buffer).length, env: env.EXT_TEST_VALUE });
        });
      },
    }],
    routes: ({ pool: p }) => [{
      setupRoutes(app) {
        app.post('/ext/note', async (req, res) => {
          await p.query('INSERT INTO ext_notes (id) VALUES ($1)', [String((req.body as { id: string }).id)]);
          res.json({ ok: true });
        });
      },
    }],
    startBackground() {
      events.push('start');
      return { stop: () => { events.push('stop'); } };
    },
  };

  beforeAll(async () => {
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      spies.push(spyOn(logger, level).mockImplementation(() => {}));
    }
    schema = await createIsolatedSchema(DATABASE_URL!, 'ext');
    pool = poolForSchema(DATABASE_URL!, schema);
    servicePool = poolForSchema(DATABASE_URL!, schema);
    await bootstrapServerPostgresSchema(pool);
    service = new ServerService({
      graph: {
        runtime: 'server-beta',
        postgres: { pool: servicePool as never, bootstrap: { initialized: true, schemaVersion: 1, appliedAt: new Date().toISOString() } },
        authMode: 'api-key',
        queueManager: new DisabledServerQueueManager('extension test'),
        generationWorkerManager: new DisabledServerGenerationWorkerManager('extension test'),
      },
      port: 0,
      host: '127.0.0.1',
      persistRuntimeState: false,
      extensions: [extension],
      env: { EXT_TEST_VALUE: 'from-env' },
    });
    await service.start();
    base = `http://127.0.0.1:${service.getRuntimeState().port}`;
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await dropSchema(DATABASE_URL!, schema);
    spies.forEach(s => s.mockRestore());
  });

  it('runs migrate before listening, lists its routes and starts background work', async () => {
    expect(events).toEqual(['migrate', 'start']);
    const have = service.listRoutes().map(r => `${r.method} ${r.path}`);
    expect(have).toContain('POST /ext/raw');
    expect(have).toContain('POST /ext/note');
  });

  it('serves a pre-body-parser route the raw bytes and the injected env', async () => {
    const res = await fetch(`${base}/ext/raw`, { method: 'POST', body: '{ "a": 1 }' });
    expect(await res.json()).toEqual({ bytes: 10, env: 'from-env' });
  });

  it('serves a route that uses the pool and the table it migrated', async () => {
    const res = await fetch(`${base}/ext/note`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'n1' }),
    });
    expect(res.status).toBe(200);
    expect((await pool.query('SELECT id FROM ext_notes')).rows).toEqual([{ id: 'n1' }]);
  });

  it('stops background work on stop', async () => {
    await service.stop(); // also ends the service's own pool
    expect(events).toContain('stop');
  });
});
