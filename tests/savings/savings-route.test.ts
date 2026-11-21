import { afterEach, describe, expect, it } from 'bun:test';
import type { Request, Response } from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SavingsRoutes } from '../../src/services/worker/http/routes/SavingsRoutes.js';

let store: SessionStore | null = null;
afterEach(() => {
  store?.close();
  store = null;
});

function call(query: Record<string, string>) {
  let handler: ((req: Request, res: Response) => void) | undefined;
  new SavingsRoutes({ getSessionStore: () => store } as never).setupRoutes({
    get: (_path: string, fn: (req: Request, res: Response) => void) => { handler = fn; },
  } as never);
  let status = 200;
  let payload: any;
  const res = {
    status(code: number) { status = code; return res; },
    json(value: unknown) { payload = value; return res; },
  } as unknown as Response;
  handler!({ query, path: '/api/savings' } as unknown as Request, res);
  return { status, payload };
}

function seed(project: string, sessionKey: string, tokens: number): void {
  const open = store!;
  const sessionId = open.createSDKSession(`content-${sessionKey}`, project, 'prompt');
  open.ensureMemorySessionIdRegistered(sessionId, `memory-${sessionKey}`);
  open.setSessionObservedMetadata(sessionId, 'claude-sonnet-4-5');
  open.storeObservation(`memory-${sessionKey}`, project, {
    type: 'discovery', title: 'Found the retry bug', subtitle: null, facts: [], narrative: 'The retry loop ignores the backoff.', concepts: [], files_read: [], files_modified: [],
  }, 1, tokens, Date.now());
}

describe('GET /api/savings', () => {
  it('reports saved tokens and dollars per project and per day, and can be limited to one project', () => {
    store = new SessionStore(':memory:');
    seed('shop', 'a', 20_000);
    seed('docs', 'b', 5_000);

    const all = call({});
    expect(all.status).toBe(200);
    expect(all.payload.days).toBe(30);
    expect(all.payload.perProject.map((p: { label: string }) => p.label).sort()).toEqual(['docs', 'shop']);
    expect(all.payload.total.tokensSaved).toBeGreaterThan(24_000);
    expect(all.payload.total.dollarsSaved).toBeGreaterThan(0);
    expect(all.payload.isEstimate).toBe(true);
    expect(all.payload.explanation).toContain('Estimated savings assume that reading each note replaces repeating the work recorded for it.');

    const one = call({ project: 'docs', days: '7' });
    expect(one.payload.days).toBe(7);
    expect(one.payload.perProject.map((p: { label: string }) => p.label)).toEqual(['docs']);
  });

  it('refuses a days value that is not a whole number from 1 up', () => {
    store = new SessionStore(':memory:');
    expect(call({ days: '0' }).status).toBe(400);
    expect(call({ days: 'soon' }).status).toBe(400);
  });
});
