import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { answeringWorkerChallenge } from '../helpers/worker-identity.js';
import { forgetVerifiedWorker } from '../../src/shared/worker-auth.js';
import extension, { type PiExtensionAPI } from '../../src/integrations/pi-extension/index.js';

type Handler = Parameters<PiExtensionAPI['on']>[1];
type Failure = 401 | 429 | 503 | 'disconnect';

describe('Pi summary live handoff', () => {
  let originalFetch: typeof fetch;
  let handlers: Map<string, Handler>;
  let summaries: Array<Record<string, unknown>>;
  let failure: Failure | undefined;
  let beforeSummary: (() => Promise<void>) | undefined;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    handlers = new Map();
    summaries = [];
    failure = undefined;
    beforeSummary = undefined;
    globalThis.fetch = answeringWorkerChallenge(async (input: string | URL | Request, init?: RequestInit) => {
      const route = new URL(String(input)).pathname;
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
      if (route === '/api/sessions/native-prompt-capability') {
        return Response.json({ nativePromptId: 1 });
      }
      if (route === '/api/sessions/init') {
        return Response.json({ sessionDbId: 42, nativePromptId: body.nativePromptId, nativePromptCurrent: true });
      }
      if (route === '/api/sessions/summarize') {
        summaries.push(body);
        await beforeSummary?.();
        if (failure === 'disconnect') {
          throw new Error('socket hang up');
        }
        return new Response('{}', {
          status: failure ?? 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (route === '/api/context/inject') {
        return new Response('');
      }
      return Response.json({});
    }) as typeof fetch;
    extension({ on: (name, handler) => handlers.set(name, handler), registerTool: () => {} });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    forgetVerifiedWorker();
  });

  async function session() {
    let entries: Array<{ type: string; id: string; message: { role: string; content: string; timestamp: number } }> = [];
    const ctx = { cwd: '/work/pi-summary-session', sessionManager: {
      getSessionId: () => 'pi-summary-session',
      getBranch: () => entries,
    } };
    const emit = async (name: string) => handlers.get(name)!({}, ctx);
    await emit('session_start');
    const turn = async (id: number) => {
      await emit('before_agent_start');
      const user = { role: 'user', content: `Request ${id}`, timestamp: 1000 + id };
      entries = [{ type: 'message', id: `entry-${id}`, message: user }];
      await handlers.get('context_with_system')!({ messages: [{ role: 'system', content: 'System' }, user] }, ctx);
      await handlers.get('message_end')!({ message: { role: 'assistant', content: `Answer ${id}` } }, ctx);
    };
    return { emit, turn };
  }

  it.each([401, 429, 503, 'disconnect'] as const)('does not replay a failed summary after %s', async reason => {
    const { emit, turn } = await session();
    await turn(1);
    failure = reason;
    await emit('agent_end');
    expect(summaries).toHaveLength(1);
    expect(summaries[0].last_assistant_message).toBe('Answer 1');

    failure = undefined;
    await emit('session_before_compact');
    await emit('session_shutdown');
    await emit('agent_end');
    expect(summaries).toHaveLength(1);

    await turn(2);
    await emit('agent_end');
    await emit('session_shutdown');
    expect(summaries.map(body => body.last_assistant_message)).toEqual(['Answer 1', 'Answer 2']);
  });

  it('does not resend when lifecycle callbacks queue behind a failed handoff', async () => {
    const { emit, turn } = await session();
    await turn(1);
    let release!: () => void;
    let started!: () => void;
    const reached = new Promise<void>(resolve => { started = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    beforeSummary = () => { started(); return held; };
    failure = 503;
    const ending = emit('agent_end');
    await reached;
    const compacting = emit('session_before_compact');
    const shuttingDown = emit('session_shutdown');
    release();
    await Promise.all([ending, compacting, shuttingDown]);
    expect(summaries).toHaveLength(1);
  });

  it('keeps successful summaries at one handoff per turn', async () => {
    const { emit, turn } = await session();
    await turn(1);
    await emit('agent_end');
    await emit('session_before_compact');
    await emit('session_shutdown');
    expect(summaries).toHaveLength(1);
    await turn(2);
    await emit('session_before_compact');
    await emit('agent_end');
    expect(summaries.map(body => body.last_assistant_message)).toEqual(['Answer 1', 'Answer 2']);
  });
});
