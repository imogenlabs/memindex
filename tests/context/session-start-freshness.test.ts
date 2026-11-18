import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function runFixture(source: string): Record<string, unknown> {
  const dir = mkdtempSync(join(tmpdir(), 'session-start-freshness-'));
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

const seed = String.raw`
  import { join } from 'node:path';
  import { writeFileSync } from 'node:fs';
  import { Database } from 'bun:sqlite';
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { contextCacheKeys, readContextCache, writeContextCache } from './src/shared/context-cache.ts';
  const dataDir = process.env.MEMINDEX_DATA_DIR;
  const dbPath = join(dataDir, 'memindex.db');
  const store = new SessionStore(dbPath);
  const session = store.createSDKSession('host', 'fresh-proj', 'prompt');
  store.updateMemorySessionId(session, 'observer');
  const note = (title) => ({ type: 'discovery', title, subtitle: null, narrative: 'n', facts: [], concepts: ['how-it-works'], files_read: [], files_modified: [] });
  store.storeObservation('observer', 'fresh-proj', note('FIRST_NOTE'), 1);
  store.close();
  const keys = contextCacheKeys(['fresh-proj'], 'claude', false);
  const serve = () => readContextCache(keys, Date.now())?.body ?? null;
`;

describe('cached SessionStart panel stays current', () => {
  it('is rendered fresh once a MEMINDEX_CONTEXT_* setting changes', () => {
    const result = runFixture(seed + String.raw`
      writeContextCache(keys, 'PANEL', Date.now());
      const before = serve();
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_CONTEXT_OBSERVATIONS: '20' }));
      const afterSettingChange = serve();
      writeContextCache(keys, 'PANEL', Date.now());
      const rewritten = serve();
      console.log(JSON.stringify({ before, afterSettingChange, rewritten }));
    `);
    expect(result.before).toBe('PANEL');
    expect(result.afterSettingChange).toBeNull();
    expect(result.rewritten).toBe('PANEL');
  });

  it('is rendered fresh once a note is inserted straight into the database', () => {
    const result = runFixture(seed + String.raw`
      writeContextCache(keys, 'PANEL', Date.now());
      const before = serve();
      const raw = new Database(dbPath);
      raw.run("INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch) VALUES ('observer', 'fresh-proj', 'discovery', 'DIRECT_INSERT', '2026-11-03T00:00:00Z', 1793664000000)");
      raw.close();
      const afterDirectInsert = serve();
      console.log(JSON.stringify({ before, afterDirectInsert }));
    `);
    expect(result.before).toBe('PANEL');
    expect(result.afterDirectInsert).toBeNull();
  });

  it('sees rows the renderer reads through a differently cased name or a merge', () => {
    const insertInto = (columns: string, values: string) => String.raw`
      writeContextCache(keys, 'PANEL', Date.now());
      const raw = new Database(dbPath);
      raw.run("INSERT INTO observations (memory_session_id, ${columns}, type, title, created_at, created_at_epoch) VALUES ('observer', ${values}, 'discovery', 'ALIAS', '2026-11-03T00:00:00Z', 1793664000000)");
      raw.close();
      console.log(JSON.stringify({ served: serve() }));
    `;
    expect(runFixture(seed + insertInto('project', "'FRESH-Proj'")).served).toBeNull();
    expect(runFixture(seed + insertInto('project, merged_into_project', "'old-name', 'fresh-proj'")).served).toBeNull();
    // Adding an unmerged row makes old-name a partial adoption. The renderer
    // still reads the stamped row, but must exclude this new private row.
    const viaMerge = String.raw`
      const raw0 = new Database(dbPath);
      raw0.run("INSERT INTO observations (memory_session_id, project, merged_into_project, type, title, created_at, created_at_epoch) VALUES ('observer', 'old-name', 'fresh-proj', 'discovery', 'MERGED', '2026-11-02T00:00:00Z', 1793577600000)");
      raw0.close();
      writeContextCache(keys, 'PANEL', Date.now());
      const raw = new Database(dbPath);
      raw.run("INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch) VALUES ('observer', 'old-name', 'discovery', 'UNMERGED_ALIAS_ROW', '2026-11-03T00:00:00Z', 1793664000000)");
      raw.close();
      console.log(JSON.stringify({ served: serve() }));
    `;
    expect(runFixture(seed + viaMerge).served).toBe('PANEL');
  });

  it('does not throw away a panel when neither settings nor notes moved', () => {
    const result = runFixture(seed + String.raw`
      writeContextCache(keys, 'PANEL', Date.now());
      console.log(JSON.stringify({ first: serve(), second: serve() }));
    `);
    expect(result).toEqual({ first: 'PANEL', second: 'PANEL' });
  });

  it('serves the panel a render started from, not one written from newer data', () => {
    const result = runFixture(seed + String.raw`
      const { currentContextFreshness } = await import('./src/shared/context-freshness.ts');
      const startedFrom = currentContextFreshness(['fresh-proj']);
      const raw = new Database(dbPath);
      raw.run("INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch) VALUES ('observer', 'fresh-proj', 'discovery', 'MID_RENDER', '2026-11-03T00:00:00Z', 1793664000000)");
      raw.close();
      writeContextCache(keys, 'STALE_PANEL', Date.now(), startedFrom);
      console.log(JSON.stringify({ served: serve() }));
    `);
    expect(result.served).toBeNull();
  });
});
