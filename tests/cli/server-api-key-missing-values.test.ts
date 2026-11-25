import { expect, it } from 'bun:test';
import { mkdtempSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const workerService = join(import.meta.dir, '..', '..', 'src', 'services', 'worker-service.ts');

function run(root: string, args: string[]) {
  const result = Bun.spawnSync([process.execPath, workerService, 'server', 'api-key', ...args], {
    env: { ...process.env, HOME: root, USERPROFILE: root, MEMINDEX_DATA_DIR: join(root, 'data'), CLAUDE_CONFIG_DIR: join(root, 'config'), MEMINDEX_TELEMETRY: '0' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const stdout = new TextDecoder().decode(result.stdout);
  return { status: result.exitCode, stderr: new TextDecoder().decode(result.stderr),
    json: () => JSON.parse(stdout.slice(stdout.search(/^(?:\{|\[(?:\]|$))/m))) };
}

it('rejects valueless create options without storing an API key', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'memindex-key-missing-values-')));
  try {
    for (const flags of [['--scope'], ['--scope='], ['--scopes'], ['--project'], ['--project='], ['--team', '--name', 'ci'], ['--name']]) {
      const result = run(root, ['create', ...flags]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('requires a value');
      expect(result.stderr).toContain('Usage: worker-service server api-key create');
    }
    const listed = run(root, ['list']);
    expect(listed.status).toBe(0);
    expect(listed.json()).toEqual([]);
  } finally {
    removeTree(root, dirname(root));
  }
}, 30_000);

it('rejects valueless scope migration without changing the existing scopes', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'memindex-key-missing-values-')));
  try {
    const created = run(root, ['create', '--scope', 'memories:read']);
    expect(created.status).toBe(0);
    const id = created.json().id;
    const migrated = run(root, ['migrate-scopes', id, '--scope']);
    expect(migrated.status).toBe(1);
    expect(migrated.stderr).toContain('--scope requires a value');
    const listed = run(root, ['list']);
    expect(listed.status).toBe(0);
    expect(listed.json().map((key: { scopes: string[] }) => key.scopes)).toEqual([['memories:read']]);
  } finally {
    removeTree(root, dirname(root));
  }
}, 30_000);
