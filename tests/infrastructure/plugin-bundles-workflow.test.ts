import { describe, it, expect } from 'bun:test';
import { spawnSync } from 'child_process';
import path from 'path';
import { existsSync } from 'fs';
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

  it('every built path the guard names exists after the build', () => {
    const named = run('plugin-bundles.cjs', ['paths']).stdout.split('\n').filter(Boolean);
    // A new build target is first committed by the bundles workflow after merge.
    const missing = named.filter(spec => !existsSync(path.join(projectRoot, spec)));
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
