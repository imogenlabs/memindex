import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import type { Server as HttpServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as realStdio from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { MemoryRoutes } from '../../src/services/worker/http/routes/MemoryRoutes.js';
import { WorkStateRoutes } from '../../src/services/worker/http/routes/WorkStateRoutes.js';
import { PinRoutes } from '../../src/services/worker/http/routes/PinRoutes.js';
import { DataRoutes } from '../../src/services/worker/http/routes/DataRoutes.js';
import { CorpusRoutes } from '../../src/services/worker/http/routes/CorpusRoutes.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { clearPortCache } from '../../src/shared/worker-utils.js';
import { loadFromFileOnce } from '../../src/shared/hook-settings.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { nativeTest } from '../services/smart-file-read/native-prerequisite.js';
import { identityProofFor } from '../helpers/worker-identity.js';

// mcp-server.ts runs main() when it is imported. It is imported here, in the
// test process, so its lines are measured: stdio is swapped for an in-memory
// pair and the worker it talks to is the express app below, which answers the
// health check, so nothing reads stdin and no worker is ever started.
const realStdioSnapshot = { ...realStdio };
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
mock.module('@modelcontextprotocol/sdk/server/stdio.js', () => ({
  ...realStdioSnapshot,
  StdioServerTransport: class { constructor() { return serverSide; } },
}));

const PROJECT = 'tool-fixture';
const db = new Database(':memory:');
const store = new SessionStore(db);
const dbManager = { getSessionStore: () => store, getChromaSync: () => null, getCloudSync: () => null } as unknown as DatabaseManager;
const saved = store.storeObservation(store.getOrCreateManualSession(PROJECT), PROJECT, {
  type: 'decision', title: 'Authentication token expiry', subtitle: null, narrative: 'Tokens expire after one hour.',
  facts: ['Refresh happens on the client'], concepts: [], files_read: [], files_modified: [],
}, 1, 0, Date.now());
const toolUseId = store.upsertToolUse({
  toolUseId: 'toolu_fixture', contentSessionId: 'content-fixture', project: PROJECT, toolName: 'Read',
  toolInput: '{"file_path":"src/auth.ts"}', toolResponse: '{"content":"export const ttl = 3600;"}',
})!;

type Corpus = { name: string; description: string; stats: { observation_count: number; token_estimate: number }; session_id: string | null; system_prompt: string; observations: unknown[]; filter: Record<string, unknown> };
const corpora = new Map<string, Corpus>();
const corpusStore = {
  exists: (name: string) => corpora.has(name),
  read: (name: string) => corpora.get(name) ?? null,
  write: (corpus: Corpus) => { corpora.set(corpus.name, corpus); },
  list: () => [...corpora.values()].map(({ name, description, stats, session_id }) => ({ name, description, stats, session_id })),
  delete: (name: string) => corpora.delete(name),
};
const corpusBuilder = {
  build: async (name: string, description: string, filter: Record<string, unknown>) => {
    const corpus = { name, description, filter, stats: { observation_count: 1, token_estimate: 40 }, session_id: null, system_prompt: 'You know about auth.', observations: [saved] };
    corpora.set(name, corpus);
    return corpus;
  },
};
const knowledgeAgent = {
  prime: async (corpus: Corpus) => { corpus.session_id = `session-${corpus.name}`; return corpus.session_id; },
  reprime: async (corpus: Corpus) => { corpus.session_id = `fresh-${corpus.name}`; return corpus.session_id; },
  query: async (_corpus: Corpus, question: string) => ({ answer: `Tokens last one hour (asked: ${question})`, session_id: 'session-auth' }),
};

const serverObservation = { id: 'memory-1', projectId: 'server-project', content: 'Rotate the signing key monthly.', metadata: { title: 'Key rotation' } };
const serverRequests: Array<{ path: string; body: Record<string, unknown> }> = [];
const injectQueries: Array<Record<string, string>> = [];

let worker: HttpServer;
let client: Client;
let serverUrl = '';
const realConsoleLog = console.log;
const mode = ModeManager.getInstance();
const savedMode = [Reflect.get(mode, 'activeMode'), Reflect.get(mode, 'activeModeId')];
const settings = loadFromFileOnce() as unknown as Record<string, string>;
const savedSettings = { ...settings };
const savedEnv = { ...process.env };
const stdinBefore = (['end', 'close', 'error'] as const).map(event => [event, process.stdin.listeners(event)] as const);
const signalsBefore = (['SIGTERM', 'SIGINT'] as const).map(signal => [signal, process.listeners(signal)] as const);

beforeAll(async () => {
  mode.loadMode('code');
  const app = express();
  app.use(express.json());
  app.get('/api/health', (req, res) => res.json({ status: 'ok', ...identityProofFor(`http://worker${req.originalUrl}`) }));
  // The real inject route renders from the worker's own database, not this
  // in-memory store, so the context text is stood in for here; what is under
  // test is the project chain and flags the tool sends and the text it returns.
  app.get('/api/context/inject', (req, res) => {
    injectQueries.push(req.query as Record<string, string>);
    const projects = String(req.query.projects).split(',');
    res.type('text/plain').send(projects.includes(PROJECT) ? `# Recent context for ${PROJECT}\n#${saved.id} Authentication token expiry` : '');
  });
  new SearchRoutes(new SearchManager(new SessionSearch(db), store, null, new FormattingService(), new TimelineService())).setupRoutes(app);
  new MemoryRoutes(dbManager, PROJECT).setupRoutes(app);
  new WorkStateRoutes(dbManager).setupRoutes(app);
  new PinRoutes(dbManager).setupRoutes(app);
  new DataRoutes({} as never, dbManager, {} as never, {} as never, {} as never, Date.now()).setupRoutes(app);
  new CorpusRoutes(corpusStore as never, corpusBuilder as never, knowledgeAgent as never).setupRoutes(app);
  app.use('/v1', (req, _res, next) => { serverRequests.push({ path: req.path, body: req.body }); next(); });
  app.post('/v1/memories', (req, res) => res.json({ memory: { ...serverObservation, id: 'memory-2', content: req.body.content } }));
  app.post('/v1/events', (req, res) => res.json({ event: { id: 'event-1', eventType: req.body.eventType }, generationJob: { id: 'job-1', status: 'queued' } }));
  app.post('/v1/search', (req, res) => res.json({ observations: req.body.query === 'nothing-matches' ? [] : [serverObservation] }));
  app.post('/v1/context', (req, res) => res.json(req.body.query === 'nothing-matches'
    ? { observations: [], context: '' }
    : { observations: [serverObservation], context: 'Rotate the signing key monthly.' }));
  app.get('/v1/jobs/:id', (req, res) => req.params.id === 'job-1'
    ? res.json({ generationJob: { id: 'job-1', status: 'completed' } })
    : res.status(404).json({ error: 'job not found' }));
  worker = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => worker.once('listening', resolve));
  const { port } = worker.address() as { port: number };
  serverUrl = `http://127.0.0.1:${port}`;
  Object.assign(process.env, { MEMINDEX_WORKER_PORT: String(port), MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_AUTOSTART: 'false' });
  clearPortCache();
  useWorkerRuntime();

  await import('../../src/servers/mcp-server.js');
  client = new Client({ name: 'in-process-tool-tests', version: '1' });
  await client.connect(clientSide);
  console.log = realConsoleLog;
  for (const [event, before] of stdinBefore) {
    for (const listener of process.stdin.listeners(event)) if (!before.includes(listener)) process.stdin.off(event, listener as never);
  }
  for (const [signal, before] of signalsBefore) {
    for (const listener of process.listeners(signal)) if (!before.includes(listener)) process.off(signal, listener as never);
  }
});

afterAll(async () => {
  await client?.close();
  await new Promise<void>(resolve => worker.close(() => resolve()));
  mock.module('@modelcontextprotocol/sdk/server/stdio.js', () => realStdioSnapshot);
  for (const key of Object.keys(settings)) if (!(key in savedSettings)) delete settings[key];
  Object.assign(settings, savedSettings);
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  clearPortCache();
  Reflect.set(mode, 'activeMode', savedMode[0]);
  Reflect.set(mode, 'activeModeId', savedMode[1]);
  db.close();
});

function useWorkerRuntime(): void {
  settings.MEMINDEX_RUNTIME = 'worker';
  settings.MEMINDEX_WORK_STATE_ENABLED = 'true';
}

function useServerRuntime(): void {
  Object.assign(settings, {
    MEMINDEX_RUNTIME: 'server', MEMINDEX_SERVER_URL: serverUrl,
    MEMINDEX_SERVER_API_KEY: 'fixture-key', MEMINDEX_SERVER_PROJECT_ID: 'server-project',
  });
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args }) as CallToolResult;
  const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
  return { text, isError: result.isError === true };
}

describe('the MCP server lists its tools', () => {
  it('advertises every worker tool, and the server tools only on the server runtime', async () => {
    const worker = (await client.listTools()).tools.map(tool => tool.name);
    expect(worker).toEqual(['mem_search', 'save_memory', 'pin_memory', 'unpin_memory', 'important_workflow', 'search', 'timeline', 'get_observations',
      'get_tool_uses', 'work_state_write', 'work_state_read', 'session_start_context', 'smart_search', 'smart_unfold',
      'smart_outline', 'build_corpus', 'list_corpora', 'prime_corpus', 'query_corpus', 'rebuild_corpus', 'reprime_corpus']);
    useServerRuntime();
    try {
      const server = (await client.listTools()).tools.map(tool => tool.name);
      for (const name of ['observation_add', 'observation_record_event', 'observation_search', 'observation_context', 'observation_generation_status']) {
        expect(server).toContain(name);
      }
      expect(new Set([...worker, ...server]).size).toBe(26);
    } finally { useWorkerRuntime(); }
  });

  it('refuses a tool it does not have', async () => {
    await expect(call('no_such_tool')).rejects.toThrow('Unknown tool: no_such_tool');
  });
});

describe('mem_search', () => {
  it('returns an index of matching memories with a continuation', async () => {
    const { text, isError } = await call('mem_search', { query: 'authentication', project: PROJECT });
    expect(isError).toBe(false);
    expect(text).toStartWith('mem-search step 1 of 3');
    expect(text).toContain(`[${saved.id}] Authentication token expiry`);
    expect(text).toMatch(/Continue with: ms_[A-Za-z0-9_-]{24}/);
    expect(text).not.toContain('Tokens expire after one hour.');
  });
  it('says nothing matched', async () => {
    const { text, isError } = await call('mem_search', { query: 'zebra-unicycle', project: PROJECT });
    expect(isError).toBe(false);
    expect(text).toContain('No matching memories found.');
  });
  it('rejects a limit outside 1 to 20', async () => {
    const { text, isError } = await call('mem_search', { query: 'authentication', limit: 1000 });
    expect(isError).toBe(true);
    expect(text).toContain('limit must be an integer from 1 to 20.');
  });
});

describe('pin_memory and unpin_memory', () => {
  it('pin a note on a branch with a reason, say so when it is already pinned, and unpin it', async () => {
    const pinned = await call('pin_memory', { id: saved.id, branch: 'feat/payment', why: 'Charges must be retry-safe' });
    expect(pinned.isError).toBe(false);
    expect(pinned.text).toBe(`Pinned #${saved.id} on branch feat/payment. Why: Charges must be retry-safe`);
    expect((await call('pin_memory', { id: saved.id, branch: 'feat/payment' })).text).toContain('Already pinned');

    const removed = await call('unpin_memory', { id: saved.id, branch: 'feat/payment' });
    expect(removed.text).toBe(`Unpinned #${saved.id}.`);
    expect((await call('unpin_memory', { id: saved.id, branch: 'feat/payment' })).text).toBe(`#${saved.id} had no matching pin.`);
  });
  it('refuse conflicting unpin targets instead of removing everything', async () => {
    await call('pin_memory', { id: saved.id, projectWide: true });
    const conflict = await call('unpin_memory', { id: saved.id, branch: 'feat/x', all: true });
    expect(conflict.isError).toBe(true);
    expect(conflict.text).toContain('one of branch, projectWide or all');
    expect((await call('unpin_memory', { id: saved.id, branch: ' ', all: true })).isError).toBe(true);
    expect((await call('unpin_memory', { id: saved.id, all: true })).text).toBe(`Unpinned #${saved.id}.`);
  });
  it('refuse a blank branch on unpin instead of falling back to the current branch', async () => {
    await call('pin_memory', { id: saved.id, projectWide: true });
    const blank = await call('unpin_memory', { id: saved.id, branch: '  ' });
    expect(blank.isError).toBe(true);
    expect(blank.text).toContain('blank branch');
    expect((await call('unpin_memory', { id: saved.id, all: true })).text).toBe(`Unpinned #${saved.id}.`);
  });
  it('pin for the whole project when asked to', async () => {
    const pinned = await call('pin_memory', { id: saved.id, projectWide: true });
    expect(pinned.text).toBe(`Pinned #${saved.id} for the whole project.`);
    expect((await call('unpin_memory', { id: saved.id, branch: 'feat/not-pinned' })).text).toBe(`#${saved.id} had no matching pin.`);
    expect((await call('unpin_memory', { id: saved.id, projectWide: true })).text).toBe(`Unpinned #${saved.id}.`);
  });
  it('report a note that does not exist and a reason that is too long', async () => {
    const missing = await call('pin_memory', { id: 999999, projectWide: true });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Could not pin #999999');
    const long = await call('pin_memory', { id: saved.id, projectWide: true, why: 'x'.repeat(201) });
    expect(long.isError).toBe(true);
    expect(long.text).toContain('Could not pin');
  });
  it('say pins are not on hosting yet on the server runtime', async () => {
    useServerRuntime();
    try {
      for (const name of ['pin_memory', 'unpin_memory']) {
        const { text, isError } = await call(name, { id: saved.id });
        expect(isError).toBe(true);
        expect(text).toContain('not available on MemIndex hosting');
      }
    } finally { useWorkerRuntime(); }
  });
});

describe('save_memory', () => {
  it('stores nothing from an excluded checkout and explains the skipped save', async () => {
    const prior = process.env.MEMINDEX_EXCLUDED_PROJECTS;
    process.env.MEMINDEX_EXCLUDED_PROJECTS = process.cwd();
    try {
      const before = db.query('SELECT count(*) AS count FROM observations').get() as { count: number };
      const result = await call('save_memory', { text: 'Excluded note.', project: PROJECT });
      const after = db.query('SELECT count(*) AS count FROM observations').get() as { count: number };
      expect(after.count).toBe(before.count);
      expect(result.text).toBe('Memory was not saved because this project is excluded.');
      expect(result.isError).toBe(false);
    } finally {
      if (prior === undefined) delete process.env.MEMINDEX_EXCLUDED_PROJECTS;
      else process.env.MEMINDEX_EXCLUDED_PROJECTS = prior;
    }
  });
  it('saves the note into the worker and confirms it without echoing it', async () => {
    const { text, isError } = await call('save_memory', { text: 'Use short-lived tokens.', title: 'Token lifetime', project: PROJECT });
    expect(isError).toBe(false);
    expect(text).toMatch(/^Saved memory #\d+: Token lifetime\. Project: tool-fixture\.$/);
    const row = store.getObservationById(Number(/#(\d+):/.exec(text)![1])) as { narrative?: string } | null;
    expect(row?.narrative).toBe('Use short-lived tokens.');
  });
  it('refuses an empty note', async () => {
    const { text, isError } = await call('save_memory', { text: '' });
    expect(isError).toBe(true);
    expect(text).toContain('Worker request failed (HTTP 400).');
  });
  it('points to observation_add on the server runtime instead of writing locally', async () => {
    useServerRuntime();
    try {
      const { text, isError } = await call('save_memory', { text: 'A server note.' });
      expect(isError).toBe(true);
      expect(text).toContain('use observation_add');
    } finally { useWorkerRuntime(); }
  });
});

describe('important_workflow', () => {
  it('describes the worker search steps on the worker runtime', async () => {
    const { text, isError } = await call('important_workflow');
    expect(isError).toBe(false);
    expect(text).toStartWith('# Worker Memory Search');
    expect(text).toContain('timeline({anchor, project');
  });
  it('describes the server search steps on the server runtime', async () => {
    useServerRuntime();
    try {
      const { text } = await call('important_workflow');
      expect(text).toStartWith('# Server Memory Search');
      expect(text).toContain('observation_context({query, limit: 3})');
    } finally { useWorkerRuntime(); }
  });
  it('takes no arguments, so an unexpected one still returns the guide', async () => {
    const { text, isError } = await call('important_workflow', { query: 'ignored' });
    expect(isError).toBe(false);
    expect(text).toStartWith('# Worker Memory Search');
  });
});

describe('search', () => {
  it('returns a table of matching observations', async () => {
    const { text, isError } = await call('search', { query: 'authentication', project: PROJECT });
    expect(isError).toBe(false);
    expect(text).toContain('Found 1 result(s) matching "authentication"');
    expect(text).toContain(`| #${saved.id} |`);
    expect(text).toContain('Authentication token expiry');
  });
  it('says nothing matched', async () => {
    const { text, isError } = await call('search', { query: 'zebra-unicycle', project: PROJECT });
    expect(isError).toBe(false);
    expect(text).toBe('No results found matching "zebra-unicycle"');
  });
  it('surfaces the worker refusing a search with no query or filter', async () => {
    const { text, isError } = await call('search', {});
    expect(isError).toBe(true);
    expect(text).toContain('Worker request failed (HTTP 400).');
    expect(text).toContain('Either query or filters required for search');
  });
  it('searches the configured server on the server runtime', async () => {
    useServerRuntime();
    try {
      const { text } = await call('search', { query: 'rotation' });
      expect(text).toContain('#memory-1 — Key rotation (server-project)');
    } finally { useWorkerRuntime(); }
  });
});

describe('timeline', () => {
  it('shows the records around an anchor', async () => {
    const { text, isError } = await call('timeline', { anchor: saved.id, project: PROJECT });
    expect(isError).toBe(false);
    expect(text).toContain(`# Timeline around anchor: ${saved.id}`);
    expect(text).toContain('Authentication token expiry <- **ANCHOR**');
  });
  it('says no observation matched the query', async () => {
    const { text, isError } = await call('timeline', { query: 'zebra-unicycle', project: PROJECT });
    expect(isError).toBe(false);
    expect(text).toContain('No observations found matching "zebra-unicycle"');
  });
  it('rejects an anchor that is not an ID, and a call with neither anchor nor query', async () => {
    expect(await call('timeline', { anchor: 'not-a-number' })).toEqual({ text: 'Invalid timestamp: not-a-number', isError: true });
    const missing = await call('timeline', {});
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Must provide either "anchor" or "query" parameter');
  });
});

describe('get_observations', () => {
  it('returns the selected observation in full', async () => {
    const { text, isError } = await call('get_observations', { ids: [saved.id] });
    expect(isError).toBe(false);
    expect(text).toContain(`#${saved.id} — Authentication token expiry (tool-fixture)`);
    expect(text).toContain('Tokens expire after one hour.');
    expect(text).toContain('- Refresh happens on the client');
  });
  it('says none were found for an unknown ID or no IDs', async () => {
    expect((await call('get_observations', { ids: [999999] })).text).toBe('No selected observations found.');
    expect((await call('get_observations', { ids: [] })).text).toBe('No selected observations found.');
  });
  it('names ids when they are not a list', async () => {
    expect(await call('get_observations', { ids: 'nope' })).toEqual({ text: 'Argument "ids" must be a list; got "nope".', isError: true });
  });
});

describe('a wrong argument is named, never mistaken for an empty memory', () => {
  it('names a search limit or date that is not a number or a date, even when memories match', async () => {
    expect(await call('search', { query: 'authentication', limit: 'abc' }))
      .toEqual({ text: 'Argument "limit" must be a number; got "abc".', isError: true });
    const date = await call('search', { query: 'authentication', dateStart: 'not-a-date' });
    expect(date.isError).toBe(true);
    expect(date.text).toContain('Argument "dateStart" must be a date');
    expect((await call('search', { query: 'authentication', limit: '5' })).isError).toBe(false);
  });

  it('refuses a negative limit or offset', async () => {
    expect(await call('search', { query: 'authentication', limit: -5 }))
      .toEqual({ text: 'Argument "limit" must be 1 or more; got -5.', isError: true });
    expect(await call('search', { query: 'authentication', offset: -3 }))
      .toEqual({ text: 'Argument "offset" must be 0 or more; got -3.', isError: true });
  });

  it('refuses an unknown to-do status but keeps any status on the list itself', async () => {
    const bad = await call('work_state_write', { list: 'release', fields: { task: 'ship', status: 'sideways' } });
    expect(bad).toEqual({ text: 'A to-do item\'s "status" must be one of "todo", "doing", "done", "dropped"; got "sideways".', isError: true });
    expect((await call('work_state_write', { list: 'release', fields: { status: 'active' } })).isError).toBe(false);
    expect((await call('work_state_write', { list: 'release', fields: { task: null, status: 'active' } })).isError).toBe(false);
    expect((await call('work_state_write', { list: 'release', fields: { task: '', status: 'active' } })).isError).toBe(false);
  });

  it('refuses includeClosed that is neither true nor false', async () => {
    expect(await call('work_state_read', { includeClosed: 'maybe' }))
      .toEqual({ text: 'Argument "includeClosed" must be a boolean; got "maybe".', isError: true });
  });

  it('still takes a session or a time as a timeline anchor', async () => {
    const session = await call('timeline', { anchor: 'S999999' });
    expect(session.text).not.toContain('Argument "anchor"');
  });
});

describe('get_tool_uses', () => {
  it('returns the raw input and response of the selected tool call', async () => {
    const { text, isError } = await call('get_tool_uses', { ids: [toolUseId] });
    expect(isError).toBe(false);
    expect(text).toContain(`Tool #${toolUseId} — Read`);
    expect(text).toContain('Input:\nfile_path: src/auth.ts');
    expect(text).toContain('Response:\ncontent: export const ttl = 3600;');
  });
  it('says none were found for an unknown ID', async () => {
    expect(await call('get_tool_uses', { ids: [999999] })).toEqual({ text: 'No selected tool calls found.', isError: false });
  });
  it('surfaces the worker refusing a call without ids', async () => {
    const { text, isError } = await call('get_tool_uses', {});
    expect(isError).toBe(true);
    expect(text).toContain('Worker request failed (HTTP 400).');
  });
});

describe('work_state_write and work_state_read', () => {
  it('saves a to-do item and reads it back as still open', async () => {
    const written = await call('work_state_write', { list: 'release', fields: { task: 'Tag the build', status: 'doing' } });
    expect(written.isError).toBe(false);
    expect(written.text).toContain('Saved to "release"');
    expect(written.text).toContain('[doing] Tag the build');
    const read = await call('work_state_read', { list: 'release' });
    expect(read.isError).toBe(false);
    expect(read.text).toContain('- release');
    expect(read.text).toContain('[doing] Tag the build');
  });
  it('says nothing is open in a list that has no entries', async () => {
    const { text, isError } = await call('work_state_read', { list: 'empty-list' });
    expect(isError).toBe(false);
    expect(text).toContain('Nothing open in "empty-list"');
  });
  it('surfaces the worker refusing a write without fields or with a nested value', async () => {
    for (const args of [{ list: 'release' }, { list: 'release', fields: { nested: { a: 1 } } }]) {
      const { text, isError } = await call('work_state_write', args);
      expect(isError).toBe(true);
      expect(text).toContain('Worker request failed (HTTP 400).');
    }
  });
  it('says work state is off, for both tools, when the setting turns it off', async () => {
    settings.MEMINDEX_WORK_STATE_ENABLED = 'false';
    try {
      for (const name of ['work_state_write', 'work_state_read']) {
        expect(await call(name, { list: 'release', fields: { task: 'x' } })).toEqual({ text: 'Work state is turned off (MEMINDEX_WORK_STATE_ENABLED=false).', isError: true });
      }
      expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('work_state_read');
    } finally { useWorkerRuntime(); }
  });
});

describe('session_start_context', () => {
  it('asks the worker for the whole project chain and returns its text', async () => {
    injectQueries.length = 0;
    const { text, isError } = await call('session_start_context', { projects: ` ${PROJECT} , other `, full: true });
    expect(isError).toBe(false);
    expect(text).toBe(`# Recent context for ${PROJECT}\n#${saved.id} Authentication token expiry`);
    expect(injectQueries[0]).toMatchObject({ projects: `${PROJECT},other`, full: 'true' });
  });
  it('returns no text for a project with no context', async () => {
    const { text, isError } = await call('session_start_context', { project: 'no-such-project' });
    expect(isError).toBe(false);
    expect(text).toBe('');
  });
  it('requires a project', async () => {
    for (const args of [{}, { projects: ' , ' }, { projects: [] }]) {
      expect(await call('session_start_context', args)).toEqual({ text: 'session_start_context: "project" or "projects" is required', isError: true });
    }
  });
});

describe('server runtime observation tools', () => {
  it('observation_add saves to the server project', async () => {
    useServerRuntime();
    try {
      expect(await call('observation_add', { content: 'Rotate keys monthly.' })).toEqual({ text: 'Saved observation #memory-2. Project: server-project.', isError: false });
      expect(serverRequests.at(-1)).toMatchObject({ path: '/memories', body: { projectId: 'server-project', content: 'Rotate keys monthly.' } });
      expect(await call('observation_add', { content: '   ' })).toEqual({ text: 'Tool error: observation_add: "content" is required', isError: true });
    } finally { useWorkerRuntime(); }
  });
  it('observation_record_event records the event with a normalised platform', async () => {
    useServerRuntime();
    try {
      expect(await call('observation_record_event', { eventType: 'UserPromptSubmit', platformSource: 'Claude' })).toEqual({ text: 'Recorded event #event-1. Generation job job-1: queued.', isError: false });
      expect(serverRequests.at(-1)).toMatchObject({ path: '/events', body: { eventType: 'UserPromptSubmit', platformSource: 'claude', sourceType: 'api' } });
      expect(await call('observation_record_event', { eventType: '' })).toEqual({ text: 'Tool error: observation_record_event: "eventType" is required', isError: true });
    } finally { useWorkerRuntime(); }
  });
  it('observation_search lists matches, says when none match, and needs a query', async () => {
    useServerRuntime();
    try {
      const found = await call('observation_search', { query: 'rotation' });
      expect(found.text).toContain('#memory-1 — Key rotation (server-project)');
      expect((await call('observation_search', { query: 'nothing-matches' })).text).toBe('No matching memories found.');
      expect(await call('observation_search', {})).toEqual({ text: 'Tool error: observation_search: "query" is required', isError: true });
    } finally { useWorkerRuntime(); }
  });
  it('observation_context returns recalled context, or says none was found', async () => {
    useServerRuntime();
    try {
      const found = await call('observation_context', { query: 'rotation', limit: 2 });
      expect(found.text).toContain('Recalled context.');
      expect(found.text).toContain('Rotate the signing key monthly.');
      expect(serverRequests.at(-1)?.body).toMatchObject({ query: 'rotation', limit: 2, projectId: 'server-project' });
      expect((await call('observation_context', { query: 'nothing-matches' })).text).toBe('No selected observations found.');
    } finally { useWorkerRuntime(); }
  });
  it('observation_generation_status reports the job, a missing job, and needs a job id', async () => {
    useServerRuntime();
    try {
      expect(await call('observation_generation_status', { jobId: 'job-1' })).toEqual({ text: 'Generation job job-1: completed.', isError: false });
      expect(await call('observation_generation_status', { jobId: 'job-404' })).toEqual({ text: 'Server request failed (HTTP 404). Check the arguments and retry.', isError: true });
      expect(await call('observation_generation_status', {})).toEqual({ text: 'Tool error: observation_generation_status: "jobId" is required', isError: true });
    } finally { useWorkerRuntime(); }
  });
  it('says the server connection is incomplete when the API key is missing', async () => {
    useServerRuntime();
    settings.MEMINDEX_SERVER_API_KEY = '';
    try {
      const { text, isError } = await call('observation_search', { query: 'rotation' });
      expect(isError).toBe(true);
      expect(text).toContain('The server connection is incomplete.');
    } finally { useWorkerRuntime(); }
  });
  it('tells a worker-runtime caller to switch runtime', async () => {
    for (const name of ['observation_add', 'observation_record_event', 'observation_search', 'observation_context', 'observation_generation_status']) {
      const { text, isError } = await call(name, { content: 'x', eventType: 'x', query: 'x', jobId: 'x' });
      expect(isError).toBe(true);
      expect(text).toStartWith(`${name} requires MEMINDEX_RUNTIME=server.`);
    }
  });
});

describe('smart_search, smart_outline and smart_unfold', () => {
  nativeTest('smart_search finds a symbol, says when nothing matches, and stays inside the workspace', async () => {
    const found = await call('smart_search', { query: 'withCheckoutProjects', path: 'src/servers' });
    expect(found.isError).toBe(false);
    expect(found.text).toContain(`function withCheckoutProjects (${join('src', 'servers', 'checkout-search-scope.ts')}:3)`);
    expect((await call('smart_search', { query: 'zebraunicyclenothing', path: 'src/servers' })).text).toContain('No matching symbols or files found.');
    const outside = await call('smart_search', { query: 'x', path: '/etc' });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('resolves outside the workspace');
  });
  nativeTest('smart_outline folds a file, says when it cannot parse one, and stays inside the workspace', async () => {
    const outline = await call('smart_outline', { file_path: 'src/servers/checkout-search-scope.ts' });
    expect(outline.text).toContain('ƒ withCheckoutProjects [exported] (L3-13)');
    expect((await call('smart_outline', { file_path: 'tests/fixtures/memindex-issue-3712.md' })).text)
      .toBe('Could not parse tests/fixtures/memindex-issue-3712.md. File may use an unsupported language or be empty.');
    const outside = await call('smart_outline', { file_path: '/etc/hosts' });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('resolves outside the workspace');
  });
  nativeTest('smart_unfold shows one symbol, lists the others when the name is wrong, and stays inside the workspace', async () => {
    const unfolded = await call('smart_unfold', { file_path: 'src/servers/checkout-search-scope.ts', symbol_name: 'withCheckoutProjects' });
    expect(unfolded.text).toContain("return { ...args, projects: checkout.allProjects };");
    expect((await call('smart_unfold', { file_path: 'src/servers/checkout-search-scope.ts', symbol_name: 'nothingHere' })).text)
      .toBe('Symbol "nothingHere" not found in src/servers/checkout-search-scope.ts.\n\nAvailable symbols:\n  - withCheckoutProjects (function)');
    const outside = await call('smart_unfold', { file_path: '/etc/hosts', symbol_name: 'x' });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('resolves outside the workspace');
  });
});

describe('knowledge corpus tools', () => {
  it('list_corpora says there are none, then lists a built corpus; extra arguments are ignored', async () => {
    corpora.clear();
    expect(await call('list_corpora', { unused: 1 })).toEqual({ text: 'No knowledge corpora found.', isError: false });
    await call('build_corpus', { name: 'auth', description: 'Auth notes', project: PROJECT });
    const listed = await call('list_corpora');
    expect(listed.text).toContain('Knowledge corpora (1 of 1):');
    expect(listed.text).toContain('auth — 1 observations; 40 estimated tokens; not primed');
  });
  it('build_corpus builds a corpus and refuses one without a name', async () => {
    corpora.clear();
    const built = await call('build_corpus', { name: 'auth', description: 'Auth notes', project: PROJECT });
    expect(built.isError).toBe(false);
    expect(built.text).toContain('Corpus ready.');
    expect(built.text).toContain('Use prime_corpus before querying.');
    const unnamed = await call('build_corpus', {});
    expect(unnamed.isError).toBe(true);
    expect(unnamed.text).toContain('Worker request failed (HTTP 400).');
  });
  for (const name of ['prime_corpus', 'reprime_corpus', 'rebuild_corpus'] as const) {
    it(`${name} works on a built corpus, reports a missing one, and needs a name`, async () => {
      await call('build_corpus', { name: 'auth', description: 'Auth notes' });
      const done = await call(name, { name: 'auth' });
      expect(done.isError).toBe(false);
      expect(done.text).toBe(name === 'rebuild_corpus'
        ? 'Corpus ready.\nauth — 1 observations; 40 estimated tokens; not primed\nAuth notes\nUse prime_corpus before querying.'
        : 'Corpus auth primed. Use query_corpus to ask a question.');
      const missing = await call(name, { name: 'missing' });
      expect(missing.isError).toBe(true);
      expect(missing.text).toContain('Corpus "missing" not found');
      expect(await call(name, {})).toEqual({ text: 'Tool execution failed: Missing required argument: name', isError: true });
    });
  }
  it('query_corpus answers a question, reports a missing corpus, and needs a name and a question', async () => {
    await call('build_corpus', { name: 'auth', description: 'Auth notes' });
    await call('prime_corpus', { name: 'auth' });
    expect(await call('query_corpus', { name: 'auth', question: 'How long do tokens last?' }))
      .toEqual({ text: 'Corpus answer:\n\nTokens last one hour (asked: How long do tokens last?)', isError: false });
    expect((await call('query_corpus', { name: 'missing', question: 'x' })).text).toContain('Corpus "missing" not found');
    expect(await call('query_corpus', { question: 'x' })).toEqual({ text: 'Tool execution failed: Missing required argument: name', isError: true });
    const noQuestion = await call('query_corpus', { name: 'auth' });
    expect(noQuestion.isError).toBe(true);
    expect(noQuestion.text).toContain('Worker request failed (HTTP 400).');
  });
});
