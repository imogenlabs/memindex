import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { CorpusRoutes } from '../../../../src/services/worker/http/routes/CorpusRoutes.js';
import { AppError } from '../../../../src/services/server/ErrorHandler.js';

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const corpus = (name: string) => ({ name, description: '', filter: {}, stats: { observation_count: 1 }, observations: [] });

class Reply extends EventEmitter {
  statusCode = 200;
  headersSent = false;
  ended = false;
  chunks: string[] = [];
  bodies: any[] = [];
  status(code: number) { this.statusCode = code; return this; }
  setHeader() {}
  write(chunk: string) { this.headersSent = true; this.chunks.push(chunk); return true; }
  json(body: unknown) { this.headersSent = true; this.bodies.push(body); this.ended = true; return this; }
  end() { this.ended = true; return this; }
  events() {
    return this.chunks.filter(chunk => chunk.startsWith('event: ')).map(chunk => {
      const [event, data] = chunk.split('\n');
      return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
    });
  }
}

function request(name: string, sse = false, body: any = { question: 'Question?' }): Request {
  return { path: `/api/corpus/${name}/query`, params: { name }, body, query: {},
    headers: sse ? { accept: 'text/event-stream' } : {}, socket: new EventEmitter() } as unknown as Request;
}

function handlers(store: any, builder: any, agent: any) {
  const routes = new CorpusRoutes(store, builder, agent, { sseHeartbeatIntervalMs: 10, requestDeadlineMs: 45 } as any);
  const registered = new Map<string, (req: Request, res: Response) => void>();
  const register = (method: string) => (path: string, ...handlers: any[]) => registered.set(`${method} ${path}`, handlers.at(-1));
  routes.setupRoutes({ get: register('get'), post: register('post'), delete: register('delete') } as any);
  return (method: string, path: string, req: Request) => {
    const reply = new Reply();
    registered.get(`${method} ${path}`)!(req, reply as unknown as Response);
    return reply;
  };
}

async function waitForEnd(reply: Reply): Promise<void> {
  for (let i = 0; i < 60 && !reply.ended; i++) await pause(5);
  expect(reply.ended).toBe(true);
}

describe('corpus request deadline', () => {
  for (const sse of [false, true]) {
    it(`returns a timeout over ${sse ? 'SSE' : 'JSON'} while keeping unsettled work locked`, async () => {
      const name = `deadline-${sse}`;
      let finish!: () => void;
      let signal: AbortSignal | undefined;
      const invoke = handlers({ read: () => corpus(name), list: () => [] }, {}, {
        query: (_corpus: any, _question: string, options: any) => {
          signal = options.abortController.signal;
          return new Promise(resolve => { finish = () => resolve({ answer: 'late', session_id: 'late' }); });
        },
      });
      const reply = invoke('post', '/api/corpus/:name/query', request(name, sse));
      try {
        await waitForEnd(reply);
        expect(signal?.aborted).toBe(true);
        if (sse) {
          expect(reply.events()).toEqual([{ event: 'error', data: expect.objectContaining({ status: 504, code: 'CORPUS_REQUEST_TIMEOUT' }) }]);
          expect(reply.chunks.filter(chunk => chunk === ': ping\n\n').length).toBeGreaterThan(1);
        } else {
          expect(reply.statusCode).toBe(504);
          expect(reply.bodies).toEqual([expect.objectContaining({ code: 'CORPUS_REQUEST_TIMEOUT' })]);
        }
        const chunksAtEnd = reply.chunks.length;
        await pause(30);
        expect(reply.chunks.length).toBe(chunksAtEnd);
        const busy = invoke('post', '/api/corpus/:name/query', request(name));
        expect(busy.statusCode).toBe(409);
        expect(busy.bodies[0].code).toBe('CORPUS_BUSY');
      } finally { finish(); await pause(0); }
    });
  }

  it('keeps delete and rebuild behind a timed-out build until its late write settles', async () => {
    const name = 'deadline-late-build';
    const writes: string[] = [];
    let finish!: () => void;
    const invoke = handlers({ exists: () => writes.includes('write'), read: () => corpus(name), list: () => [], delete: () => { writes.push('delete'); return true; } }, {
      build: () => new Promise(resolve => { finish = () => { writes.push('write'); resolve(corpus(name)); }; }),
    }, {});
    const reply = invoke('post', '/api/corpus', request(name, false, { name }));
    try {
      await waitForEnd(reply);
      expect(reply.statusCode).toBe(504);
      const deletion = invoke('delete', '/api/corpus/:name', request(name));
      expect(deletion.statusCode).toBe(409);
      const rebuild = invoke('post', '/api/corpus/:name/rebuild', request(name));
      expect(rebuild.statusCode).toBe(409);
      expect(writes).toEqual([]);
    } finally { finish(); await pause(0); }
    const deletion = invoke('delete', '/api/corpus/:name', request(name));
    expect(deletion.bodies).toEqual([{ success: true }]);
    expect(writes).toEqual(['write', 'delete']);
  });

  it('preserves a knowledge timeout as a terminal SSE error', async () => {
    const invoke = handlers({ read: () => corpus('deadline-typed'), list: () => [] }, {}, {
      query: () => Promise.reject(new AppError('Knowledge query timed out', 504, 'KNOWLEDGE_QUERY_TIMEOUT')),
    });
    const reply = invoke('post', '/api/corpus/:name/query', request('deadline-typed', true));
    await waitForEnd(reply);
    expect(reply.events()).toEqual([{ event: 'error', data: {
      error: 'Knowledge query timed out', status: 504, code: 'KNOWLEDGE_QUERY_TIMEOUT',
    } }]);
  });
});
