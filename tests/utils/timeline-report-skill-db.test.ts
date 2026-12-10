import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const SKILL_PATH = resolve(import.meta.dir, '../../plugin/skills/timeline-report/SKILL.md');

function extractPrereqBash(): string {
  const markdown = readFileSync(SKILL_PATH, 'utf-8');
  const start = markdown.indexOf('## Prerequisites');
  expect(start).toBeGreaterThan(-1);
  const match = markdown.slice(start).match(/```bash\n([\s\S]*?)```/);
  expect(match).not.toBeNull();
  return match![1];
}

describe('timeline-report skill active database resolution', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'timeline-report-skill-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  function runResolve(envOverrides: Record<string, string | undefined>): { port: string; dbPath: string } {
    const snippet = extractPrereqBash();
    const scriptPath = join(root, 'resolve.sh');
    writeFileSync(scriptPath, `${snippet}\nprintf '%s\\n%s\\n' "$WORKER_PORT" "$TIMELINE_DB_PATH"\n`);
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.MEMINDEX_WORKER_PORT;
    delete env.MEMINDEX_DATA_DIR;
    if (envOverrides.HOME) env.USERPROFILE = envOverrides.HOME;
    for (const [k, v] of Object.entries(envOverrides)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    const result = spawnSync('bash', [scriptPath], { cwd: root, env, encoding: 'utf-8' });
    expect(result.status).toBe(0);
    const lines = result.stdout.split('\n');
    return { port: lines[0] ?? '', dbPath: lines[1] ?? '' };
  }

  it('resolves TIMELINE_DB_PATH from MEMINDEX_DATA_DIR when set', () => {
    const customDir = join(root, 'custom-data');
    mkdirSync(customDir, { recursive: true });
    const { dbPath } = runResolve({ HOME: join(root, 'home'), MEMINDEX_DATA_DIR: customDir });
    expect(dbPath).toBe(resolve(customDir, 'memindex.db'));
  });

  it('follows MEMINDEX_DATA_DIR redirect in ~/.memindex/settings.json', () => {
    const home = join(root, 'home');
    const redirected = join(root, 'redirected-data');
    mkdirSync(join(home, '.memindex'), { recursive: true });
    mkdirSync(redirected, { recursive: true });
    writeFileSync(
      join(home, '.memindex', 'settings.json'),
      JSON.stringify({ MEMINDEX_DATA_DIR: redirected }),
    );
    const { dbPath } = runResolve({ HOME: home });
    expect(dbPath).toBe(resolve(redirected, 'memindex.db'));
  });

  it('reads the worker port where the worker does and honours legacy data-folder keys', () => {
    const home = join(root, 'legacy-home');
    const active = join(root, 'legacy-active');
    mkdirSync(join(home, '.memindex'), { recursive: true });
    mkdirSync(active, { recursive: true });
    writeFileSync(join(home, '.memindex', 'settings.json'), JSON.stringify({ AGENT_MEM_DATA_DIR: active, MEMINDEX_WORKER_PORT: '51234' }));
    writeFileSync(join(active, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '49999' }));
    const { port, dbPath } = runResolve({ HOME: home });
    expect(dbPath).toBe(resolve(active, 'memindex.db'));
    expect(port).toBe('51234');
  });

  it('returns "-" for TIMELINE_DB_PATH when MEMINDEX_DATA_DIR is relative', () => {
    const { dbPath } = runResolve({ HOME: join(root, 'home'), MEMINDEX_DATA_DIR: 'relative/data' });
    expect(dbPath).toBe('-');
  });

  it('instructs sqlite3 -readonly "$TIMELINE_DB_PATH" instead of hardcoding ~/.memindex/memindex.db', () => {
    const markdown = readFileSync(SKILL_PATH, 'utf-8');
    expect(markdown).toContain('sqlite3 -readonly "$TIMELINE_DB_PATH"');
    expect(markdown).not.toContain('sqlite3 ~/.memindex/memindex.db');
  });
});
