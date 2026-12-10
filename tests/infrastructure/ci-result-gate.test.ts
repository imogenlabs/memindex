import { YAML } from 'bun';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Main requires only the "CI result" check, so that one job must wait for every other CI job
// and fail when any of them failed or was cancelled. Skips by design (fork guards, the private
// macOS opt-in) must still pass.
type Step = { run?: string; env?: Record<string, string> };
type Job = { name?: string; needs?: string[] | string; if?: string; steps?: Step[] };
const workflow = YAML.parse(readFileSync(resolve(import.meta.dir, '../../.github/workflows/ci.yml'), 'utf8')) as { jobs: Record<string, Job> };
const gate = workflow.jobs['ci-result'];

describe('CI result gate', () => {
  it('exists under the name main requires and runs even when a needed job failed', () => {
    expect(gate?.name).toBe('CI result');
    expect(gate?.if?.replace(/^\$\{\{\s*|\s*\}\}$/g, '').trim()).toBe('always()');
  });

  it('waits for every other job in the CI workflow', () => {
    const needs = [gate?.needs ?? []].flat().sort();
    const others = Object.keys(workflow.jobs).filter(id => id !== 'ci-result').sort();
    expect(needs).toEqual(others);
  });

  it('counts both a failure and a cancellation as failing, and nothing else', () => {
    const step = gate!.steps!.find(s => s.env?.NEEDS_FAILED)!;
    expect(step.env!.NEEDS_FAILED.replace(/\s+/g, ' ')).toBe(
      "${{ contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') }}");
  });

  for (const [needsFailed, exitCode] of [['true', 1], ['false', 0]] as const) {
    it(`its step exits ${exitCode} when NEEDS_FAILED is ${needsFailed}`, () => {
      const step = gate!.steps!.find(s => s.env?.NEEDS_FAILED)!;
      const run = Bun.spawnSync(['bash', '-e', '-c', step.run!], {
        env: { PATH: process.env.PATH, NEEDS_FAILED: needsFailed }, stdout: 'pipe', stderr: 'pipe',
      });
      expect(run.exitCode).toBe(exitCode);
    });
  }
});
