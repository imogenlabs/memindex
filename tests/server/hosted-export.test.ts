// SPDX-License-Identifier: Apache-2.0
//
// AMEM-70: GET /v1/export, row by row. The route census and the role matrix
// in tenant-isolation.test.ts cover who may call it; this suite checks what
// each caller gets: their team's memory and nothing else, only their
// project's for a project-limited key, mapped into the export format, and a
// file that `memindex import` takes whole into an empty MemIndex.
//
// Postgres-gated like the other server tests: set MEMINDEX_TEST_POSTGRES_URL.

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import pg from 'pg';
import { ServerService } from '../../src/server/runtime/ServerService.js';
import {
  DisabledServerGenerationWorkerManager,
  DisabledServerQueueManager,
} from '../../src/server/runtime/types.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresStorageRepositories,
} from '../../src/storage/postgres/index.js';
import { logger } from '../../src/utils/logger.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { importExistingMemory } from '../../src/services/import/memory-import.js';
import { createIsolatedSchema, dropSchema, newApiKey, poolForSchema } from '../sdk/pg-isolation.js';
import { makeTempDir, removeTempDir } from '../import/fixtures.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;

type Line = { format?: string; version?: number; project?: string | null; counts?: Record<string, number>; kind?: string; row?: Record<string, any> };

describe('GET /v1/export (AMEM-70)', () => {
  if (!DATABASE_URL) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let schemaName: string;
  let dbPool: pg.Pool;
  let servicePool: pg.Pool;
  let repos: PostgresStorageRepositories;
  let service: ServerService;
  let base: string;
  const spies: ReturnType<typeof spyOn>[] = [];
  const keys: Record<'team' | 'p1' | 'viewerRead' | 'otherTeam', string> = { team: '', p1: '', viewerRead: '', otherTeam: '' };
  let twinSessionId = '';
  const ids = { teamA: '', p1: '', p2: '', teamBProject: '', session: '' };

  async function get(path: string, key: string): Promise<{ status: number; text: string; headers: Headers }> {
    const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    return { status: res.status, text: await res.text(), headers: res.headers };
  }

  function parse(text: string): Line[] {
    return text.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as Line);
  }

  function tally(lines: Line[]): Record<string, number> {
    const rows = lines.slice(1);
    const n = (kind: string) => rows.filter(line => line.kind === kind).length;
    return { sessions: n('session'), prompts: n('prompt'), observations: n('observation'), summaries: n('summary') };
  }

  beforeAll(async () => {
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      spies.push(spyOn(logger, level).mockImplementation(() => {}));
    }
    schemaName = await createIsolatedSchema(DATABASE_URL!, 'amem70');
    dbPool = poolForSchema(DATABASE_URL!, schemaName);
    servicePool = poolForSchema(DATABASE_URL!, schemaName);
    await bootstrapServerPostgresSchema(dbPool);
    repos = createPostgresStorageRepositories(dbPool);
    service = new ServerService({
      graph: {
        runtime: 'server-beta',
        postgres: {
          pool: servicePool as never,
          bootstrap: { initialized: true, schemaVersion: 1, appliedAt: new Date().toISOString() },
        },
        authMode: 'api-key',
        queueManager: new DisabledServerQueueManager('hosted export test'),
        generationWorkerManager: new DisabledServerGenerationWorkerManager('hosted export test'),
      },
      port: 0,
      host: '127.0.0.1',
      persistRuntimeState: false,
    });
    await service.start();
    base = `http://127.0.0.1:${service.getRuntimeState().port}`;

    const mint = async (teamId: string, actorId: string, scopes: string[], projectId: string | null = null) => {
      const key = newApiKey();
      await repos.auth.createApiKey({ keyHash: key.hash, teamId, projectId, actorId, scopes });
      return key.raw;
    };

    const teamA = await repos.teams.create({ name: 'export-a' });
    await repos.teams.addMember({ teamId: teamA.id, userId: 'owner-a', role: 'owner' });
    await repos.teams.addMember({ teamId: teamA.id, userId: 'viewer-a', role: 'viewer' });
    const p1 = await repos.projects.create({ teamId: teamA.id, name: 'a-p1' });
    const p2 = await repos.projects.create({ teamId: teamA.id, name: 'a-p2' });
    const session = await repos.sessions.create({
      projectId: p1.id, teamId: teamA.id, externalSessionId: 'content-s1', contentSessionId: 'content-s1',
      platformSource: 'cursor', metadata: { project: 'folder-x', prompt: 'Fix the flaky login' },
    });
    await repos.observations.create({
      projectId: p1.id, teamId: teamA.id, serverSessionId: session.id, kind: 'discovery',
      content: 'canary-o1 the cache warms on boot',
      metadata: { title: 'Cache warms on boot', facts: ['fills at boot'], concepts: ['how-it-works'], project: 'folder-x' },
    });
    await repos.observations.create({
      projectId: p1.id, teamId: teamA.id, serverSessionId: session.id, kind: 'summary',
      content: 'canary-sum summary text', metadata: { request: 'Speed up login', learned: 'Cache the tokens', files_read: ['src/login.ts'], project: 'folder-x' },
    });
    // The same agent session id in another project: it must stay its own
    // session, in every export, whatever its scope.
    const twin = await repos.sessions.create({
      projectId: p2.id, teamId: teamA.id, externalSessionId: 'content-s1', contentSessionId: 'content-s1',
      platformSource: 'cursor', metadata: {},
    });
    twinSessionId = twin.id;
    // A memory saved with no session.
    await repos.observations.create({ projectId: p2.id, teamId: teamA.id, kind: 'manual', content: 'canary-o3 remembered by hand' });

    const teamB = await repos.teams.create({ name: 'export-b' });
    await repos.teams.addMember({ teamId: teamB.id, userId: 'owner-b', role: 'owner' });
    const bProject = await repos.projects.create({ teamId: teamB.id, name: 'b-p1' });
    await repos.observations.create({ projectId: bProject.id, teamId: teamB.id, kind: 'discovery', content: 'canary-b never leaves team b' });
    // An observation a subagent's event produced: its provenance goes with it.
    const subagentEvent = await repos.agentEvents.create({
      projectId: bProject.id, teamId: teamB.id, sourceAdapter: 'api', sourceEventId: 'sub-event-1',
      eventType: 'tool_use', payload: { agentId: 'sub-1', agentType: 'Explore' }, occurredAt: new Date(),
    });
    const fromSubagent = await repos.observations.create({ projectId: bProject.id, teamId: teamB.id, kind: 'discovery', content: 'found by a subagent' });
    await repos.observationSources.addSource({
      observationId: fromSubagent.id, projectId: bProject.id, teamId: teamB.id, sourceType: 'agent_event', sourceId: subagentEvent.id,
    });

    keys.team = await mint(teamA.id, 'owner-a', ['memories:read', 'memories:write']);
    keys.p1 = await mint(teamA.id, 'owner-a', ['memories:read', 'memories:write'], p1.id);
    keys.viewerRead = await mint(teamA.id, 'viewer-a', ['memories:read']);
    keys.otherTeam = await mint(teamB.id, 'owner-b', ['memories:read']);
    Object.assign(ids, { teamA: teamA.id, p1: p1.id, p2: p2.id, teamBProject: bProject.id, session: session.id });
  }, 60_000);

  afterAll(async () => {
    await service?.stop();
    await dbPool?.end();
    await dropSchema(DATABASE_URL!, schemaName);
    spies.forEach(s => s.mockRestore());
  });

  it('a team key gets all of its team\'s memory, mapped into the export format, and nothing of another team', async () => {
    const res = await get('/v1/export', keys.team);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const lines = parse(res.text);
    expect(lines[0]).toMatchObject({ format: 'memindex-export', version: 1, project: null });
    // The unsessioned memory gets a minimal session of its own.
    expect(lines[0]!.counts).toEqual({ sessions: 3, prompts: 1, observations: 2, summaries: 1 });
    expect(tally(lines)).toEqual(lines[0]!.counts!);
    expect(res.text).not.toContain('canary-b');

    const row = (kind: string, pick: (r: Record<string, any>) => boolean = () => true) =>
      lines.find(line => line.kind === kind && pick(line.row!))!.row!;
    expect(row('session', r => r.memory_session_id === ids.session)).toMatchObject({
      content_session_id: `content-s1:${ids.session}`, project: 'folder-x', platform_source: 'cursor',
      user_prompt: 'Fix the flaky login', status: 'completed',
    });
    expect(row('session', r => r.memory_session_id === twinSessionId)).toMatchObject({ content_session_id: `content-s1:${twinSessionId}`, project: 'a-p2' });
    expect(row('prompt')).toMatchObject({ content_session_id: `content-s1:${ids.session}`, platform_source: 'cursor', prompt_number: 1, prompt_text: 'Fix the flaky login' });
    expect(row('observation', r => r.type === 'discovery')).toMatchObject({
      memory_session_id: ids.session, project: 'folder-x', title: 'Cache warms on boot',
      facts: ['fills at boot'], concepts: ['how-it-works'], text: 'canary-o1 the cache warms on boot',
    });
    expect(row('summary')).toMatchObject({ memory_session_id: ids.session, request: 'Speed up login', learned: 'Cache the tokens',
      // Saved text the parts do not already say is kept.
      notes: 'canary-sum summary text',
      files_read: ['src/login.ts'],
    });
    expect(row('observation', r => r.type === 'manual')).toMatchObject({ memory_session_id: `hosted-project-${ids.p2}`, project: 'a-p2' });
    expect(row('session', r => r.memory_session_id === `hosted-project-${ids.p2}`)).toMatchObject({ project: 'a-p2' });
  });

  it('a project-limited key gets only its project', async () => {
    const res = await get('/v1/export', keys.p1);
    expect(res.status).toBe(200);
    const lines = parse(res.text);
    expect(lines[0]!.counts).toEqual({ sessions: 1, prompts: 1, observations: 1, summaries: 1 });
    expect(res.text).not.toContain('canary-o3');
  });

  it('narrows to one hosted project or one folder, and refuses a project the key may not read', async () => {
    const p2 = parse((await get(`/v1/export?projectId=${ids.p2}`, keys.team)).text);
    expect(p2[0]!.counts).toEqual({ sessions: 2, prompts: 0, observations: 1, summaries: 0 });
    // The twin keeps the id it has in the whole team's export.
    expect(p2.find(line => line.kind === 'session' && line.row!.memory_session_id === twinSessionId)!.row!.content_session_id)
      .toBe(`content-s1:${twinSessionId}`);

    const folder = parse((await get('/v1/export?project=folder-x', keys.team)).text);
    expect(folder[0]).toMatchObject({ project: 'folder-x', counts: { sessions: 1, prompts: 1, observations: 1, summaries: 1 } });
    const folderUpper = parse((await get('/v1/export?project=FOLDER-X', keys.team)).text);
    expect(folderUpper[0]!.counts).toEqual({ sessions: 1, prompts: 1, observations: 1, summaries: 1 });

    expect((await get(`/v1/export?projectId=${ids.teamBProject}`, keys.team)).status).toBe(404);
    expect((await get(`/v1/export?projectId=${ids.p2}`, keys.p1)).status).toBe(403);
    const otherTeam = await get('/v1/export', keys.otherTeam);
    expect(otherTeam.status).toBe(200);
    expect(otherTeam.text).not.toContain('canary-o1');
    const subagentRow = parse(otherTeam.text).find(line => line.row?.text === 'found by a subagent')!.row!;
    expect(subagentRow).toMatchObject({ agent_id: 'sub-1', agent_type: 'Explore' });
  });

  it('a read-only member with a read-only key may export', async () => {
    const res = await get('/v1/export', keys.viewerRead);
    expect(res.status).toBe(200);
    expect(parse(res.text)[0]!.counts).toEqual({ sessions: 3, prompts: 1, observations: 2, summaries: 1 });
  });

  it('records the export in the audit log', async () => {
    await get('/v1/export', keys.team);
    // Written once the export's connection is released, just after the response ends.
    const deadline = Date.now() + 5000;
    let rows: Array<{ details: Record<string, unknown> }> = [];
    while (rows.length === 0 && Date.now() < deadline) {
      rows = (await dbPool.query(`SELECT details FROM audit_log WHERE team_id = $1 AND action = 'memory.exported'`, [ids.teamA])).rows;
      if (rows.length === 0) await Bun.sleep(50);
    }
    expect(rows[0]?.details).toMatchObject({ finished: true });
  });

  it('imports whole into an empty MemIndex, and adds nothing the second time', async () => {
    const res = await get('/v1/export', keys.team);
    const counts = parse(res.text)[0]!.counts!;
    const root = makeTempDir('memindex-hosted-export-');
    try {
      mkdirSync(join(root, 'memindex'));
      const file = join(root, 'hosted.memindex.jsonl');
      writeFileSync(file, res.text);
      const dbPath = join(root, 'memindex', 'memindex.db');
      const store = new SessionStore(dbPath);
      try {
        const first = await importExistingMemory({ from: file, store, dbPath });
        for (const kind of ['sessions', 'prompts', 'observations', 'summaries'] as const) {
          expect(first[kind]).toEqual({ found: counts[kind]!, imported: counts[kind]!, alreadyPresent: 0, rejected: 0 });
        }
        const second = await importExistingMemory({ from: file, store, dbPath });
        for (const kind of ['sessions', 'prompts', 'observations', 'summaries'] as const) {
          expect(second[kind].imported).toBe(0);
        }
      } finally {
        store.close();
      }
    } finally {
      removeTempDir(root);
    }
  });
});
