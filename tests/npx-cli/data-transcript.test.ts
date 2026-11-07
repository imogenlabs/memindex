import { describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join, relative } from 'path';
import { createCliFixture } from './data-cli-fixture.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { identityProofFor } from '../helpers/worker-identity.js';

const SESSION = '11111111-2222-4333-8444-555555555555';
const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

function transcriptFixture(fixture: ReturnType<typeof createCliFixture>) {
  const projects = join(fixture.home, '.claude', 'projects');
  const project = join(projects, 'fixture-project');
  const subagents = join(project, SESSION, 'subagents');
  mkdirSync(subagents, { recursive: true });
  const base = { sessionId: SESSION, cwd: fixture.cwd, isSidechain: false, userType: 'external' };
  const at = (minute: number) => `2026-10-14T12:${String(minute).padStart(2, '0')}:00.000Z`;
  const messages = [
    { ...base, type: 'user', uuid: 'turn-one', timestamp: at(0), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: 'Read the fixture' } },
    { ...base, type: 'assistant', timestamp: at(1), message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: join(fixture.cwd, 'input.txt') } }] } },
    { ...base, type: 'user', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_read', content: 'original bytes' }] }, toolUseResult: { type: 'text', file: { filePath: join(fixture.cwd, 'input.txt') } } },
    { ...base, type: 'assistant', timestamp: at(4), message: { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'Read completed.' }] } },
    { ...base, type: 'user', uuid: 'turn-two', timestamp: at(5), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: 'Explain the result' } },
    { ...base, type: 'assistant', timestamp: at(6), message: { id: 'a3', role: 'assistant', content: [{ type: 'text', text: 'The fixture is unchanged.' }] } },
  ];
  writeFileSync(join(project, `${SESSION}.jsonl`), messages.map(row => JSON.stringify(row)).join('\n') + '\nnot json\n');
  writeFileSync(join(subagents, 'agent-fixture.jsonl'), [
    { ...base, isSidechain: true, agentId: 'fixture', type: 'user', timestamp: at(1), message: { role: 'user', content: 'Inspect a file' } },
    { ...base, isSidechain: true, agentId: 'fixture', type: 'assistant', timestamp: at(2), message: { id: 's1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Read', input: { file_path: 'input.txt' } }] } },
    { ...base, isSidechain: true, agentId: 'fixture', type: 'user', timestamp: at(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_agent', content: 'original bytes' }] } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(subagents, 'agent-fixture.meta.json'), JSON.stringify({ agentType: 'general-purpose' }));
  writeFileSync(join(fixture.cwd, 'input.txt'), 'original bytes\n');
  return { projects, snapshot: snapshot(projects), input: readFileSync(join(fixture.cwd, 'input.txt')) };
}

function snapshot(directory: string): Record<string, string> {
  if (!existsSync(directory)) return {};
  return Object.fromEntries(readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = join(entry.parentPath, entry.name);
      return [relative(directory, file), readFileSync(file).toString('base64')];
    }).sort(([left], [right]) => left.localeCompare(right)));
}

function recordingWorker(data: string, failReads = false, extraRoute?: (request: Request) => Promise<Response>) {
  const prompts: Array<{ prompt_text: string; created_at_epoch: number }> = [];
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const mutations: string[] = [];
  const spool = join(data, 'state', 'hook-spool');
  const accepted = join(data, 'fixture-accepted-spool');
  const drain = () => {
    if (!existsSync(spool)) return;
    mkdirSync(accepted, { recursive: true });
    for (const name of readdirSync(spool).filter(name => name.endsWith('.json')).sort()) {
      events.push(JSON.parse(readFileSync(join(spool, name), 'utf8')));
      renameSync(join(spool, name), join(accepted, `${events.length}-${name}`));
    }
  };
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === 'POST') mutations.push(path);
      if (path === '/api/health') return Response.json({ version, ...identityProofFor(request.url, data) });
      if (path === '/api/ready') return new Response('event: phase\ndata: {"phase":"ready"}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      if (path === '/api/prompts') return failReads ? new Response('unavailable', { status: 503 }) : Response.json({ items: prompts, hasMore: false });
      if (path === '/api/tool-uses') return Response.json({ toolUses: events.filter(event => event.kind === 'observation').map(event => ({ tool_use_id: event.payload.toolUseId })) });
      if (path === '/api/observations') return Response.json({ items: [] });
      if (path === '/api/sessions/init') {
        const payload = await request.json() as { contentSessionId: string; prompt: string };
        if (payload.contentSessionId !== SESSION) return new Response('wrong session', { status: 400 });
        prompts.push({ prompt_text: payload.prompt, created_at_epoch: Date.now() });
        return Response.json({ sessionDbId: 1, promptNumber: prompts.length });
      }
      if (path === '/api/processing-status' || path === '/api/spool/nudge') {
        drain();
        return Response.json({ queueDepth: 0 });
      }
      return extraRoute ? extraRoute(request) : new Response('unexpected route', { status: 404 });
    },
  });
  return { prompts, events, mutations, drain, stop: () => server.stop(true), env: { MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: String(server.port) } };
}

describe('cli transcript data safety', () => {
  it('imports real transcripts and subagent tool uses once, preserving every source byte', async () => {
    const fixture = createCliFixture();
    const source = transcriptFixture(fixture);
    const worker = recordingWorker(fixture.data);
    try {
      const args = ['transcript', 'import', '--project-dir', relative(fixture.cwd, source.projects)];
      const result = await fixture.run(args, worker.env);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Sent 2 prompts, 2 tool uses and 2 summaries');
      worker.drain();
      expect(worker.prompts.map(row => row.prompt_text)).toEqual(['Read the fixture', 'Explain the result']);
      expect(worker.events.filter(event => event.kind === 'observation').map(event => event.payload.toolUseId).sort()).toEqual(['toolu_agent', 'toolu_read']);
      expect(worker.events.filter(event => event.kind === 'summarize').map(event => event.payload.lastAssistantMessage).sort()).toEqual(['Read completed.', 'The fixture is unchanged.']);
      const ledger = join(fixture.data, 'state', 'transcript-import', `${SESSION}.json`);
      const beforeRepeat = readFileSync(ledger);
      expect(JSON.parse(beforeRepeat.toString()).prompts).toEqual(['turn-one', 'turn-two']);
      expect(JSON.parse(beforeRepeat.toString()).summaries).toEqual(['turn-one', 'turn-two']);
      const count = worker.events.length;
      const repeat = await fixture.run(args, worker.env);
      worker.drain();
      expect(repeat.code).toBe(0);
      expect(repeat.stdout).toContain('Sent 0 prompts, 0 tool uses and 0 summaries');
      expect(worker.prompts).toHaveLength(2);
      expect(worker.events).toHaveLength(count);
      expect(readFileSync(ledger)).toEqual(beforeRepeat);
      expect(snapshot(source.projects)).toEqual(source.snapshot);
      expect(readFileSync(join(fixture.cwd, 'input.txt'))).toEqual(source.input);
    } finally {
      worker.stop();
      fixture.dispose();
    }
  }, 30_000);

  it('previews the real transcript without sending events or creating an import ledger', async () => {
    const fixture = createCliFixture();
    const source = transcriptFixture(fixture);
    const worker = recordingWorker(fixture.data);
    try {
      const result = await fixture.run(['transcript', 'import', '--project-dir', source.projects, '--dry-run'], worker.env);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Would send 2 prompts, 2 tool uses and 2 summaries');
      expect(worker.mutations).toEqual([]);
      expect(existsSync(join(fixture.data, 'state', 'transcript-import'))).toBe(false);
      expect(existsSync(join(fixture.data, 'state', 'hook-spool'))).toBe(false);
      expect(snapshot(source.projects)).toEqual(source.snapshot);
    } finally {
      worker.stop();
      fixture.dispose();
    }
  }, 30_000);

  it('does nothing for an empty folder or an excluded time window', async () => {
    const fixture = createCliFixture();
    const source = transcriptFixture(fixture);
    const empty = join(fixture.root, 'empty-transcripts');
    mkdirSync(empty);
    const worker = recordingWorker(fixture.data);
    try {
      for (const args of [
        ['transcript', 'import', '--project-dir', empty],
        ['transcript', 'import', '--project-dir', source.projects, '--until', '2020-01-01T00:00:00Z'],
      ]) {
        const result = await fixture.run(args, worker.env);
        expect(result.code).toBe(0);
        expect(result.stdout).toContain('Sent 0 prompts, 0 tool uses and 0 summaries');
      }
      expect(worker.mutations).toEqual([]);
      expect(existsSync(join(fixture.data, 'state', 'transcript-import'))).toBe(false);
      expect(snapshot(source.projects)).toEqual(source.snapshot);
    } finally {
      worker.stop();
      fixture.dispose();
    }
  }, 30_000);

  it('refuses unreadable worker history before writing or sending anything', async () => {
    const fixture = createCliFixture();
    const source = transcriptFixture(fixture);
    const worker = recordingWorker(fixture.data, true);
    try {
      const result = await fixture.run(['transcript', 'import', '--project-dir', source.projects], worker.env);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('could not read what the worker already holds');
      expect(worker.mutations).toEqual([]);
      expect(existsSync(join(fixture.data, 'state', 'transcript-import'))).toBe(false);
      expect(existsSync(join(fixture.data, 'state', 'hook-spool'))).toBe(false);
      expect(snapshot(source.projects)).toEqual(source.snapshot);
    } finally {
      worker.stop();
      fixture.dispose();
    }
  }, 30_000);

  it('rejects a missing source, invalid dates and unknown flags without changing source files', async () => {
    const fixture = createCliFixture();
    const source = transcriptFixture(fixture);
    try {
      const missing = await fixture.run(['transcript', 'import', '--project-dir', join(fixture.root, 'missing')]);
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain('no transcripts folder');
      for (const tail of [['--since', 'yesterday'], ['--unknown'], ['--since', '2026-10-15', '--until', '2026-10-14']]) {
        const result = await fixture.run(['transcript', 'import', '--project-dir', source.projects, ...tail]);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('Usage:');
      }
      expect(existsSync(join(fixture.data, 'state', 'transcript-import'))).toBe(false);
      expect(snapshot(source.projects)).toEqual(source.snapshot);
    } finally {
      fixture.dispose();
    }
  }, 30_000);
});

function seedProjectData(data: string) {
  const store = new SessionStore(join(data, 'memindex.db'));
  for (const project of ['frontend', 'unrelated']) {
    const memory = `memory-${project}`;
    const id = store.createSDKSession(`content-${project}`, project, 'Preserve this prompt');
    store.ensureMemorySessionIdRegistered(id, memory);
    store.importObservation({
      memory_session_id: memory, project, type: 'discovery', text: 'Keep the original prose',
      title: `Work in ${project}`, subtitle: null, facts: null, narrative: 'Keep the original prose',
      concepts: null, files_read: null, files_modified: null, prompt_number: 1, discovery_tokens: 0,
      created_at: '2026-10-14T12:00:00.000Z', created_at_epoch: 1_792_001_600_000,
    });
    store.storeSummary(memory, project, {
      request: 'Preserve this request', investigated: 'Investigated', learned: 'Learned',
      completed: 'Completed', next_steps: 'Continue', notes: null,
    }, 1, 0, 1_792_001_600_000);
  }
  store.close();
}

function projectRows(data: string) {
  const store = new SessionStore(join(data, 'memindex.db'));
  try {
    return {
      observations: store.db.query('SELECT * FROM observations ORDER BY id').all() as Array<Record<string, unknown>>,
      summaries: store.db.query('SELECT * FROM session_summaries ORDER BY id').all() as Array<Record<string, unknown>>,
      sessions: store.db.query('SELECT * FROM sdk_sessions ORDER BY id').all(),
    };
  } finally { store.close(); }
}

describe('cli project data safety', () => {
  it('previews, merges and repeats without rewriting source prose or unrelated projects', async () => {
    const fixture = createCliFixture();
    seedProjectData(fixture.data);
    const original = projectRows(fixture.data);
    const env = { MEMINDEX_CHROMA_ENABLED: 'false' };
    try {
      const preview = await fixture.run(['project', 'merge', 'frontend', 'work', '--dry-run'], env);
      expect(preview.code).toBe(0);
      expect(preview.stdout).toMatch(/Observations merged:\s+1/);
      expect(preview.stdout).toMatch(/Summaries merged:\s+1/);
      expect(projectRows(fixture.data)).toEqual(original);
      const applied = await fixture.run(['project', 'merge', 'frontend', 'work'], env);
      expect(applied.code).toBe(0);
      expect(applied.stdout).toContain('(applied)');
      const merged = projectRows(fixture.data);
      expect(merged.sessions).toEqual(original.sessions);
      const nextRevision = ([...original.observations, ...original.summaries]
        .filter(row => row.project === 'frontend')
        .reduce((maximum, row) => BigInt(String(row.sync_rev)) > maximum ? BigInt(String(row.sync_rev)) : maximum, 0n) + 1n).toString();
      for (const table of ['observations', 'summaries'] as const) {
        expect(merged[table]).toEqual(original[table].map(row => row.project === 'frontend'
          ? { ...row, merged_into_project: 'work', sync_rev: nextRevision, synced_at: row.origin_device_id === null ? null : row.synced_at }
          : row));
      }
      for (const from of ['frontend', 'missing-project']) {
        const repeat = await fixture.run(['project', 'merge', from, 'work'], env);
        expect(repeat.code).toBe(0);
        expect(repeat.stdout).toMatch(/Observations merged:\s+0/);
        expect(repeat.stdout).toMatch(/Summaries merged:\s+0/);
        expect(projectRows(fixture.data)).toEqual(merged);
      }
    } finally { fixture.dispose(); }
  }, 30_000);

  it('rolls back every row if a summary write fails and rejects invalid merge inputs', async () => {
    const fixture = createCliFixture();
    seedProjectData(fixture.data);
    const store = new SessionStore(join(fixture.data, 'memindex.db'));
    store.db.run("CREATE TRIGGER reject_summary_merge BEFORE UPDATE OF merged_into_project ON session_summaries BEGIN SELECT RAISE(ABORT, 'summary write refused'); END");
    store.close();
    const original = projectRows(fixture.data);
    try {
      const failed = await fixture.run(['project', 'merge', 'frontend', 'work'], { MEMINDEX_CHROMA_ENABLED: 'false' });
      expect(failed.code).toBe(1);
      expect(failed.stderr).toContain('summary write refused');
      expect(projectRows(fixture.data)).toEqual(original);
      for (const args of [['project', 'merge'], ['project', 'merge', 'work', 'work']]) {
        expect((await fixture.run(args)).code).toBe(1);
        expect(projectRows(fixture.data)).toEqual(original);
      }
    } finally { fixture.dispose(); }
  }, 30_000);
});

describe('cli memory data safety', () => {
  it('stores actual notes through the real ingest route once and preserves source files', async () => {
    const fixture = createCliFixture();
    const projects = join(fixture.home, '.claude', 'projects');
    const memory = join(projects, 'fixture-project', 'memory');
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, 'topic.md'), '# Retain this note\n\nOriginal memory prose.\n');
    writeFileSync(join(memory, 'MEMORY.md'), '# Index\n- [Topic](topic.md)\n');
    const original = snapshot(projects);
    const script = join(fixture.root, 'memory-worker.ts');
    const modulePath = (name: string) => JSON.stringify(new URL(`../../${name}`, import.meta.url).pathname);
    writeFileSync(script, [
      `import express from ${JSON.stringify(require.resolve('express'))};`,
      `import { SessionStore } from ${modulePath('src/services/sqlite/SessionStore.ts')};`,
      `import { MemoryIngestRoutes } from ${modulePath('src/services/worker/http/routes/MemoryIngestRoutes.ts')};`,
      `const store = new SessionStore(${JSON.stringify(join(fixture.data, 'memindex.db'))});`,
      'const app = express(); app.use(express.json());',
      `import { getOrCreateWorkerSecret, isWorkerChallenge, workerIdentityProof } from ${modulePath('src/shared/worker-auth.ts')};`,
      `app.get('/api/health', (req, res) => { const challenge = req.query.challenge; res.json({ version: ${JSON.stringify(version)}, ...(isWorkerChallenge(challenge) ? { proof: workerIdentityProof(getOrCreateWorkerSecret(${JSON.stringify(fixture.data)}), challenge) } : {}) }); });`,
      `app.get('/api/ready', (_req, res) => res.type('text/event-stream').end('event: phase\\ndata: {"phase":"ready"}\\n\\n'));`,
      'new MemoryIngestRoutes({ getSessionStore: () => store, getChromaSync: () => null, getCloudSync: () => null }).setupRoutes(app);',
      `const server = app.listen(0, '127.0.0.1', () => console.log('PORT=' + server.address().port));`,
    ].join('\n'));
    const child = Bun.spawn([process.execPath, script], {
      cwd: fixture.cwd, env: { ...fixture.env, NODE_PATH: process.env.NODE_PATH ?? '' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    const errors = new Response(child.stderr).text();
    const guard = setTimeout(() => child.kill(), 30_000);
    try {
      let port: string | undefined;
      let output = '';
      for await (const chunk of child.stdout) {
        output += new TextDecoder().decode(chunk);
        port = /^PORT=(\d+)$/m.exec(output)?.[1];
        if (port) break;
      }
      if (!port) throw new Error(`Memory route did not start: ${await errors}`);
      const env = { MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: port };
      const args = ['memory', 'ingest', '--source', relative(fixture.cwd, memory)];
      const first = await fixture.run(args, env);
      expect(first.code).toBe(0);
      expect(first.stdout).toContain('1 stored, 0 already-imported');
      const stored = projectRows(fixture.data);
      expect(stored.observations).toHaveLength(1);
      expect(stored.observations[0].title).toBe('Retain this note');
      expect(stored.observations[0].narrative).toBe('# Retain this note\n\nOriginal memory prose.\n');
      const repeat = await fixture.run(args, env);
      expect(repeat.code).toBe(0);
      expect(repeat.stdout).toContain('0 stored, 1 already-imported');
      expect(projectRows(fixture.data)).toEqual(stored);
      const empty = join(projects, 'empty', 'memory');
      mkdirSync(empty, { recursive: true });
      const noOp = await fixture.run(['memory', 'ingest', '--source', empty], env);
      expect(noOp.code).toBe(0);
      expect(noOp.stdout).toContain('0 stored, 0 already-imported');
      const refused = await fixture.run(['memory', 'ingest', '--source', fixture.cwd], env);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('outside it');
      expect(projectRows(fixture.data)).toEqual(stored);
      expect(snapshot(projects)).toEqual(original);
    } finally {
      clearTimeout(guard);
      child.kill();
      await child.exited;
      await errors;
      fixture.dispose();
    }
  }, 30_000);

  it('previews actual notes, handles an empty source, and refuses sources outside its temp Claude directory', async () => {
    const fixture = createCliFixture();
    const projects = join(fixture.home, '.claude', 'projects');
    const project = join(projects, 'fixture-project');
    const memory = join(project, 'memory');
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(project, 'session.jsonl'), JSON.stringify({ cwd: fixture.cwd, type: 'user', message: { content: 'A transcript is not a note' } }) + '\n');
    writeFileSync(join(memory, 'MEMORY.md'), '# Index\n- [Topic](topic.md)\n');
    writeFileSync(join(memory, 'topic.md'), '# Keep this knowledge\n\nThe source must stay byte-for-byte identical.\n');
    const original = snapshot(projects);
    try {
      const preview = await fixture.run(['memory', 'ingest', '--source', relative(fixture.cwd, memory), '--dry-run']);
      expect(preview.code).toBe(0);
      expect(preview.stdout).toContain('1 files → 1 obs');
      expect(preview.stdout).toContain('index skipped');
      expect(preview.stdout).toContain('mechanical store');
      expect(snapshot(projects)).toEqual(original);
      expect(existsSync(join(fixture.data, 'memindex.db'))).toBe(false);
      const empty = join(projects, 'empty', 'memory');
      mkdirSync(empty, { recursive: true });
      const noOp = await fixture.run(['memory', 'ingest', '--source', empty, '--dry-run']);
      expect(noOp.code).toBe(0);
      expect(noOp.stdout).toMatch(/0.*(?:files|notes)/);
      for (const source of [fixture.cwd, join(fixture.root, 'missing-notes')]) {
        const failed = await fixture.run(['memory', 'ingest', '--source', source, '--dry-run']);
        expect(failed.code).toBe(1);
        expect(snapshot(projects)).toEqual(original);
      }
      expect(existsSync(join(fixture.data, 'memindex.db'))).toBe(false);
    } finally { fixture.dispose(); }
  }, 30_000);

  it('reports a refused ingest without changing notes or creating a database', async () => {
    const fixture = createCliFixture();
    const source = transcriptFixture(fixture);
    const worker = recordingWorker(fixture.data, false, async () => new Response('cannot store notes', { status: 503 }));
    try {
      const failed = await fixture.run(['memory', 'ingest', '--source', source.projects], worker.env);
      expect(failed.code).toBe(1);
      expect(failed.stderr).toContain('Memory ingest failed: HTTP 503');
      expect(worker.mutations).toEqual(['/api/memory/ingest']);
      expect(snapshot(source.projects)).toEqual(source.snapshot);
      expect(existsSync(join(fixture.data, 'memindex.db'))).toBe(false);
    } finally {
      worker.stop();
      fixture.dispose();
    }
  }, 30_000);
});
