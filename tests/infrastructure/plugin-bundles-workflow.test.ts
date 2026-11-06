import { describe, it, expect } from 'bun:test';
import { execFileSync, spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function run(script: string, args: string[]) {
  return spawnSync('node', [path.join('scripts', script), ...args], { cwd: projectRoot, encoding: 'utf-8' });
}

describe('Built plugin files have one writer', () => {
  it('the bundle guard tells built files from sources', () => {
    const result = run('plugin-bundles.cjs', ['--self-test']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('every built file the guard names is committed', () => {
    const named = run('plugin-bundles.cjs', ['paths']).stdout.split('\n').filter(Boolean);
    const tracked = execFileSync('git', ['ls-files', '--', 'plugin'], { cwd: projectRoot, encoding: 'utf-8' }).split('\n');
    const missing = named.filter((spec) => !tracked.some((file) => file === spec || file.startsWith(`${spec}/`)) && !spec.endsWith('.map'));
    expect(missing).toEqual([]);
  });

  it('the changelog fragment assembler behaves', () => {
    const result = run('changelog-fragments.cjs', ['--self-test']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('every changelog fragment waiting for a release is well formed', () => {
    const result = run('changelog-fragments.cjs', ['check']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
