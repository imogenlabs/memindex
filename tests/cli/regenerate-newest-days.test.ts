import { expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';

it('regenerates folder context with newer days before older days', () => {
  const older = Date.UTC(2026, 9, 16, 12);
  const newer = Date.UTC(2026, 9, 17, 12);
  const root = mkdtempSync(join(tmpdir(), 'memindex-regenerate-days-'));
  const project = join(root, 'project');
  const home = join(root, 'home');
  const data = join(home, '.memindex');
  try {
    for (const directory of [join(project, 'src'), data, join(root, 'tmp')]) mkdirSync(directory, { recursive: true });
    writeFileSync(join(project, 'src', 'day.ts'), 'export {};');
    const env = sanitizeEnv({
      PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: join(root, 'tmp'),
      MEMINDEX_DATA_DIR: data, CLAUDE_CONFIG_DIR: join(home, '.claude'), MEMINDEX_TELEMETRY: '0',
    });
    for (const args of [['init', '-q'], ['add', 'src/day.ts']]) {
      expect(Bun.spawnSync(['git', ...args], { cwd: project, env }).exitCode).toBe(0);
    }
    // The standalone script reads HOME/.memindex and identifies the project by its folder name.
    const seeded = Bun.spawnSync([process.execPath, '--eval', `
      const { SessionStore } = await import(${JSON.stringify(join(import.meta.dir, '../../src/services/sqlite/SessionStore.ts'))});
      const store = new SessionStore(${JSON.stringify(join(data, 'memindex.db'))});
      const project = 'project';
      [['Older day edit', ${older}], ['Newer day edit', ${newer}]].forEach(([title, epoch], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title, subtitle: null, narrative: 'day ordering fixture',
          facts: [], concepts: [], files_read: [], files_modified: ['src/day.ts']
        }, 1, 0, epoch);
      });
      store.close();
    `], { cwd: project, env, timeout: 15_000 });
    expect({ code: seeded.exitCode, stderr: seeded.stderr.toString() }).toMatchObject({ code: 0 });
    const generated = Bun.spawnSync([process.execPath, join(import.meta.dir, '../../scripts/regenerate-claude-md.ts')], {
      cwd: project, env, timeout: 15_000,
    });
    expect({ code: generated.exitCode, stderr: generated.stderr.toString() }).toMatchObject({ code: 0 });
    expect(generated.stdout.toString()).toContain('With observations:     1');
    const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    const headers = [...context.matchAll(/^### (.+)$/gm)].map(match => match[1]);
    expect(headers).toHaveLength(2);
    expect(context).toContain('Newer day edit');
    expect(context).toContain('Older day edit');
    expect(context.indexOf('Newer day edit')).toBeLessThan(context.indexOf('Older day edit'));
    expect(context.indexOf(`### ${headers[0]}`)).toBeLessThan(context.indexOf('Newer day edit'));
    expect(context.indexOf('Older day edit')).toBeGreaterThan(context.indexOf(`### ${headers[1]}`));
  } finally {
    removeTree(root, tmpdir());
  }
}, 30_000);
