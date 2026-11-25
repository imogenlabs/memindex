import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import registerHook from '../../integrations/omp/hooks/memindex.ts';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import { removeTree } from '../../src/shared/safe-remove.js';

type Request = { url: URL; headers: Headers; body: any };
type Handler = (...args: any[]) => any;
const keys = ['MEMINDEX_DATA_DIR', 'MEMINDEX_RUNTIME', 'MEMINDEX_SERVER_URL', 'MEMINDEX_SERVER_API_KEY',
  'MEMINDEX_SERVER_PROJECT_ID', 'MEMINDEX_SERVER_BETA_URL', 'MEMINDEX_SERVER_BETA_API_KEY',
  'MEMINDEX_SERVER_BETA_PROJECT_ID', 'MEMINDEX_INTERNAL', 'MEMINDEX_EXCLUDED_PROJECTS', 'MEMINDEX_SKIP_TOOLS',
  'MEMINDEX_WORKER_PORT', 'MEMINDEX_WORKER_HOST', 'MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES'];
let work: string;
let requests: Request[];
let handlers: Record<string, Handler>;
let saved: Map<string, string | undefined>;
const originalFetch = globalThis.fetch;

async function drain() { for (let i = 0; i < 100; i++) await Promise.resolve(); }
function settings(values: Record<string, unknown>) {
  writeFileSync(join(work, 'settings.json'), JSON.stringify({ MEMINDEX_RUNTIME: 'server',
    MEMINDEX_SERVER_URL: 'https://memory.test', MEMINDEX_SERVER_API_KEY: 'fixture-key',
    MEMINDEX_SERVER_PROJECT_ID: 'fixture-project', ...values }));
}
async function prompt(text = 'Remember the fix', cwd = '/projects/project-one') {
  await handlers.before_agent_start({ prompt: text }, { cwd });
  await drain();
}

beforeEach(async () => {
  saved = new Map(keys.flatMap(key => [key, key.replace(/^MEMINDEX_/, 'AGENT_MEM_')]).map(key => [key, process.env[key]]));
  for (const key of saved.keys()) delete process.env[key];
  work = mkdtempSync(join(tmpdir(), 'memindex-omp-server-'));
  process.env.MEMINDEX_DATA_DIR = work;
  getOrCreateWorkerSecret(work);
  requests = [];
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify(url.pathname === '/v1/context' ? { context: '# shared memory' }
      : url.pathname === '/v1/sessions/start' ? { session: { id: 'server-session' } } : {}));
  }) as typeof fetch;
  handlers = {};
  registerHook({ on: (name: string, handler: Handler) => { handlers[name] = handler; } } as any);
  settings({});
  await handlers.session_start();
});
afterEach(async () => {
  await handlers.session_shutdown();
  await drain();
  globalThis.fetch = originalFetch;
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  removeTree(work, dirname(work));
});

describe('OMP server runtime', () => {
  it('sends prompts, tools, context and closing reply to the server with bearer authentication', async () => {
    const context = await handlers.context({ messages: [] }, { cwd: '/projects/project-one' });
    await prompt();
    await prompt('A second prompt');
    await handlers.tool_result({ toolName: 'Read', input: { path: 'file.ts' }, content: 'source' }, { cwd: '/projects/project-one' });
    await handlers.agent_end({ messages: [{ role: 'assistant', content: 'The fix is recorded.' }] });
    await handlers.session_shutdown();
    await drain();
    expect(requests.every(request => request.url.origin === 'https://memory.test')).toBe(true);
    expect(requests.every(request => request.headers.get('authorization') === 'Bearer fixture-key')).toBe(true);
    expect(requests.every(request => request.headers.get('X-Memindex-Secret') === null)).toBe(true);
    expect(context.messages.at(-1).content).toContain('# shared memory');
    const prompts = requests.filter(request => request.body.eventType === 'user_prompt');
    expect(prompts.map(request => request.body.payload.prompt)).toEqual(['Remember the fix', 'A second prompt']);
    expect(prompts.every(request => request.url.searchParams.get('generate') === 'false')).toBe(true);
    expect(requests.find(request => request.body.eventType === 'tool_use')?.body).toMatchObject({
      projectId: 'fixture-project', serverSessionId: 'server-session', payload: { tool_name: 'Read', tool_response: 'source' },
    });
    expect(requests.find(request => request.body.eventType === 'assistant_message')?.body.payload.last_assistant_message).toBe('The fix is recorded.');
    expect(requests.at(-1)?.url.pathname).toBe('/v1/sessions/server-session/end');
  });

  it('accepts server-beta runtime and beta settings', async () => {
    settings({ MEMINDEX_RUNTIME: 'server-beta', MEMINDEX_SERVER_URL: '', MEMINDEX_SERVER_API_KEY: '', MEMINDEX_SERVER_PROJECT_ID: '',
      MEMINDEX_SERVER_BETA_URL: 'https://beta.test/', MEMINDEX_SERVER_BETA_API_KEY: 'beta-key', MEMINDEX_SERVER_BETA_PROJECT_ID: 'beta-project' });
    await prompt();
    expect(requests[0]?.url.origin).toBe('https://beta.test');
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer beta-key');
    expect(requests[0]?.body.projectId).toBe('beta-project');
  });

  it('keeps authenticated worker fallback when server configuration is incomplete', async () => {
    settings({ MEMINDEX_SERVER_API_KEY: '', MEMINDEX_WORKER_PORT: 45683 });
    await prompt();
    expect(requests[0]?.url.host).toBe('127.0.0.1:45683');
    expect(requests[0]?.url.pathname).toBe('/api/sessions/init');
    expect(requests[0]?.headers.get('X-Memindex-Secret')).toMatch(/^[a-f0-9]{64}$/);
  });

  for (const filter of [{ MEMINDEX_INTERNAL: '1' }, { MEMINDEX_EXCLUDED_PROJECTS: '/projects/**' }, { MEMINDEX_EXCLUDED_PROJECTS: 'project-?ne' }]) {
    it(`sends nothing for an excluded checkout (${JSON.stringify(filter)})`, async () => {
      settings(filter);
      if ('MEMINDEX_INTERNAL' in filter) process.env.MEMINDEX_INTERNAL = filter.MEMINDEX_INTERNAL;
      await handlers.tool_result({ toolName: 'Read', content: 'early result' }, { cwd: '/projects/project-one' });
      await prompt();
      await handlers.context({ messages: [] }, { cwd: '/projects/project-one' });
      await handlers.session_shutdown();
      await drain();
      expect(requests).toEqual([]);
    });
  }

  it('drops skipped tools and privacy blocks before server ingest', async () => {
    settings({ MEMINDEX_SKIP_TOOLS: 'bAsH' });
    await prompt();
    await handlers.tool_result({ toolName: 'Bash', content: 'not captured' }, { cwd: '/projects/project-one' });
    await handlers.tool_result({ toolName: 'Read', input: { nested: ['safe <private>secret input</private>'] },
      content: 'public <private>secret output</private>' }, { cwd: '/projects/project-one' });
    await drain();
    const tools = requests.filter(request => request.body.eventType === 'tool_use');
    expect(tools.map(request => request.body.payload.tool_name)).toEqual(['Read']);
    expect(JSON.stringify(tools)).not.toContain('secret input');
    expect(JSON.stringify(tools)).not.toContain('secret output');
  });

  it('sends nothing for a wholly private prompt and its tool results', async () => {
    await prompt('<private>private ask</private>');
    await handlers.tool_result({ toolName: 'Read', content: 'private result' }, { cwd: '/projects/project-one' });
    await handlers.agent_end({ messages: [{ role: 'assistant', content: 'private answer' }] });
    await handlers.session_shutdown();
    await drain();
    expect(requests).toEqual([]);
  });

  it('uses git repository and linked worktree project keys for server context', async () => {
    const repo = join(work, 'example-repo');
    const linked = join(work, 'feature');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', args, { stdio: 'pipe' });
    git('init', '-q', repo);
    git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-q', '--allow-empty', '-m', 'fixture');
    git('-C', repo, 'worktree', 'add', '-q', '--detach', linked);
    await handlers.context({ messages: [] }, { cwd: repo });
    await prompt('repo prompt', repo);
    await handlers.session_switch();
    await handlers.context({ messages: [] }, { cwd: linked });
    await prompt('worktree prompt', linked);
    expect(requests.filter(request => request.url.pathname === '/v1/context').map(request => request.body.folderProjects))
      .toEqual([['example-repo'], ['example-repo/feature']]);
    expect(requests.filter(request => request.url.pathname === '/v1/sessions/start').map(request => request.body.metadata?.project))
      .toEqual(['example-repo', 'example-repo/feature']);
  });
});
