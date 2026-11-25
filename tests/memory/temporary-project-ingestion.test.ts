// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import { removeTree } from '../../src/shared/safe-remove.js';
import { ingestMemorySource } from '../../src/services/memory/ingest.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { MemoryRoutes } from '../../src/services/worker/http/routes/MemoryRoutes.js';
import { WorkStateRoutes } from '../../src/services/worker/http/routes/WorkStateRoutes.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

let root: string;
let cwd: string;
let store: SessionStore;
let server: Server;
let base: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'memindex-temp-ingestion-'));
  cwd = root;
  store = new SessionStore(':memory:');
  const manager = {
    getSessionStore: () => store, getConnection: () => store.db,
    getCloudSync: () => null, getChromaSync: () => null,
  } as unknown as DatabaseManager;
  const app = express();
  app.use(express.json());
  new MemoryRoutes(manager, 'manual-default').setupRoutes(app);
  new WorkStateRoutes(manager).setupRoutes(app);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture did not bind');
  base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  store?.close();
  if (root) removeTree(root, tmpdir());
});

function post(route: string, body: Record<string, unknown>) {
  return fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cwd, ...body }) });
}

describe('temporary folder ingestion', () => {
  it('keeps a note in the catch-all if resolving its known cwd fails', () => {
    const project = join(root, '-encoded-scratch-session');
    const memory = join(project, 'memory');
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(project, 'session.jsonl'), JSON.stringify({ type: 'user', cwd }) + '\n');
    writeFileSync(join(memory, 'notes.md'), '# Investigation\nKeep these findings.\n');
    const child = Bun.spawnSync({
      cmd: [process.execPath, '--eval', `
        const { mock } = await import('bun:test');
        const real = { ...await import('./src/utils/project-name.ts') };
        mock.module('./src/utils/project-name.ts', () => ({ ...real,
          getProjectWriteContextAsync: async cwd => {
            if (cwd) throw new Error('fixture resolver failure');
            return real.getProjectWriteContextAsync(cwd);
          },
        }));
        const { scanMemorySource } = await import('./src/services/memory/ingest.ts');
        const [ref] = await scanMemorySource(${JSON.stringify(memory)}, { root: ${JSON.stringify(root)} });
        console.log(JSON.stringify(ref.project));
      `],
      cwd: join(import.meta.dir, '../..'), env: process.env, stdout: 'pipe', stderr: 'pipe',
    });
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(new TextDecoder().decode(child.stdout).trim())).toBe('unknown-project');
  });

  it('persists every manual note in the catch-all while keeping explicit project names', async () => {
    const derived = await (await post('/api/memory/save', { text: 'Remember the temporary investigation.' })).json();
    const explicit = await (await post('/api/memory/save', { text: 'Keep the named investigation.', project: 'chosen-project' })).json();
    const metadata = await (await post('/api/memory/save', { text: 'Keep the metadata project.', metadata: { project: 'metadata-project' } })).json();
    expect([derived.project, explicit.project, metadata.project]).toEqual(['unknown-project', 'chosen-project', 'metadata-project']);
    expect(store.db.query('SELECT project FROM observations ORDER BY id').all()).toEqual([
      { project: 'unknown-project' }, { project: 'chosen-project' }, { project: 'metadata-project' },
    ]);
  });

  it('writes work state to the catch-all while preserving the historical read scope', async () => {
    store.appendWorkStateEntry({ project: basename(root), listName: 'investigation', fields: { task: 'historical', status: 'todo' } });
    const response = await post('/api/work-state/entries', { list: 'investigation', fields: { task: 'new-temp-task', status: 'todo' } });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('new-temp-task');
    expect(store.getWorkStateEntries(['unknown-project'], 'investigation').map(entry => entry.fields.task)).toEqual(['new-temp-task']);
    const read = await fetch(`${base}/api/work-state?${new URLSearchParams({ cwd })}`);
    const text = await read.text();
    expect(text).toContain('historical');
    expect(text).not.toContain('new-temp-task');
  });

  it.each(['worker', 'server', 'read-only', 'repository-worker'])('keeps %s session-init recall at the base folder scope', runtime => {
    let checkout = cwd;
    let readPrimary = basename(cwd);
    let readProjects = [readPrimary];
    if (runtime === 'repository-worker') {
      const repo = join(root, 'unknown-project');
      checkout = join(root, 'repair');
      mkdirSync(repo);
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
      git('init', '-q');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
        'commit', '--allow-empty', '-qm', 'fixture');
      git('worktree', 'add', '-q', '-b', 'repair', checkout);
      readPrimary = 'unknown-project';
      readProjects = ['unknown-project', 'unknown-project/repair'];
    }
    const child = Bun.spawnSync({
      cmd: [process.execPath, '--eval', `
        const { sessionInitHandler, setSessionInitDependenciesForTesting } = await import('./src/cli/handlers/session-init.ts');
        const writes = [], reads = [];
        const runtime = ${JSON.stringify(runtime)};
        setSessionInitDependenciesForTesting({
          loadFromFileOnce: () => ({ MEMINDEX_SEMANTIC_INJECT: 'true', MEMINDEX_EXCLUDED_PROJECTS: '' }),
          shouldTrackProject: () => true,
          getSessionInitRequestTimeoutMs: () => 12000,
          isWorkerFallback: () => false,
          readHookEnvironment: () => ({ ...process.env, MEMINDEX_READ_ONLY: runtime === 'read-only' ? 'true' : 'false' }),
          resolveRuntimeContext: () => runtime !== 'server' ? { runtime: 'worker' } : {
            runtime, projectId: 'fixture-project', client: {
              startSession: async body => { writes.push(body.metadata.project); },
              contextObservations: async body => { reads.push({ projects: body.folderProjects }); return { observations: [], context: '' }; },
            },
          },
          executeWithWorkerFallback: async (route, method, body) => {
            if (route === '/api/sessions/init') writes.push(body.project);
            if (route === '/api/context/semantic') reads.push({ project: body.project, projects: body.projects });
            return { sessionDbId: 42, promptNumber: 1, context: '', count: 0 };
          },
        });
        await sessionInitHandler.execute({ sessionId: 'temporary-recall', cwd: ${JSON.stringify(checkout)},
          platform: 'claude-code', prompt: 'Recall the earlier findings before continuing this investigation.' });
        console.log(JSON.stringify({ writes, reads }));
      `],
      cwd: join(import.meta.dir, '../..'),
      env: { ...process.env, MEMINDEX_INTERNAL: '', CLAUDE_PROJECT_DIR: '',
        MEMINDEX_PROJECT_ENVIRONMENTS: '[]', MEMINDEX_PROJECT_NAME_SOURCE: 'path' },
      stdout: 'pipe', stderr: 'pipe',
    });
    expect(child.exitCode, new TextDecoder().decode(child.stderr)).toBe(0);
    const requests = JSON.parse(new TextDecoder().decode(child.stdout).trim());
    expect(requests.writes).toEqual(runtime === 'read-only' ? [] : ['unknown-project']);
    expect(requests.reads).toEqual(runtime !== 'server'
      ? [{ project: readPrimary, projects: readProjects }]
      : [{ projects: readProjects }]);
  });

  it('imports Markdown notes from a temporary session without losing any notes', async () => {
    const project = join(root, '-encoded-scratch-session');
    const memory = join(project, 'memory');
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(project, 'session.jsonl'), JSON.stringify({ type: 'user', cwd }) + '\n');
    writeFileSync(join(memory, 'notes.md'), '# Investigation\nKeep these findings.\n');
    const saved: string[] = [];
    const report = await ingestMemorySource(memory, { root, requireCwd: true }, {
      storeMemoryObservation: async observation => {
        saved.push(observation.project);
        return { id: 1, deduped: false };
      },
    });
    expect(saved).toEqual(['unknown-project']);
    expect(report).toMatchObject({ stored: 1, skipped: 0, cwdUnresolvedDirs: 0 });
  });
});
