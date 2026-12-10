import { YAML } from 'bun';
import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

// GitHub can cancel a job it never gave a machine to, and needs.*.result then does not always
// report it, so "CI result" passed with the macOS tests never run (10 Dec 2026). The gate also
// asks GitHub for each job's real outcome; this runs that step against recorded job lists.
type Step = { name?: string; run?: string; env?: Record<string, string> };
type Job = { permissions?: Record<string, string>; steps?: Step[] };
const workflow = YAML.parse(readFileSync(resolve(import.meta.dir, '../../.github/workflows/ci.yml'), 'utf8')) as { jobs: Record<string, Job> };
const gate = workflow.jobs['ci-result'];
const step = gate?.steps?.find(s => s.run?.includes('actions/runs/$RUN_ID/jobs'));
const fakeBin = mkdtempSync(join(tmpdir(), 'ci-result-gh-'));
afterAll(() => removeTree(fakeBin, tmpdir()));
// Fails the first $FAKE_FAILS calls (counted in $FAKE_COUNT), then prints the recorded job list.
writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\nn=$(cat "$FAKE_COUNT" 2>/dev/null || echo 0); echo $((n + 1)) > "$FAKE_COUNT"\n'
  + '[ "$n" -lt "${FAKE_FAILS:-0}" ] && exit 1\ncat "$FAKE_JOBS"\n');
chmodSync(join(fakeBin, 'gh'), 0o755);

const job = (name: string, conclusion: string | null, status = 'completed') => ({ name, conclusion, status });
const passing = [job('typecheck · build · bundle-size', 'success'), job('tests on macOS (shard 1/2)', 'success'),
  job('tests on macOS (shard 2/2)', 'success'), job('CI result', null, 'in_progress')];

function runStep(jobs: unknown[], repoPrivate: 'true' | 'false', fails = 0) {
  const fixture = join(fakeBin, `jobs-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(fixture, JSON.stringify({ total_count: jobs.length, jobs }));
  const run = Bun.spawnSync(['bash', '-e', '-c', step!.run!], {
    env: { PATH: `${fakeBin}:${process.env.PATH}`, FAKE_JOBS: fixture, FAKE_COUNT: `${fixture}.count`, FAKE_FAILS: String(fails),
      REPO: 'o/r', RUN_ID: '1', REPO_PRIVATE: repoPrivate },
    stdout: 'pipe', stderr: 'pipe',
  });
  return { code: run.exitCode, out: run.stdout.toString() };
}

describe('CI result checks what really ran', () => {
  it('has a step that reads the run\'s jobs with permission to do so', () => {
    expect(step).toBeDefined();
    expect(gate?.permissions?.actions).toBe('read');
    expect(step!.env?.GH_TOKEN).toBe('${{ github.token }}');
  });

  it('passes when every job succeeded', () => {
    expect(runStep(passing, 'false').code).toBe(0);
  });

  it('fails when a job was cancelled without ever getting a machine', () => {
    const jobs = passing.map(j => j.name === 'tests on macOS (shard 2/2)' ? job(j.name, 'cancelled') : j);
    const result = runStep(jobs, 'false');
    expect(result.code).toBe(1);
    expect(result.out).toContain('tests on macOS (shard 2/2): cancelled');
  });

  it('fails on a skipped or unfinished job in a public repository', () => {
    expect(runStep([...passing, job('hosted server (Postgres)', 'skipped')], 'false').code).toBe(1);
    expect(runStep([...passing, job('coverage floor gate', null, 'queued')], 'false').code).toBe(1);
  });

  it('retries a failed job-list request, and fails closed when it never answers', () => {
    const step = gate!.steps!.find(s => s.run?.includes('actions/runs/$RUN_ID/jobs'))!;
    const fast = step.run!.replace('sleep 10', 'sleep 0');
    const original = step.run; step.run = fast;
    try {
      expect(runStep(passing, 'false', 2).code).toBe(0);
      const never = runStep(passing, 'false', 3);
      expect(never.code).toBe(1);
    } finally { step.run = original; }
  }, 15_000);

  it('accepts skips only in a private repository, where they are by design', () => {
    expect(runStep([...passing, job('tests on macOS (shard 1/2)', 'skipped')], 'true').code).toBe(0);
    expect(runStep([...passing, job('test suite (shard 1/4)', 'failure')], 'true').code).toBe(1);
  });
});
