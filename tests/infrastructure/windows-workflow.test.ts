import { YAML } from 'bun';
import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

// Windows tests used to run only after a merge, so a Windows break (10 Dec 2026) surfaced on
// main hours later. They now run on every pull request, and the required "Windows result"
// check fails unless every Windows job ran and passed.
type Step = { run?: string };
type Job = { name?: string; needs?: string[]; if?: string; permissions?: Record<string, string>; steps?: Step[] };
const windows = YAML.parse(readFileSync(resolve(import.meta.dir, '../../.github/workflows/windows.yml'), 'utf8')) as {
  on: Record<string, unknown>; concurrency: { group: string; 'cancel-in-progress': string }; jobs: Record<string, Job>;
};
const result = windows.jobs['windows-result'];
const step = result?.steps?.find(s => s.run?.includes('actions/runs/$RUN_ID/jobs'));
const fakeBin = mkdtempSync(join(tmpdir(), 'windows-result-gh-'));
afterAll(() => removeTree(fakeBin, tmpdir()));
writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\ncat "$FAKE_JOBS"\n');
chmodSync(join(fakeBin, 'gh'), 0o755);

const job = (name: string, conclusion: string, runner = 'GitHub Actions 1') => ({ name, conclusion, runner_name: runner });
const build = job('build', 'success');
const chroma = job('chroma lifecycle · worker-recycle orphan gate', 'success');
const self = { name: 'Windows result', conclusion: null, runner_name: 'GitHub Actions 2' };

function run(jobs: unknown[]) {
  const fixture = join(fakeBin, `jobs-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(fixture, JSON.stringify({ jobs: [...jobs, self] }));
  const child = Bun.spawnSync(['bash', '-e', '-c', step!.run!], {
    env: { PATH: `${fakeBin}:${process.env.PATH}`, FAKE_JOBS: fixture, REPO: 'o/r', RUN_ID: '1' },
    stdout: 'pipe', stderr: 'pipe',
  });
  return { code: child.exitCode, out: child.stdout.toString() };
}

describe('Windows tests run on pull requests', () => {
  it('runs on pull requests, on main and release tags, and cancels a superseded pull request run', () => {
    expect(windows.on).toHaveProperty('pull_request');
    expect(windows.concurrency.group).toContain('github.event.pull_request.number');
    expect(windows.concurrency['cancel-in-progress']).toContain("github.event_name == 'pull_request'");
  });

  it('"Windows result" always reports after every Windows job and may read the run', () => {
    expect(result?.name).toBe('Windows result');
    expect(result?.needs).toEqual(['build', 'chroma-windows']);
    expect(result?.if).toBe('always()');
    expect(result?.permissions?.actions).toBe('read');
  });

  it('passes when every Windows job passed', () => {
    const r = run([build, chroma]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Every Windows job passed.');
  });

  it('fails when a Windows job failed, timed out, was cancelled or skipped', () => {
    for (const conclusion of ['failure', 'timed_out', 'cancelled', 'skipped']) {
      const r = run([build, job('chroma lifecycle · worker-recycle orphan gate', conclusion)]);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`chroma lifecycle · worker-recycle orphan gate: ${conclusion}`);
    }
  });

  it('fails, naming it, when GitHub never gave a Windows job a machine', () => {
    const r = run([build, job('chroma lifecycle · worker-recycle orphan gate', 'cancelled', '')]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('never got a machine');
  });
});
