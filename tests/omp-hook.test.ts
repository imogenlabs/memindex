import { removeTree } from '../src/shared/safe-remove.js';
import { isolateInstallerDiscovery } from './installer-discovery-fixture.js';
import { dirname as removalParent } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { getOrCreateWorkerSecret } from '../src/shared/worker-auth.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'os';
import { join } from 'path';
import registerMemIndexHook from '../integrations/omp/hooks/memindex.ts';

type HookHandler = (...args: unknown[]) => unknown;

type CapturedRequest = {
  url: URL;
  path: string;
  body: Record<string, unknown>;
  secret?: string | null;
};

type Reply = { status?: number; body?: Record<string, unknown> };

function installFetchCapture(
  requests: CapturedRequest[],
  replyFor: (path: string) => Reply = () => ({}),
): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({
      url,
      path: url.pathname,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      secret: new Headers(init?.headers).get('X-Memindex-Secret'),
    });
    const reply = replyFor(url.pathname);
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
  }) as typeof fetch;
}

async function drainMicrotasks(): Promise<void> {
  for (let index = 0; index < 40; index += 1) {
    await Promise.resolve();
  }
}

function installDeferredInitCapture(
  requests: CapturedRequest[],
  initReply: Record<string, unknown> = {},
): { releaseInit: () => void } {
  let releaseInit = (): void => {};
  const initGate = new Promise<void>(resolve => {
    releaseInit = resolve;
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const isInit = url.pathname === '/api/sessions/init';
    if (isInit) await initGate;
    requests.push({
      url,
      path: url.pathname,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(isInit ? initReply : {}), { status: 200 });
  }) as typeof fetch;
  return { releaseInit };
}

function installHeldInitCapture(requests: CapturedRequest[]): { releaseNextInit: () => void } {
  const heldInits: Array<() => void> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({
      url,
      path: url.pathname,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    if (url.pathname === '/api/sessions/init') await new Promise<void>(resolve => heldInits.push(resolve));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  return { releaseNextInit: () => heldInits.shift()?.() };
}

async function closeBreaker(handlers: Record<string, HookHandler>): Promise<void> {
  const afterTheBreakerWindow = Date.now() + 31_000;
  const nowSpy = spyOn(Date, 'now').mockReturnValue(afterTheBreakerWindow);
  globalThis.fetch = (async () => new Response('', { status: 200 })) as typeof fetch;
  await handlers.context?.({ messages: [] }, { cwd: '/tmp/omp-close-breaker' });
  nowSpy.mockRestore();
  await handlers.session_shutdown?.();
}

function registerHook(): Record<string, HookHandler> {
  const handlers: Record<string, HookHandler> = {};
  registerMemIndexHook({
    on(event, handler) {
      handlers[event] = handler as HookHandler;
    },
  } as unknown as Parameters<typeof registerMemIndexHook>[0]);
  return handlers;
}

const ENV_KEYS = ['MEMINDEX_DATA_DIR', 'MEMINDEX_WORKER_PORT', 'MEMINDEX_WORKER_HOST', 'MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES', 'AGENT_MEM_SESSION_START_INCLUDE_ALL_SOURCES'] as const;

describe('OMP MemIndex hook', () => {
  isolateInstallerDiscovery();
  const originalFetch = globalThis.fetch;
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
  let dataDir: string;

  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    dataDir = mkdtempSync(join(tmpdir(), 'omp-hook-data-'));
    getOrCreateWorkerSecret(dataDir);
    process.env.MEMINDEX_DATA_DIR = dataDir;
    delete process.env.MEMINDEX_WORKER_PORT;
    delete process.env.MEMINDEX_WORKER_HOST;
    delete process.env.MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES;
    delete process.env.AGENT_MEM_SESSION_START_INCLUDE_ALL_SOURCES;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    removeTree(dataDir, removalParent(dataDir));
  });

  it('includes omp platformSource in the session shutdown summarize request', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.(
      { prompt: 'test OMP shutdown summary' },
      { cwd: '/tmp/omp-hook-test' },
    );
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    const summarize = requests.find(request => request.path === '/api/sessions/summarize');
    expect(summarize?.body).toMatchObject({
      contentSessionId: expect.stringMatching(/^omp-/),
      platformSource: 'omp',
    });
  });

  it('sends the session cwd on init and leaves naming the project to the worker', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'name my project' }, { cwd: 'C:\\work\\acme' });
    await drainMicrotasks();

    const init = requests.find(request => request.path === '/api/sessions/init');
    expect(init?.body).toMatchObject({ prompt: 'name my project', platformSource: 'omp', cwd: 'C:\\work\\acme' });
    expect(init?.body.project).toBeUndefined();
  });

  it('reads the worker port and host from settings.json', async () => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: '45678',
      MEMINDEX_WORKER_HOST: '127.0.0.2',
    }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
    await drainMicrotasks();

    expect(requests[0]?.url.host).toBe('127.0.0.2:45678');
  });

  it.skipIf(process.platform === 'win32')('preserves a literal backslash data directory on POSIX for settings and authenticated capture', async () => {
    const originalCwd = process.cwd();
    const literalDir = join(dataDir, '~\\memory');
    mkdirSync(literalDir);
    const secret = getOrCreateWorkerSecret(literalDir);
    writeFileSync(join(literalDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: '45681',
    }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    try {
      process.chdir(dataDir);
      process.env.MEMINDEX_DATA_DIR = '~\\memory';
      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'record in the literal directory' }, { cwd: dataDir });
      await drainMicrotasks();

      const init = requests.find(request => request.path === '/api/sessions/init');
      expect(init?.url.host).toBe('127.0.0.1:45681');
      expect(init?.secret).toBe(secret);
      expect(init?.body.prompt).toBe('record in the literal directory');
    } finally {
      await handlers.session_shutdown?.();
      await drainMicrotasks();
      process.chdir(originalCwd);
    }
  });

  it('reads settings nested under env, and lets the environment win', async () => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      env: { MEMINDEX_WORKER_PORT: '45679' },
    }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
    await drainMicrotasks();
    expect(requests[0]?.url.host).toBe('127.0.0.1:45679');

    process.env.MEMINDEX_WORKER_PORT = '45680';
    await handlers.session_shutdown?.();
    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
    await drainMicrotasks();
    expect(requests.at(-1)?.url.host).toBe('127.0.0.1:45680');
  });

  it('does not finalize a session whose init failed', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests, path => (path === '/api/sessions/init' ? { status: 500 } : {}));
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'worker is down' }, { cwd: '/tmp/omp-init-fails' });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  it('does not finalize a session the worker skipped for an excluded project', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests, path => (
      path === '/api/sessions/init' ? { body: { skipped: true, reason: 'project_excluded' } } : {}
    ));
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'secret work' }, { cwd: '/tmp/omp-excluded' });
    await drainMicrotasks();
    await handlers.tool_result?.({ toolName: 'read', content: 'secret file' }, { cwd: '/tmp/omp-excluded' });
    await handlers.before_agent_start?.({ prompt: 'more secret work' }, { cwd: '/tmp/omp-excluded' });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  it('records every user prompt, not only the first (R5-6)', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    for (const prompt of ['first prompt', 'second prompt', 'third prompt']) {
      await handlers.before_agent_start?.({ prompt }, { cwd: '/tmp/omp-every-prompt' });
      await drainMicrotasks();
    }

    const inits = requests.filter(request => request.path === '/api/sessions/init');
    expect(inits.map(request => request.body.prompt)).toEqual(['first prompt', 'second prompt', 'third prompt']);
    expect(new Set(inits.map(request => request.body.contentSessionId)).size).toBe(1);
  });

  it('never inits from a tool result that arrives before a prompt (R5-6)', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.tool_result?.(
      { toolName: 'read', input: { path: 'a.ts' }, content: 'file text' },
      { cwd: '/tmp/omp-tool-first' },
    );
    await drainMicrotasks();
    await handlers.before_agent_start?.({ prompt: 'the real prompt' }, { cwd: '/tmp/omp-tool-first' });
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/observations', '/api/sessions/init']);
    expect(requests[1]?.body).toMatchObject({
      contentSessionId: requests[0]?.body.contentSessionId,
      prompt: 'the real prompt',
    });
  });

  it('strips nested and cap-straddling private blocks from tool results before the cap', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-private-strip' };

    await handlers.session_start?.();
    // Nested same-name blocks: a lazy regex pairs the outer opener with the
    // inner closer and leaves `SECRET</private>` behind.
    await handlers.tool_result?.(
      { toolName: 'read', content: 'before <private>outer<private>inner</private>SECRET</private> after' },
      cwd,
    );
    // A block whose closer sits past the 1,000-char cap: capping first would
    // sever `</private>` and ship the private prefix unbalanced.
    await handlers.tool_result?.(
      { toolName: 'read', content: `${'a'.repeat(990)}<private>${'TOKEN'.repeat(10)}</private>tail` },
      cwd,
    );
    await drainMicrotasks();

    const responses = requests
      .filter(request => request.path === '/api/sessions/observations')
      .map(request => String(request.body.tool_response));
    expect(responses).toEqual(['before  after', `${'a'.repeat(990)}tail`]);
  });

  it('bounds every worker request with a timeout that counts as a breaker failure (R5-7)', async () => {
    const timeouts: number[] = [];
    const timeoutSpy = spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds: number) => {
      timeouts.push(milliseconds);
      return AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    });
    const paths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      paths.push(new URL(String(input)).pathname);
      throw init?.signal?.reason ?? new Error('unbounded request');
    }) as typeof fetch;
    const handlers = registerHook();
    const conversation = { messages: [{ role: 'user', content: 'hi' }] };
    const cwd = { cwd: '/tmp/omp-hung-worker' };

    try {
      await handlers.session_start?.();
      await handlers.tool_result?.({ toolName: 'read', content: 'x' }, cwd);
      await drainMicrotasks();
      await handlers.before_agent_start?.({ prompt: 'p' }, cwd);
      await drainMicrotasks();
      expect(await handlers.context?.(conversation, cwd)).toBeUndefined();

      expect(paths).toEqual(['/api/sessions/observations', '/api/sessions/init', '/api/context/inject']);
      expect(timeouts).toEqual([5_000, 5_000, 5_000]);

      expect(await handlers.context?.(conversation, cwd)).toBeUndefined();
      expect(paths).toHaveLength(3);
    } finally {
      timeoutSpy.mockRestore();
      await closeBreaker(handlers);
    }
  });

  it('drops a tool result whose prompt the worker did not record', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests, path => (path === '/api/sessions/init' ? { status: 500 } : {}));
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-init-failed' };

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'worker hiccup' }, cwd);
    await handlers.tool_result?.({ toolName: 'read', content: 'x' }, cwd);
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  it('drops a tool result that was waiting on an init the worker excluded', async () => {
    const requests: CapturedRequest[] = [];
    const { releaseInit } = installDeferredInitCapture(requests, { skipped: true, reason: 'project_excluded' });
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-excluded-in-flight' };

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'secret work' }, cwd);
    await handlers.tool_result?.({ toolName: 'read', content: 'secret file' }, cwd);
    releaseInit();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  // The worker's summary keeps the earlier work; only the unrecorded turn's
  // reply stays back. An enqueue time would drop the whole summary instead.
  for (const [label, laterInit, closingReply] of [
    ['a wholly private prompt', { body: { skipped: true, reason: 'private' } }, ''],
    ['a prompt the worker failed to record', { status: 500 }, ''],
    ['a repeated prompt', { body: { skipped: true, reason: 'duplicate' } }, 'later reply'],
  ] as const) {
    it(`summarizes with the right closing reply after ${label}`, async () => {
      const requests: CapturedRequest[] = [];
      let inits = 0;
      installFetchCapture(requests, path => (path === '/api/sessions/init' && ++inits > 1 ? laterInit : {}));
      const handlers = registerHook();
      const cwd = { cwd: '/tmp/omp-later-turn' };

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'public ask' }, cwd);
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'public reply' }] });
      await handlers.before_agent_start?.({ prompt: 'later ask' }, cwd);
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'later reply' }] });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      const summaries = requests.filter(request => request.path === '/api/sessions/summarize');
      expect(summaries.map(request => request.body.last_assistant_message)).toEqual([closingReply]);
      expect(summaries[0]?.body).not.toHaveProperty('enqueuedAtEpochMs');
    });
  }

  // What the worker answers to an init, by the prompt it was sent.
  const privateInit = (requests: CapturedRequest[]): Reply => (
    String(requests.at(-1)?.body.prompt).startsWith('<private>') ? { body: { skipped: true, reason: 'private' } } : {}
  );
  const sentReplies = (requests: CapturedRequest[]): unknown[] => requests
    .map(request => ({ ...request.body, ...(request.body.payload as object | undefined) }) as Record<string, unknown>)
    .filter(body => 'last_assistant_message' in body)
    .map(body => body.last_assistant_message);

  for (const mode of ['worker', 'server'] as const) {
    for (const ending of ['session_shutdown', 'session_switch', 'session_compact'] as const) {
      it(`sends the last public reply, not a private one, on ${ending} before the next reply (${mode} mode)`, async () => {
        if (mode === 'server') {
          writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
            MEMINDEX_RUNTIME: 'server',
            MEMINDEX_SERVER_URL: 'https://mem.example.com',
            MEMINDEX_SERVER_API_KEY: 'memindex_secret_key',
            MEMINDEX_SERVER_PROJECT_ID: 'proj-123',
          }));
        }
        const requests: CapturedRequest[] = [];
        installFetchCapture(requests, path => (
          path === '/v1/sessions/start' ? { status: 201, body: { session: { id: 'srv-1' } } } : privateInit(requests)
        ));
        const handlers = registerHook();
        const cwd = { cwd: '/tmp/omp-cut-short' };

        await handlers.session_start?.();
        await handlers.before_agent_start?.({ prompt: 'public ask' }, cwd);
        await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'public reply' }] });
        await handlers.before_agent_start?.({ prompt: '<private>secret ask</private>' }, cwd);
        await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'private reply' }] });
        await handlers.before_agent_start?.({ prompt: 'next ask' }, cwd);
        await handlers[ending]?.();
        await drainMicrotasks();

        expect(sentReplies(requests)).toEqual(['public reply']);
      });
    }
  }

  // Compaction can rotate the session id before the turn has its reply.
  for (const [label, prompt, replies, tools] of [
    ['withholds the rest of a private turn', '<private>secret ask</private>', [''], 0],
    ['keeps the reply of a public turn', 'public ask', ['', 'late reply'], 1],
  ] as const) {
    it(`${label} that was compacted halfway`, async () => {
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests, () => privateInit(requests));
      const handlers = registerHook();
      const cwd = { cwd: '/tmp/omp-compacted-halfway' };

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt }, cwd);
      await handlers.session_compact?.();
      await handlers.tool_result?.({ toolName: 'read', content: 'late tool' }, cwd);
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'late reply' }] });
      await handlers.before_agent_start?.({ prompt: 'next ask' }, cwd);
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(sentReplies(requests)).toEqual([...replies]);
      expect(requests.filter(request => request.path === '/api/sessions/observations')).toHaveLength(tools);
    });
  }

  it('sends no summary for a session whose only prompt was wholly private', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests, path => (path === '/api/sessions/init' ? { body: { skipped: true, reason: 'private' } } : {}));
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: '<private>secret ask</private>' }, { cwd: '/tmp/omp-private-only' });
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'private reply' }] });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  it('records overlapping prompts in order and summarizes after both', async () => {
    const requests: CapturedRequest[] = [];
    const { releaseNextInit } = installHeldInitCapture(requests);
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-overlapping-prompts' };

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'first' }, cwd);
    await handlers.before_agent_start?.({ prompt: 'second' }, cwd);
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'done' }] });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    expect(requests.map(request => request.body.prompt)).toEqual(['first']);

    releaseNextInit();
    await drainMicrotasks();
    releaseNextInit();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual([
      '/api/sessions/init',
      '/api/sessions/init',
      '/api/sessions/summarize',
    ]);
    expect(requests.map(request => request.body.prompt)).toEqual(['first', 'second', undefined]);
  });

  it('counts an init whose reply never finishes as a failure', async () => {
    const paths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      paths.push(new URL(String(input)).pathname);
      const stalledBody = new ReadableStream({
        start(controller) {
          controller.error(new DOMException('The operation timed out.', 'TimeoutError'));
        },
      });
      return new Response(stalledBody, { status: 200 });
    }) as typeof fetch;
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-stalled-reply' };

    try {
      await handlers.session_start?.();
      for (const prompt of ['one', 'two', 'three', 'four']) {
        await handlers.before_agent_start?.({ prompt }, cwd);
        await drainMicrotasks();
      }
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(paths).toEqual(['/api/sessions/init', '/api/sessions/init', '/api/sessions/init']);
    } finally {
      await closeBreaker(handlers);
    }
  });

  it('adds transient historical context without mutating or replacing the conversation', async () => {
    const requests: CapturedRequest[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      requests.push({ url, path: url.pathname, body: {} });
      return new Response('# memory', { status: 200 });
    }) as typeof fetch;
    const handlers = registerHook();

    await handlers.session_start?.();
    const original = Object.freeze([
      Object.freeze({ role: 'user', content: 'current request' }),
      Object.freeze({ role: 'assistant', content: 'earlier answer' }),
    ]);
    const event = { messages: original };
    const result = await handlers.context?.(event, { cwd: '/tmp/omp-context' }) as {
      messages: unknown[];
    };
    const again = await handlers.context?.(event, { cwd: '/tmp/omp-context' }) as typeof result;

    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe('/api/context/inject');
    expect(requests[0]?.url.searchParams.get('cwd')).toBe('/tmp/omp-context');
    expect(requests[0]?.url.searchParams.get('projects')).toBeNull();
    expect(requests[0]?.url.searchParams.get('platformSource')).toBe('omp');
    for (const response of [result, again]) {
      expect(response.messages).toHaveLength(original.length + 1);
      expect(response.messages[0]).toBe(original[0]);
      expect(response.messages[1]).toBe(original[1]);
      expect(response.messages.at(-1)).toEqual({
        role: 'custom',
        customType: 'memindex:context',
        content: expect.stringContaining('# memory'),
        display: false,
        attribution: 'agent',
        timestamp: expect.any(Number),
      });
    }
    // The callback only returns a request-local view; cached recall must not
    // accumulate in the event OMP owns or replace any existing conversation.
    expect(event.messages).toBe(original);
    expect(original).toHaveLength(2);
    await handlers.session_shutdown?.();
  });

  for (const { label, fileValue, nested, envValue, expectedSource } of [
    { label: 'default', expectedSource: 'omp' },
    { label: 'disabled in settings', fileValue: 'false', expectedSource: 'omp' },
    { label: 'enabled in settings', fileValue: 'true', expectedSource: null },
    { label: 'enabled as a boolean in settings', fileValue: true, expectedSource: null },
    { label: 'enabled under env in settings', fileValue: 'true', nested: true, expectedSource: null },
    { label: 'environment disables file policy', fileValue: 'true', envValue: 'false', expectedSource: 'omp' },
    { label: 'environment enables file policy', fileValue: 'false', envValue: 'true', expectedSource: null },
    { label: 'empty environment overrides enabled file policy', fileValue: 'true', envValue: '', expectedSource: 'omp' },
  ]) {
    it(`honours the all-sources context policy: ${label}`, async () => {
      if (fileValue !== undefined) {
        const policy = { MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: fileValue };
        writeFileSync(join(dataDir, 'settings.json'), JSON.stringify(nested ? { env: policy } : policy));
      }
      if (envValue !== undefined) process.env.MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES = envValue;
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests);
      const handlers = registerHook();
      const cwd = '/tmp/omp policy & project';

      await handlers.session_start?.();
      await handlers.context?.({ messages: [] }, { cwd });
      await handlers.before_agent_start?.({ prompt: 'a real current prompt' }, { cwd });
      await drainMicrotasks();
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      const context = requests.find(request => request.path === '/api/context/inject');
      expect(context?.url.searchParams.get('platformSource')).toBe(expectedSource);
      expect(context?.url.searchParams.get('cwd')).toBe(cwd);
      expect(context?.url.searchParams.get('projects')).toBeNull();
      expect(requests.find(request => request.path === '/api/sessions/init')?.body).toMatchObject({
        cwd, platformSource: 'omp', prompt: 'a real current prompt',
      });
    });
  }

  for (const initialAllSources of [true, false]) {
    it(`refreshes same-cwd recall immediately when all-sources changes from ${initialAllSources}`, async () => {
      const settingsPath = join(dataDir, 'settings.json');
      writeFileSync(settingsPath, JSON.stringify({
        MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: initialAllSources,
      }));
      const requests: URL[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        requests.push(url);
        return new Response(url.searchParams.get('platformSource') === 'omp'
          ? 'OWNHOST-RECALL' : 'OTHERHOST-RECALL', { status: 200 });
      }) as typeof fetch;
      const handlers = registerHook();
      const cwd = '/tmp/omp-same-project-policy';
      const original = Object.freeze([Object.freeze({ role: 'user', content: 'current request' })]);
      const nowSpy = spyOn(Date, 'now').mockReturnValue(Date.now());

      try {
        await handlers.session_start?.();
        const before = await handlers.context?.({ messages: original }, { cwd }) as {
          messages: Array<{ content: string }>;
        };
        writeFileSync(settingsPath, JSON.stringify({
          MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: !initialAllSources,
        }));
        const after = await handlers.context?.({ messages: original }, { cwd }) as typeof before;

        expect(before.messages.at(-1)?.content).toContain(initialAllSources ? 'OTHERHOST-RECALL' : 'OWNHOST-RECALL');
        expect(after.messages.at(-1)?.content).toContain(initialAllSources ? 'OWNHOST-RECALL' : 'OTHERHOST-RECALL');
        expect(after.messages.at(-1)?.content).not.toContain(initialAllSources ? 'OTHERHOST-RECALL' : 'OWNHOST-RECALL');
        expect(requests.map(url => url.searchParams.get('platformSource'))).toEqual(
          initialAllSources ? [null, 'omp'] : ['omp', null],
        );
        expect(requests.every(url => url.searchParams.get('cwd') === cwd)).toBe(true);
        expect(before.messages[0]).toBe(original[0]);
        expect(after.messages[0]).toBe(original[0]);
        expect(original).toHaveLength(1);
      } finally {
        nowSpy.mockRestore();
        await handlers.session_shutdown?.();
      }
    });
  }

  it('does not reuse another cwd memory when the next project has none', async () => {
    process.env.MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES = 'true';
    const requests: URL[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      requests.push(url);
      return new Response(requests.length === 1 ? 'first project memory' : '', { status: 200 });
    }) as typeof fetch;
    const handlers = registerHook();
    const original = [{ role: 'user', content: 'current project question' }];

    await handlers.session_start?.();
    expect(await handlers.context?.({ messages: original }, { cwd: '/tmp/omp-project-a' })).toBeDefined();
    expect(await handlers.context?.({ messages: original }, { cwd: '/tmp/omp-project-b' })).toBeUndefined();
    expect(requests.map(url => url.searchParams.get('cwd'))).toEqual([
      '/tmp/omp-project-a', '/tmp/omp-project-b',
    ]);
    expect(requests.every(url => !url.searchParams.has('platformSource'))).toBe(true);
    expect(original).toEqual([{ role: 'user', content: 'current project question' }]);
    await handlers.session_shutdown?.();
  });

  it('summarizes the previous session before rotating on compaction', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.(
      { prompt: 'before compaction' },
      { cwd: '/tmp/omp-hook-compaction-test' },
    );
    await handlers.agent_end?.({
      messages: [{ role: 'assistant', content: 'precompact answer' }],
    });
    await handlers.session_compact?.();
    await handlers.before_agent_start?.(
      { prompt: 'after compaction' },
      { cwd: '/tmp/omp-hook-compaction-test' },
    );
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    const initSessions = requests
      .filter(request => request.path === '/api/sessions/init')
      .map(request => String(request.body.contentSessionId));
    const summaries = requests.filter(request => request.path === '/api/sessions/summarize');
    const summarySessions = summaries
      .map(request => String(request.body.contentSessionId))
      .sort();

    expect(initSessions).toHaveLength(2);
    expect(new Set(initSessions).size).toBe(2);
    expect(summarySessions).toEqual([...initSessions].sort());
    expect(summaries.find(request => request.body.contentSessionId === initSessions[0])?.body).toMatchObject({
      last_assistant_message: 'precompact answer',
      platformSource: 'omp',
    });
  });

  it('finalizes only the pre-compaction session when compaction is followed directly by shutdown', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.(
      { prompt: 'before compaction' },
      { cwd: '/tmp/omp-hook-compaction-shutdown-test' },
    );
    await handlers.agent_end?.({
      messages: [{ role: 'assistant', content: 'precompact answer' }],
    });
    await handlers.session_compact?.();
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    const initSession = String(
      requests.find(request => request.path === '/api/sessions/init')?.body.contentSessionId,
    );
    const summaries = requests.filter(request => request.path === '/api/sessions/summarize');

    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.body).toMatchObject({
      contentSessionId: initSession,
      last_assistant_message: 'precompact answer',
      platformSource: 'omp',
    });
  });

  it('keeps the session when OMP reloads the session file that is already open', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();
    const cwd = '/owned/omp-reload';

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'first' }, { cwd });
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'first answer' }] });
    await handlers.context?.({ messages: [] }, { cwd });
    await handlers.session_switch?.(
      { reason: 'resume', previousSessionFile: '/owned/s.jsonl' },
      { cwd, sessionManager: { getSessionFile: () => '/owned/s.jsonl' } },
    );
    await handlers.before_agent_start?.({ prompt: 'second' }, { cwd });
    await handlers.context?.({ messages: [] }, { cwd });
    await drainMicrotasks();

    const inits = requests.filter(request => request.path === '/api/sessions/init');
    expect(inits.map(request => request.body.prompt)).toEqual(['first', 'second']);
    expect(new Set(inits.map(request => request.body.contentSessionId)).size).toBe(1);
    expect(requests.filter(request => request.path === '/api/sessions/summarize')).toEqual([]);
    expect(requests.filter(request => request.path === '/api/context/inject')).toHaveLength(1);
  });

  it('rotates the session when OMP switches to another session file', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();
    const cwd = '/owned/omp-switch';

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'first' }, { cwd });
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'first answer' }] });
    await handlers.session_switch?.(
      { reason: 'resume', previousSessionFile: '/owned/s.jsonl' },
      { cwd, sessionManager: { getSessionFile: () => '/owned/other.jsonl' } },
    );
    await handlers.before_agent_start?.({ prompt: 'second' }, { cwd });
    await drainMicrotasks();

    const inits = requests.filter(request => request.path === '/api/sessions/init');
    const [firstId, secondId] = inits.map(request => request.body.contentSessionId);
    expect(inits.map(request => request.body.prompt)).toEqual(['first', 'second']);
    expect(firstId).not.toBe(secondId);
    const summaries = requests.filter(request => request.path === '/api/sessions/summarize');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.body).toMatchObject({
      contentSessionId: firstId,
      last_assistant_message: 'first answer',
      platformSource: 'omp',
    });
  });

  it('defers the shutdown summarize until session init has completed', async () => {
    const requests: CapturedRequest[] = [];
    const { releaseInit } = installDeferredInitCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.(
      { prompt: 'prompt that must reach the worker first' },
      { cwd: '/tmp/omp-hook-shutdown-init-race' },
    );
    await handlers.agent_end?.({
      messages: [{ role: 'assistant', content: 'shutdown answer' }],
    });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual([]);

    releaseInit();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual([
      '/api/sessions/init',
      '/api/sessions/summarize',
    ]);
    expect(requests[1]?.body).toMatchObject({
      contentSessionId: String(requests[0]?.body.contentSessionId),
      last_assistant_message: 'shutdown answer',
      platformSource: 'omp',
    });
  });

  it('installs into the agent dir OMP reads, honouring PI_CODING_AGENT_DIR', async () => {
    const agentDir = mkdtempSync(join(tmpdir(), 'omp-agent-dir-'));
    const saved = { agent: process.env.PI_CODING_AGENT_DIR, dev: process.env.MEMINDEX_DEV_HOOK_SOURCE, profile: process.env.OMP_PROFILE };
    process.env.OMP_PROFILE = '';
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MEMINDEX_DEV_HOOK_SOURCE = '1';
    try {
      const { installOmpHooks, uninstallOmpHooks } = await import('../src/services/integrations/OmpHooksInstaller.js');
      const destination = join(agentDir, 'hooks', 'pre', 'memindex.ts');

      expect(await installOmpHooks()).toBe(0);
      expect(readFileSync(destination, 'utf-8')).toContain('export default function memIndexBridge');
      expect(uninstallOmpHooks()).toBe(0);
      expect(existsSync(destination)).toBe(false);
    } finally {
      if (saved.agent === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = saved.agent;
      if (saved.dev === undefined) delete process.env.MEMINDEX_DEV_HOOK_SOURCE;
      else process.env.MEMINDEX_DEV_HOOK_SOURCE = saved.dev;
      if (saved.profile === undefined) delete process.env.OMP_PROFILE;
      else process.env.OMP_PROFILE = saved.profile;
      removeTree(agentDir, removalParent(agentDir));
    }
  });

  it('registers only events the OMP HookAPI emits', () => {
    const fixture = JSON.parse(
      readFileSync(join(import.meta.dir, 'fixtures', 'hosts', 'omp-hookapi.json'), 'utf-8'),
    ) as { events: string[] };
    const registered = Object.keys(registerHook());

    expect(registered.length).toBeGreaterThan(0);
    for (const event of registered) {
      expect(fixture.events).toContain(event);
    }
  });
});
