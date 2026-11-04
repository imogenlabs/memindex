import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createCliFixture } from './data-cli-fixture.js';

let fixture: ReturnType<typeof createCliFixture>;
let server: ReturnType<typeof Bun.serve>;
let seen: Array<{ method: string; path: string; body: unknown; secret: string | null }>;
let reply: { status: number; body: unknown };

beforeEach(() => {
  seen = [];
  reply = { status: 200, body: { success: true, created: true, removed: 1, pin: { why: null } } };
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      const text = await request.text();
      seen.push({ method: request.method, path: url.pathname + url.search, body: text ? JSON.parse(text) : null, secret: request.headers.get('x-memindex-secret') });
      return Response.json(reply.body, { status: reply.status });
    },
  });
  fixture = createCliFixture();
});

afterEach(() => {
  server.stop(true);
  fixture.dispose();
});

const run = (args: string[]) => fixture.run(args, { MEMINDEX_WORKER_PORT: String(server.port) });

describe('CLI pin', () => {
  it('pins for the whole project outside git, with the reason, sending the install secret', async () => {
    reply.body = { success: true, created: true, pin: { why: 'Rounding bugs in v1' } };
    const result = await run(['pin', '#411', '--why', 'Rounding bugs   in v1']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Pinned #411 for the whole project. Why: Rounding bugs in v1');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/api/pins', body: { observationId: 411, branch: null, why: 'Rounding bugs in v1' } });
    expect(seen[0].secret).toBeTruthy();
  });

  it('pins to a named branch', async () => {
    const result = await run(['pin', '7', '--branch', 'feature/payment']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Pinned #7 on branch feature/payment.');
    expect(seen[0].body).toEqual({ observationId: 7, branch: 'feature/payment' });
  });

  it('refuses a missing id, both scopes at once, and a long reason, before calling the worker', async () => {
    expect((await run(['pin'])).code).toBe(1);
    const both = await run(['pin', '7', '--branch', 'a', '--project-wide']);
    expect(both.code).toBe(1);
    expect(both.stderr).toContain('--branch or --project-wide');
    const long = await run(['pin', '7', '--why', 'x'.repeat(201)]);
    expect(long.code).toBe(1);
    expect(long.stderr).toContain('limit is 200');
    expect(seen).toHaveLength(0);
  });

  it('shows what the worker refused', async () => {
    reply = { status: 404, body: { error: 'No note with id 99.' } };
    const result = await run(['pin', '99']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Could not pin #99: No note with id 99.');
  });
});

describe('CLI unpin', () => {
  it('removes every pin on a note, or only one branch\'s', async () => {
    const all = await run(['unpin', '411']);
    expect(all.stdout).toContain('Unpinned #411.');
    const one = await run(['unpin', '411', '--branch', 'feature/payment']);
    expect(one.code).toBe(0);
    expect(seen.map(call => `${call.method} ${call.path}`)).toEqual(['DELETE /api/pins/411', 'DELETE /api/pins/411?branch=feature%2Fpayment']);
  });

  it('says so when there was nothing to remove', async () => {
    reply.body = { success: true, removed: 0 };
    expect((await run(['unpin', '5'])).stdout).toContain('#5 had no matching pin.');
  });
});
