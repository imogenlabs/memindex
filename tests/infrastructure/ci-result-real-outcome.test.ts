import { YAML } from 'bun';
import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// GitHub can cancel a job it never gave a machine to, and needs.*.result then does not always
// report it, so "CI result" passed with the macOS tests never run (10 Dec 2026). The gate also
// asks GitHub for each job's real outcome; this runs that step against recorded job lists.
type Step = { name?: string; run?: string; env?: Record<string, string> };
type Job = { permissions?: Record<string, string>; steps?: Step[] };
const workflow = YAML.parse(readFileSync(resolve(import.meta.dir, '../../.github/workflows/ci.yml'), 'utf8')) as { jobs: Record<string, Job> };
const gate = workflow.jobs['ci-result'];
const step = gate?.steps?.find(s => s.run?.includes('actions/runs/$RUN_ID/jobs'));
const fakeBin = mkdtempSync(join(tmpdir(), 'ci-result-gh-'));
afterAll(() => rmSync(fakeBin, { recursive: true, force: true }));
writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\ncat "$FAKE_JOBS"\n');
chmodSync(join(fakeBin, 'gh'), 0o755);

const job = (name: string, conclusion: string | null, status = 'completed') => ({ name, conclusion, status });
const passing = [job('typecheck · build · bundle-size', 'success'), job('tests on macOS (shard 1/2)', 'success'),
  job('tests on macOS (shard 2/2)', 'success'), job('CI result', null, 'in_progress')];

function runStep(jobs: unknown[], repoPrivate: 'true' | 'false') {
  const fixture = join(fakeBin, `jobs-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(fixture, JSON.stringify({ total_count: jobs.length, jobs }));
  const run = Bun.spawnSync(['bash', '-e', '-c', step!.run!], {
    env: { PATH: `${fakeBin}:${process.env.PATH}`, FAKE_JOBS: fixture, REPO: 'o/r', RUN_ID: '1', REPO_PRIVATE: repoPrivate },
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

  it('accepts skips only in a private repository, where they are by design', () => {
    expect(runStep([...passing, job('tests on macOS (shard 1/2)', 'skipped')], 'true').code).toBe(0);
    expect(runStep([...passing, job('test suite (shard 1/4)', 'failure')], 'true').code).toBe(1);
  });
});
