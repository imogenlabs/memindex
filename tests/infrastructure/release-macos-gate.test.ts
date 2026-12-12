import { YAML } from 'bun';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// npm never gets a release whose exact commit has not passed the macOS tests (Michael runs macOS).
const root = resolve(import.meta.dir, '../..');
const workflow = (name: string) => YAML.parse(readFileSync(resolve(root, '.github/workflows', name), 'utf8'));
const { checkRelease } = require('../../scripts/check-release-ci.cjs');
const sha = 'a'.repeat(40);
const repo = 'imogenlabs/memindex';
const run = (file: string, extra: Record<string, unknown> = {}) => ({
  id: 100, head_sha: sha, path: `.github/workflows/${file}`, event: 'workflow_dispatch', status: 'completed',
  conclusion: 'success', head_repository: { full_name: repo }, html_url: `https://x/${file}`, ...extra,
});
const serve = (runs: any[]) => (async () => Response.json({ total_count: runs.length, workflow_runs: runs })) as unknown as typeof fetch;

describe('release macOS gate', () => {
  it('the publish gate job requires the macOS tests after CI and Windows', () => {
    const steps = workflow('npm-publish.yml').jobs['functional-tests'].steps;
    const ci = steps.findIndex((s: any) => s.run === 'node scripts/check-release-ci.cjs');
    const mac = steps.findIndex((s: any) => s.run === 'node scripts/check-release-macos.cjs');
    expect(mac).toBeGreaterThan(ci);
    expect(steps[mac].env.RELEASE_COMMIT).toContain('github.sha');
    expect(steps[mac].if).toBe("github.event_name != 'pull_request'");
  });

  it('macOS tests can run on a release tag or by dispatch', () => {
    const on = workflow('macos.yml').on;
    expect(on.push.tags).toContain('v*');
    expect(on).toHaveProperty('workflow_dispatch');
  });

  it('passes only when the macOS workflow succeeded on the exact commit', async () => {
    const check = (runs: any[]) => checkRelease({ sha, repo, token: 't', request: serve(runs), workflowFiles: ['macos.yml'] });
    expect((await check([run('macos.yml')]))[0].id).toBe(100);
    await expect(check([])).rejects.toThrow('macos.yml: no push or dispatch run');
    await expect(check([run('macos.yml', { conclusion: 'failure' })])).rejects.toThrow('completed/failure');
    await expect(check([run('macos.yml', { status: 'in_progress', conclusion: null })])).rejects.toThrow('in_progress');
    await expect(check([run('ci.yml')])).rejects.toThrow('macos.yml');
  });
});
