import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { globalNotesCap } from '../../src/shared/global-project.js';
import { mergeByShare } from '../../src/services/context/ObservationCompiler.js';

function runFixture(source: string): Record<string, any> {
  const dir = mkdtempSync(join(tmpdir(), 'global-notes-recall-'));
  try {
    mkdirSync(join(dir, 'data'));
    const run = Bun.spawnSync([process.execPath, '-e', source], {
      cwd: join(import.meta.dir, '../..'),
      env: { ...process.env, MEMINDEX_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'config') },
      stdout: 'pipe', stderr: 'pipe',
    });
    if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
    return JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Global notes are manual saves (no concepts), written the way save_memory writes them.
const seed = String.raw`
  import { join } from 'node:path';
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { generateContextWithStats } from './src/services/context/ContextBuilder.ts';
  import { ModeManager } from './src/services/domain/ModeManager.ts';
  ModeManager.getInstance().loadMode('code');
  const store = new SessionStore(join(process.env.MEMINDEX_DATA_DIR, 'memindex.db'));
  const session = store.createSDKSession('host', 'repo-a', 'prompt');
  store.updateMemorySessionId(session, 'observer-a');
  const sdk = { type: 'discovery', subtitle: null, narrative: 'n', facts: [], concepts: ['how-it-works'], files_read: [], files_modified: [] };
  const manual = { type: 'discovery', subtitle: 'Manual memory', narrative: 'n', facts: [], concepts: [], files_read: [], files_modified: [] };
  const manualSession = store.getOrCreateManualSession('global');
  const text = (rendered) => rendered.text;
  const count = (rendered, prefix) => (rendered.text.match(new RegExp(prefix + '_\\d+', 'g')) ?? []).length;
`;

describe('global notes in every session', () => {
  it('reaches a session started in a folder whose project never saw the note', async () => {
    const result = runFixture(seed + String.raw`
      store.storeObservation(manualSession, 'global', { ...manual, title: 'HOMELABARR_IS_A_LIVE_PRODUCT' }, 1);
      store.storeObservation('observer-a', 'repo-a', { ...sdk, title: 'REPO_A_WORK' }, 1);
      const inRepoA = await generateContextWithStats({ projects: ['repo-a'], cwd: '/work/repo-a' });
      const inRepoB = await generateContextWithStats({ projects: ['repo-b'], cwd: '/work/repo-b' });
      console.log(JSON.stringify({ a: text(inRepoA), b: text(inRepoB) }));
    `);
    expect(result.b).toContain('HOMELABARR_IS_A_LIVE_PRODUCT');
    expect(result.a).toContain('HOMELABARR_IS_A_LIVE_PRODUCT');
    expect(result.a).toContain('REPO_A_WORK');
    expect(result.b).not.toContain('REPO_A_WORK');
  });

  it('keeps the current project in the panel when there are far more global notes than room', async () => {
    const result = runFixture(seed + String.raw`
      for (let i = 0; i < 50; i++) store.storeObservation(manualSession, 'global', { ...manual, title: 'GLOBAL_' + i }, 1);
      for (let i = 0; i < 8; i++) store.storeObservation('observer-a', 'repo-a', { ...sdk, title: 'PROJECT_' + i }, 1);
      const panel = await generateContextWithStats({ projects: ['repo-a'], cwd: '/work/repo-a' });
      console.log(JSON.stringify({ global: count(panel, 'GLOBAL'), project: count(panel, 'PROJECT'), shown: panel.stats.observation_count }));
    `);
    expect(result.project).toBe(8);
    expect(result.global).toBeGreaterThan(0);
    expect(result.global).toBeLessThanOrEqual(globalNotesCap(50));
  });

  it('does not let a newer global note hide the project\'s last summary', async () => {
    const result = runFixture(seed + String.raw`
      store.storeSummary('observer-a', 'repo-a', { request: 'r', investigated: 'i', learned: 'PROJECT_SUMMARY_LEARNED', completed: 'c', next_steps: 'n', notes: null });
      await new Promise(resolve => setTimeout(resolve, 5));
      store.storeObservation(manualSession, 'global', { ...manual, title: 'NEWER_GLOBAL_NOTE' }, 1);
      const panel = await generateContextWithStats({ projects: ['repo-a'], cwd: '/work/repo-a' });
      console.log(JSON.stringify({ text: panel.text }));
    `);
    expect(result.text).toContain('NEWER_GLOBAL_NOTE');
    expect(result.text).toContain('PROJECT_SUMMARY_LEARNED');
  });

  it('does not double a project that is itself global', async () => {
    const result = runFixture(seed + String.raw`
      store.storeObservation(manualSession, 'global', { ...manual, title: 'ONLY_ONCE_1' }, 1);
      const panel = await generateContextWithStats({ projects: ['global'], cwd: '/work/global' });
      console.log(JSON.stringify({ shown: panel.stats?.observation_count ?? 0 }));
    `);
    expect(result.shown).toBeLessThanOrEqual(1);
  });
});

const routeFixture = String.raw`
  import express from 'express';
  import { join } from 'node:path';
  import { ModeManager } from './src/services/domain/ModeManager.ts';
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { SearchRoutes } from './src/services/worker/http/routes/SearchRoutes.ts';
  ModeManager.getInstance().loadMode('code');
  const store = new SessionStore(join(process.env.MEMINDEX_DATA_DIR, 'memindex.db'));
  const manualSession = store.getOrCreateManualSession('global');
  store.storeObservation(manualSession, 'global', { type: 'discovery', subtitle: 'Manual memory', narrative: 'n', facts: [], concepts: [], files_read: [], files_modified: [], title: 'GLOBAL_FACT_FOR_NEW_FOLDER' }, 1);
  const app = express();
  new SearchRoutes({ getSessionStore: () => store }, null).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const inject = async (projects) => (await fetch(base + '/api/context/inject?' + new URLSearchParams({ projects, cwd: '/work/' + projects }))).text();
  const brandNew = await inject('brand-new-repo');
  const explicit = await inject('global');
  await new Promise(resolve => server.close(resolve));
  store.close();
  console.log(JSON.stringify({ brandNew, explicit }));
`;

describe('global notes through the context route', () => {
  it('shows them in a folder with no notes of its own instead of the welcome hint', () => {
    const result = runFixture(routeFixture);
    expect(result.brandNew).toContain('GLOBAL_FACT_FOR_NEW_FOLDER');
    expect(result.brandNew).not.toContain('This project has no memory yet');
  });

  it('still recalls manual global notes when the session asks for the global project itself', () => {
    expect(runFixture(routeFixture).explicit).toContain('GLOBAL_FACT_FOR_NEW_FOLDER');
  });
});

describe('merging global notes into the project panel', () => {
  const note = (id: number, epoch: number) => ({ id, created_at_epoch: epoch } as any);

  it('keeps the project/global split in every prefix, so a trimmed panel is not all global', () => {
    const project = Array.from({ length: 9 }, (_, i) => note(i + 1, 100 - i));
    const global = Array.from({ length: 3 }, (_, i) => note(100 + i, 1000 - i));
    const merged = mergeByShare(project, global);
    expect(merged.map(n => n.id)).toEqual([1, 2, 3, 100, 4, 5, 6, 101, 7, 8, 9, 102]);
    const firstFour = merged.slice(0, 4);
    expect(firstFour.filter(n => n.id < 100)).toHaveLength(3);
  });

  it('drops a global note the project query already returned, and keeps the project list when there are none', () => {
    expect(mergeByShare([note(1, 5), note(2, 4)], [note(2, 4)]).map(n => n.id)).toEqual([1, 2]);
    expect(mergeByShare([note(1, 5)], []).map(n => n.id)).toEqual([1]);
  });
});

describe('global note share', () => {
  it('is a quarter of the slots, never zero while there is room, and never all of them', () => {
    expect(globalNotesCap(50)).toBe(12);
    expect(globalNotesCap(20)).toBe(5);
    expect(globalNotesCap(4)).toBe(1);
    expect(globalNotesCap(2)).toBe(1);
    expect(globalNotesCap(1)).toBe(0);
    expect(globalNotesCap(0)).toBe(0);
  });
});
