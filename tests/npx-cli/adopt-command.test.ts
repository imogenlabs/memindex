import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCliFixture } from './data-cli-fixture.js';

let fixture: ReturnType<typeof createCliFixture>;

beforeEach(() => { fixture = createCliFixture(); });
afterEach(() => { fixture.dispose(); });

function pluginRoot(workerSource?: string): Record<string, string> {
  const root = join(fixture.root, 'installed-plugin');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  if (workerSource !== undefined) writeFileSync(join(root, 'scripts', 'worker-service.cjs'), workerSource);
  return { CLAUDE_PLUGIN_ROOT: root, PLUGIN_ROOT: root, MEMINDEX_WORKER_SCRIPT_PATH: join(root, 'scripts', 'worker-service.cjs') };
}

describe('CLI adopt', () => {
  it('hands the worker the adopt command, the directory it ran in and the extra flags', async () => {
    const env = pluginRoot('console.log(JSON.stringify(process.argv.slice(2)));');
    const result = await fixture.run(['adopt', '--dry-run', '--branch', 'feature'], env);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout.trim().split('\n').pop()!)).toEqual(['adopt', '--cwd', realpathSync(fixture.cwd), '--dry-run', '--branch', 'feature']);
  });

  it('exits 1 and points at the installer when no worker script is installed', async () => {
    const result = await fixture.run(['adopt'], pluginRoot());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('memindex is not installed');
    expect(result.stderr).toContain('npx memindex install');
  });
});
