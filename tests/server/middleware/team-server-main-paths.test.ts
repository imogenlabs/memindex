// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type { Server } from 'http';
import { createHash } from 'crypto';
import type { PostgresPool } from '../../../src/storage/postgres/pool.js';
import type { AuthContext } from '../../../src/server/middleware/auth.js';
import { requirePostgresPermission, verifyPostgresApiKey } from '../../../src/server/middleware/postgres-auth.js';
import { requireMonthlyQuota, requireRateLimit } from '../../../src/server/middleware/rate-limit.js';
import { meterRequests } from '../../../src/server/middleware/usage-metering.js';
import { logger } from '../../../src/utils/logger.js';

const member = {
  id: 'key-a', team_id: 'team-a', project_id: 'project-a', actor_id: 'member-a',
  role: 'member', scopes: ['memories:read', 'memories:write'], revoked_at: null, expires_at: null,
};
const authContext: AuthContext = {
  apiKeyId: 'key-a', teamId: 'team-a', projectId: 'project-a', userId: 'member-a',
  organizationId: null, role: 'member', scopes: ['memories:read'], mode: 'api-key',
};

// Stub only the database boundary: real repositories, auth guards and Express
// handlers still decide whether to admit each request and what to return.
function poolWith(query: (sql: string, values: unknown[]) => Promise<{ rows: unknown[] }>): PostgresPool {
  return { query } as unknown as PostgresPool;
}

describe('team server middleware main paths', () => {
  let server: Server | undefined;
  const spies: ReturnType<typeof spyOn>[] = [];

  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
      server = undefined;
    }
    spies.splice(0).forEach(spy => spy.mockRestore());
  });

  async function serve(handlers: RequestHandler[], context?: AuthContext): Promise<string> {
    const app = express();
    if (context) app.use((req, _res, next) => { req.authContext = context; next(); });
    app.get('/resource', ...handlers, (req, res) => res.json({ ok: true, auth: req.authContext ?? null }));
    app.use(((error, _req, res, _next) => res.status(503).json({ error: error.message })) as ErrorRequestHandler);
    server = await new Promise<Server>(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing test server address');
    return `http://127.0.0.1:${address.port}/resource`;
  }

  it('rate limits at the cap with retry headers and counts per API key', async () => {
    let hits = 0;
    const windows: Date[] = [];
    const pool = poolWith(async (_sql, values) => {
      expect(values[0]).toBe('key-a');
      windows.push(values[1] as Date);
      return { rows: [{ count: String(++hits) }] };
    });
    const url = await serve([requireRateLimit(pool, { windowSec: 60, max: 1 })], authContext);
    const allowed = await fetch(url);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('X-RateLimit-Limit')).toBe('1');
    expect(allowed.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(await allowed.json()).toMatchObject({ ok: true });
    const refused = await fetch(url);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: 'rate_limited', message: 'Rate limit exceeded (1 requests / 60s)' });
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(Number(refused.headers.get('X-RateLimit-Reset'))).toBe(windows[1].getTime() / 1000 + 60);
    expect(windows.every(start => start.getTime() % 60_000 === 0)).toBe(true);
  });

  it('skips rate and quota storage for an unauthenticated request', async () => {
    const pool = poolWith(async () => { throw new Error('must not access storage without an identity'); });
    const warnings = spyOn(logger, 'warn').mockImplementation(() => {});
    spies.push(warnings);
    const url = await serve([requireRateLimit(pool, { windowSec: 60, max: 1 }), requireMonthlyQuota(pool, { kind: 'request', cap: 1 })]);
    expect((await fetch(url)).status).toBe(200);
    expect(warnings).not.toHaveBeenCalled();
  });

  it.each(['rate', 'quota'])('fails open when %s storage rejects', async kind => {
    const pool = poolWith(async () => { throw new Error('database unavailable'); });
    const warning = spyOn(logger, 'warn').mockImplementation(() => {});
    spies.push(warning);
    const handler = kind === 'rate' ? requireRateLimit(pool, { windowSec: 60, max: 1 }) : requireMonthlyQuota(pool, { kind: 'request', cap: 1 });
    const url = await serve([handler], authContext);
    expect((await fetch(url)).status).toBe(200);
    expect(warning).toHaveBeenCalledWith('HTTP', expect.stringContaining('fail open'), { error: 'database unavailable' });
  });

  it.each([4, 5])('checks monthly team usage %s against the cap', async used => {
    const pool = poolWith(async (_sql, values) => {
      expect(values.slice(0, 2)).toEqual(['team-a', 'request']);
      const since = values[2] as Date;
      expect(since.getUTCDate()).toBe(1);
      expect(since.getUTCHours()).toBe(0);
      return { rows: [{ total: String(used) }] };
    });
    const url = await serve([requireMonthlyQuota(pool, { kind: 'request', cap: 5 })], authContext);
    const response = await fetch(url);
    expect(response.status).toBe(used < 5 ? 200 : 402);
    expect(await response.json()).toMatchObject(used < 5 ? { ok: true } : { error: 'quota_exceeded', used: 5, cap: 5 });
  });

  it('meters a request without waiting for its storage write', async () => {
    let finishWrite!: (value: { rows: unknown[] }) => void;
    let values: unknown[] = [];
    const pool = poolWith((_sql, input) => {
      values = input;
      return new Promise(resolve => { finishWrite = resolve; });
    });
    const url = await serve([meterRequests(pool)], authContext);
    try {
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(values.slice(1, 5)).toEqual(['team-a', 'project-a', 'request', 1]);
      expect(JSON.parse(values[5] as string)).toEqual({ method: 'GET', path: '/resource', apiKeyId: 'key-a' });
    } finally {
      finishWrite({ rows: [] });
    }
  });

  it('logs a rejected usage write while still serving the request', async () => {
    const warning = spyOn(logger, 'warn').mockImplementation(() => {});
    spies.push(warning);
    const pool = poolWith(async () => { throw new Error('metering unavailable'); });
    const url = await serve([meterRequests(pool)], { ...authContext, projectId: null, apiKeyId: null });
    expect((await fetch(url)).status).toBe(200);
    expect(warning).toHaveBeenCalledWith('HTTP', 'usage metering record failed', { error: 'metering unavailable' });
  });

  it('does not meter requests without a team', async () => {
    let writes = 0;
    const pool = poolWith(async () => { writes++; return { rows: [] }; });
    const url = await serve([meterRequests(pool)]);
    expect((await fetch(url)).status).toBe(200);
    expect(writes).toBe(0);
  });

  it('authenticates the bearer key before a fallback header and propagates its identity', async () => {
    const pool = poolWith(async (sql, values) => {
      if (sql.includes('SELECT')) {
        expect(values).toEqual([createHash('sha256').update('bearer-key').digest('hex')]);
        return { rows: [member] };
      }
      expect(values).toEqual(['key-a']);
      return { rows: [] };
    });
    const guard = requirePostgresPermission(pool, 'memory.read', { authMode: 'api-key' });
    expect(guard.permission).toBe('memory.read');
    const url = await serve([guard]);
    const response = await fetch(url, { headers: { Authorization: 'Bearer bearer-key', 'X-Api-Key': 'fallback-key' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, auth: { ...authContext, scopes: member.scopes } });
  });

  it('accepts the X-Api-Key fallback and wildcard scopes', async () => {
    const pool = poolWith(async sql => ({ rows: sql.includes('SELECT') ? [{ ...member, scopes: ['*'] }] : [] }));
    const url = await serve([requirePostgresPermission(pool, 'memory.write', { authMode: 'api-key' })]);
    const response = await fetch(url, { headers: { 'X-Api-Key': 'fallback-key' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ auth: { scopes: ['*'] } });
  });

  it.each([
    ['missing key', {}, undefined, 401, 'Unauthorized'],
    ['unknown key', { Authorization: 'Bearer invalid' }, undefined, 403, 'Forbidden'],
    ['read-only member', { Authorization: 'Bearer key' }, { ...member, role: 'viewer' }, 403, 'Forbidden'],
  ])('refuses %s', async (_name, headers, row, status, error) => {
    const pool = poolWith(async () => ({ rows: row ? [row] : [] }));
    const url = await serve([requirePostgresPermission(pool, 'memory.write', { authMode: 'api-key' })]);
    const response = await fetch(url, { headers });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error });
  });

  it('requires a team-wide key for membership administration', async () => {
    const pool = poolWith(async sql => ({ rows: sql.includes('SELECT') ? [{ ...member, role: 'admin' }] : [] }));
    const url = await serve([requirePostgresPermission(pool, 'member.manage', { authMode: 'api-key' })]);
    const response = await fetch(url, { headers: { Authorization: 'Bearer key' } });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Forbidden', message: 'This needs a team-wide API key, not one limited to a project' });
  });

  it('limits local-dev bypass to explicit loopback requests without proxy headers', async () => {
    let queries = 0;
    const pool = poolWith(async () => { queries++; return { rows: [] }; });
    const url = await serve([requirePostgresPermission(pool, 'memory.read', {
      authMode: 'local-dev', allowLocalDevBypass: true, localDevTeamId: 'local-team',
    })]);
    const allowed = await fetch(url);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ auth: { mode: 'local-dev', teamId: 'local-team', role: 'owner' } });
    const forwarded = await fetch(url, { headers: { 'X-Forwarded-For': '203.0.113.1' } });
    expect(forwarded.status).toBe(401);
    expect(queries).toBe(0);
  });

  it('passes database auth failures through Express error handling', async () => {
    const warning = spyOn(logger, 'warn').mockImplementation(() => {});
    spies.push(warning);
    const pool = poolWith(async () => { throw new Error('auth database unavailable'); });
    const url = await serve([requirePostgresPermission(pool, 'memory.read', { authMode: 'api-key' })]);
    const response = await fetch(url, { headers: { Authorization: 'Bearer key' } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'auth database unavailable' });
  });

  it.each([
    { ...member, revoked_at: new Date() },
    { ...member, expires_at: new Date(0) },
    { ...member, role: 'unrecognized' },
    { ...member, scopes: null },
    { ...member, scopes: ['memories:write', 42] },
  ])('rejects revoked, expired, unknown-role or insufficient-scope keys', async row => {
    const pool = poolWith(async () => ({ rows: [row] }));
    expect(await verifyPostgresApiKey(pool, 'key', ['memories:read'])).toBeNull();
  });

  it('keeps a valid key usable if updating its last-used stamp fails', async () => {
    const debug = spyOn(logger, 'debug').mockImplementation(() => {});
    spies.push(debug);
    const pool = poolWith(async sql => {
      if (sql.includes('SELECT')) return { rows: [member] };
      throw new Error('stamp unavailable');
    });
    expect(await verifyPostgresApiKey(pool, 'key', [])).toMatchObject({ apiKeyId: 'key-a', role: 'member' });
    // recordKeyUse deliberately schedules its write on the microtask queue.
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(debug).toHaveBeenCalledWith('HTTP', 'could not record API key use', { apiKeyId: 'key-a' }, expect.any(Error));
  });
});
