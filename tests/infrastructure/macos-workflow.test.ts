import { YAML } from 'bun';
import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

// GitHub sometimes never gives a macOS job a machine (10 Dec 2026: 9 of 53 macOS jobs). macOS
// tests therefore run in their own workflow: CI and the npm release gate never wait on them,
// and "macOS result" fails only when a macOS test really failed.
type Step = { run?: string };
type Job = { name?: string; needs?: string[]; if?: string; permissions?: Record<string, string>; steps?: Step[] };
const load = (file: string) => YAML.parse(readFileSync(resolve(import.meta.dir, '../../.github/workflows', file), 'utf8')) as { name: string; jobs: Record<string, Job> };
const ci = load('ci.yml');
const macos = load('macos.yml');
const result = macos.jobs['macos-result'];
const step = result?.steps?.find(s => s.run?.includes('actions/runs/$RUN_ID/jobs'));
const fakeBin = mkdtempSync(join(tmpdir(), 'macos-result-gh-'));
afterAll(() => removeTree(fakeBin, tmpdir()));
writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\ncat "$FAKE_JOBS"\n');
chmodSync(join(fakeBin, 'gh'), 0o755);

const job = (name: string, conclusion: string, runner = 'GitHub Actions 1') => ({ name, conclusion, runner_name: runner });
const shard1 = job('tests on macOS (shard 1/2)', 'success');
const self = { name: 'macOS result', conclusion: null, runner_name: 'GitHub Actions 2' };

function run(jobs: unknown[], repoPrivate: 'true' | 'false' = 'false') {
  const fixture = join(fakeBin, `jobs-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(fixture, JSON.stringify({ jobs: [...jobs, self] }));
  const child = Bun.spawnSync(['bash', '-e', '-c', step!.run!], {
    env: { PATH: `${fakeBin}:${process.env.PATH}`, FAKE_JOBS: fixture, REPO: 'o/r', RUN_ID: '1', REPO_PRIVATE: repoPrivate },
    stdout: 'pipe', stderr: 'pipe',
  });
  return { code: child.exitCode, out: child.stdout.toString() };
}

describe('macOS tests run apart from CI', () => {
  it('CI has no macOS job, so CI and the release gate never wait on a macOS machine', () => {
    expect(Object.values(ci.jobs).some(j => /macOS/.test(j.name ?? ''))).toBe(false);
    expect(macos.name).toBe('macOS tests');
    expect(macos.jobs.macos?.name).toBe('tests on macOS (shard ${{ matrix.shard }}/2)');
  });

  it('"macOS result" always reports after the macOS jobs and may read the run', () => {
    expect(result?.name).toBe('macOS result');
    expect(result?.needs).toEqual(['macos']);
    expect(result?.if).toBe('always()');
    expect(result?.permissions?.actions).toBe('read');
  });

  it('passes when both macOS jobs succeeded', () => {
    expect(run([shard1, job('tests on macOS (shard 2/2)', 'success')]).code).toBe(0);
  });

  it('warns but passes when GitHub never gave a macOS job a machine', () => {
    const r = run([shard1, job('tests on macOS (shard 2/2)', 'cancelled', '')]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('::warning::tests on macOS (shard 2/2) never got a machine');
  });

  it('fails when a macOS test failed, timed out, or was cancelled after starting', () => {
    for (const conclusion of ['failure', 'timed_out', 'cancelled']) {
      const r = run([shard1, job('tests on macOS (shard 2/2)', conclusion)]);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`tests on macOS (shard 2/2): ${conclusion}`);
    }
  });

  it('accepts skipped macOS jobs only in a private repository', () => {
    expect(run([job('tests on macOS (shard 1/2)', 'skipped')], 'true').code).toBe(0);
    expect(run([job('tests on macOS (shard 1/2)', 'skipped')], 'false').code).toBe(1);
  });
});
