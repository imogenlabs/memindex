import { YAML } from 'bun';
import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

// GitHub cancels a macOS job it never gives a machine (10 Dec 2026: 9 of 53 macOS jobs).
// This workflow reruns such a run on its own, and never reruns a real test failure.
type Step = { run?: string };
type Workflow = { on: Record<string, any>; permissions?: Record<string, string>; jobs: Record<string, { if?: string; steps?: Step[] }> };
const workflow = YAML.parse(readFileSync(resolve(import.meta.dir, '../../.github/workflows/ci-rerun-unstarted.yml'), 'utf8')) as Workflow;
const job = workflow.jobs.rerun;
const step = job?.steps?.find(s => s.run?.includes('rerun-failed-jobs'));
const fakeBin = mkdtempSync(join(tmpdir(), 'ci-rerun-gh-'));
afterAll(() => removeTree(fakeBin, tmpdir()));
// GET prints the recorded jobs; POST records that a rerun was requested.
writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\ncase "$*" in *"-X POST"*) echo "$*" > "$FAKE_POSTED";; *"/workflows/"*) echo "$FAKE_RUNS";; *) cat "$FAKE_JOBS";; esac\n');
chmodSync(join(fakeBin, 'gh'), 0o755);

const job_ = (name: string, conclusion: string, runner = 'GitHub Actions 1') => ({ name, conclusion, runner_name: runner });
const unstartedMac = job_('tests on macOS (shard 2/2)', 'cancelled', '');
const base = [job_('tests on macOS (shard 1/2)', 'success'), job_('macOS result', 'success'), job_('CI result', 'failure')];

const runsOf = (...runs: Array<[number, string]>) => JSON.stringify({ workflow_runs: runs.map(([id, repo]) => ({ id, head_repository: { full_name: repo } })) });
function run(jobs: unknown[], runs = runsOf([7, 'fork/r'], [5, 'fork/r'])) {
  const id = Math.random().toString(36).slice(2);
  const fixture = join(fakeBin, `jobs-${id}.json`);
  const posted = join(fakeBin, `posted-${id}`);
  writeFileSync(fixture, JSON.stringify({ jobs }));
  const child = Bun.spawnSync(['bash', '-e', '-c', step!.run!], {
    env: { PATH: `${fakeBin}:${process.env.PATH}`, FAKE_JOBS: fixture, FAKE_POSTED: posted, FAKE_RUNS: runs, HEAD_REPO: 'fork/r', REPO: 'o/r', RUN_ID: '7', ATTEMPT: '1',
      WORKFLOW_ID: '9', BRANCH: 'feature' },
    stdout: 'pipe', stderr: 'pipe',
  });
  return { code: child.exitCode, rerun: existsSync(posted) ? readFileSync(posted, 'utf8') : '' };
}

describe('rerun CI jobs that never got a machine', () => {
  it('runs after CI and macOS tests, only on a failed or cancelled run, and stops after the third attempt', () => {
    expect(workflow.on.workflow_run).toEqual({ workflows: ['CI', 'macOS tests'], types: ['completed'] });
    expect(job?.if).toBe("(github.event.workflow_run.conclusion == 'failure' || github.event.workflow_run.conclusion == 'cancelled') && github.event.workflow_run.run_attempt < 3");
    expect(workflow.permissions?.actions).toBe('write');
  });

  it('reruns the failed jobs when a job was cancelled without a machine', () => {
    const result = run([...base, unstartedMac]);
    expect(result.code).toBe(0);
    expect(result.rerun).toContain('repos/o/r/actions/runs/7/rerun-failed-jobs');
  });

  it('does not rerun when a test failed for real, even beside an unstarted job', () => {
    expect(run([...base, unstartedMac, job_('tests on macOS (shard 1/2)', 'failure')]).rerun).toBe('');
    expect(run([...base, unstartedMac, job_('tests on macOS (shard 1/2)', 'timed_out')]).rerun).toBe('');
  });

  it('does not rerun a run that a newer run of the same branch replaced', () => {
    expect(run([...base, unstartedMac], runsOf([8, 'fork/r'], [7, 'fork/r'])).rerun).toBe('');
  });

  it('ignores a newer run from another repository that uses the same branch name', () => {
    expect(run([...base, unstartedMac], runsOf([9, 'other/fork'], [7, 'fork/r'])).rerun).toContain('runs/7/rerun-failed-jobs');
  });

  it('does not rerun a job that started and was then cancelled, or a run with nothing unstarted', () => {
    expect(run([...base, job_('tests on macOS (shard 2/2)', 'cancelled')]).rerun).toBe('');
    expect(run(base).rerun).toBe('');
  });
});
