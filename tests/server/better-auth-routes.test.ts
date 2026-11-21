// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import type { Server } from 'node:http';
import { readFileSync } from 'fs';
import { BetterAuthRoutes } from '../../src/server/auth/BetterAuthRoutes.js';

describe('local auth schema initialization', () => {
  let db: Database;
  let server: Server | undefined;
  let baseUrl: string;
  let previousUrl: string | undefined;
  let previousSecret: string | undefined;

  beforeEach(() => {
    previousUrl = process.env.BETTER_AUTH_URL;
    previousSecret = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = 'local-auth-test-secret-with-at-least-thirty-two-characters';
    db = new Database(':memory:');
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
    db.close();
    if (previousUrl === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = previousSecret;
  });

  async function start() {
    const app = express();
    new BetterAuthRoutes(() => db).setupRoutes(app);
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    });
    await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    const address = server!.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    baseUrl = `http://127.0.0.1:${address.port}`;
    process.env.BETTER_AUTH_URL = baseUrl;
  }

  function tables() {
    return (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(row => row.name);
  }

  it('creates all local auth tables before the first response', async () => {
    await start();
    expect(tables()).not.toContain('user');
    const response = await fetch(`${baseUrl}/api/auth/ok`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    for (const name of ['user', 'session', 'account', 'verification', 'apikey', 'organization', 'team', 'teamMember', 'member', 'invitation']) {
      expect(tables()).toContain(name);
    }
    const session = await fetch(`${baseUrl}/api/auth/get-session`, {
      headers: { Cookie: 'better-auth.session_token=bogus-token' },
    });
    expect(session.status).toBe(200);
    expect(await session.json()).toBeNull();
  });

  it('shares first-use schema initialization between concurrent requests', async () => {
    await start();
    const responses = await Promise.all(Array.from({ length: 8 }, () => fetch(`${baseUrl}/api/auth/ok`)));
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    }
    expect(tables()).toContain('session');
  });

  it('retries initialization after a failed migration instead of caching its rejection', async () => {
    await start();
    db.exec('PRAGMA query_only = ON');
    const rejected = await fetch(`${baseUrl}/api/auth/ok`);
    expect(rejected.status).toBe(500);
    await rejected.json();
    db.exec('PRAGMA query_only = OFF');
    const retried = await fetch(`${baseUrl}/api/auth/ok`);
    expect(retried.status).toBe(200);
    await retried.json();
    expect(tables()).toContain('session');
  });

  it('preserves preexisting local auth users while adding missing auth tables', async () => {
    db.exec(`CREATE TABLE user (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      emailVerified INTEGER NOT NULL DEFAULT 0, image TEXT,
      createdAt DATE NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt DATE NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.query('INSERT INTO user (id, name, email) VALUES (?, ?, ?)').run('existing-user', 'Existing user', 'existing@example.test');
    const previousReader = db.query('SELECT id, name, email FROM user WHERE id = ?');
    await start();
    const response = await fetch(`${baseUrl}/api/auth/ok`);
    expect(response.status).toBe(200);
    await response.json();
    expect(tables()).toContain('session');
    expect(db.query('SELECT id, name, email FROM user').all()).toEqual([
      { id: 'existing-user', name: 'Existing user', email: 'existing@example.test' },
    ]);
    expect(previousReader.get('existing-user')).toEqual({
      id: 'existing-user', name: 'Existing user', email: 'existing@example.test',
    });
    db.query('INSERT INTO user (id, name, email) VALUES (?, ?, ?)').run('old-writer', 'Old writer', 'old-writer@example.test');
    expect(previousReader.get('old-writer')).toEqual({ id: 'old-writer', name: 'Old writer', email: 'old-writer@example.test' });
  });
});

it('ships the local auth packages in the plugin runtime manifest', () => {
  const root = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const plugin = JSON.parse(readFileSync(new URL('../../plugin/package.json', import.meta.url), 'utf8'));
  for (const name of ['better-auth', '@better-auth/api-key']) {
    expect(plugin.dependencies[name]).toBe(root.dependencies[name]);
  }
});
