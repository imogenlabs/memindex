import { YAML } from 'bun';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const root = resolve(import.meta.dir, '../..');
const workflow = (name: string) => YAML.parse(readFileSync(resolve(root, '.github/workflows', name), 'utf8'));
const require = createRequire(import.meta.url);
const sha = 'a'.repeat(40);
const repo = 'imogenlabs/memindex';
const run = (file: string, overrides = {}) => ({
  id: 100, head_sha: sha, path: `.github/workflows/${file}`,
  head_repository: { full_name: repo }, event: 'push',
  status: 'completed', conclusion: 'success', html_url: `https://github.com/${repo}/actions/runs/100`,
  ...overrides,
});

describe('release functional test prerequisite', () => {
  it('requires an API gate before any release packaging or publishing', () => {
    const release = workflow('npm-publish.yml');
    expect(release.jobs.release.needs).toContain('functional-tests');
    const gate = release.jobs['functional-tests'];
    expect(gate.permissions.actions).toBe('read');
    const step = gate.steps.find((step: any) => step.run?.includes('node scripts/check-release-ci.cjs'));
    expect(step).toBeDefined();
    expect(step.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(step.env.RELEASE_COMMIT).toContain('github.sha');
    expect(release.jobs.publish.needs).toBe('release');
  });

  it('starts CI and Windows for release tags, with Windows also on main', () => {
    for (const name of ['ci.yml', 'windows.yml']) {
      const triggers = workflow(name).on;
      expect(triggers.push.tags).toContain('v*');
      expect(triggers.push.branches).toContain('main');
      expect(triggers).toHaveProperty('workflow_dispatch');
    }
  });

  it('historical commit checks cannot enter the packaging or publish path', () => {
    const release = workflow('npm-publish.yml');
    expect(release.on.workflow_dispatch.inputs.check_commit.type).toBe('string');
    expect(release.jobs.release.if).toContain("inputs.check_commit == ''");
    const gate = release.jobs['functional-tests'];
    expect(gate.steps.find((step: any) => step.run?.includes('node scripts/check-release-ci.cjs')).env.DRY_RUN)
      .toBe('${{ inputs.dry_run }}');
  });
});

describe('exact commit API decision', () => {
  const evaluate = (runs: any[]) => require('../../scripts/check-release-ci.cjs').requireSuccessfulRun(sha, repo, 'ci.yml', runs);

  it('allows a completed successful run for the release commit', () => {
    expect(evaluate([run('ci.yml')]).id).toBe(100);
  });

  for (const [name, runs] of Object.entries({
    missing: [],
    failed: [run('ci.yml', { conclusion: 'failure' })],
    cancelled: [run('ci.yml', { conclusion: 'cancelled' })],
    skipped: [run('ci.yml', { conclusion: 'skipped' })],
    neutral: [run('ci.yml', { conclusion: 'neutral' })],
    timed_out: [run('ci.yml', { conclusion: 'timed_out' })],
    queued: [run('ci.yml', { status: 'queued', conclusion: null })],
    rerunning: [run('ci.yml', { status: 'in_progress', conclusion: 'success' })],
    wrong_commit: [run('ci.yml', { head_sha: 'b'.repeat(40) })],
    wrong_workflow: [run('windows.yml')],
    wrong_repository: [run('ci.yml', { head_repository: { full_name: 'someone/fork' } })],
    pull_request: [run('ci.yml', { event: 'pull_request' })],
    newer_failure: [run('ci.yml'), run('ci.yml', { id: 101, conclusion: 'failure' })],
    newer_pending: [run('ci.yml', { id: 101, status: 'in_progress', conclusion: null }), run('ci.yml')],
  })) {
    it(`refuses ${name}`, () => expect(() => evaluate(runs)).toThrow());
  }

  it('accepts a newer successful dispatch after an older failure', () => {
    expect(evaluate([run('ci.yml', { conclusion: 'failure' }), run('ci.yml', { id: 101, event: 'workflow_dispatch' })]).id).toBe(101);
  });

  it('accepts the workflow path ref suffix returned for a dispatch', () => {
    expect(evaluate([run('ci.yml', { path: '.github/workflows/ci.yml@refs/heads/main' })]).id).toBe(100);
  });
});

describe('release API client', () => {
  const check = (request: typeof fetch, overrides = {}) => require('../../scripts/check-release-ci.cjs').checkRelease({
    sha, repo, token: 'fixture-token', request, ...overrides,
  });
  const response = (runs: any[], total = runs.length) => Response.json({ total_count: total, workflow_runs: runs });

  it('queries both workflow endpoints with the full SHA and follows pagination', async () => {
    const urls: URL[] = [];
    const result = await check((async (url: string, options: RequestInit) => {
      const parsed = new URL(url);
      urls.push(parsed);
      expect(options.headers).toHaveProperty('Authorization', 'Bearer fixture-token');
      const file = parsed.pathname.includes('/ci.yml/') ? 'ci.yml' : 'windows.yml';
      if (file === 'ci.yml' && parsed.searchParams.get('page') === '1') {
        return response(Array.from({ length: 100 }, (_, id) => run(file, { id, head_sha: 'b'.repeat(40) })), 101);
      }
      return response([run(file)], file === 'ci.yml' ? 101 : 1);
    }) as typeof fetch);
    expect(result).toHaveLength(2);
    expect(urls).toHaveLength(3);
    for (const url of urls) {
      expect(url.searchParams.get('head_sha')).toBe(sha);
      expect(url.searchParams.get('per_page')).toBe('100');
      expect(url.searchParams.has('status')).toBe(false);
    }
  });

  it('refuses green CI when Windows is missing', async () => {
    await expect(check((async (url: string) => response(url.includes('/ci.yml/') ? [run('ci.yml')] : [])) as typeof fetch)).rejects.toThrow('windows.yml');
  });

  for (const status of [401, 403, 404, 429, 500]) {
    it(`fails closed on API HTTP ${status}`, async () => {
      await expect(check((async () => new Response('unavailable', { status })) as typeof fetch)).rejects.toThrow(String(status));
    });
  }

  it('fails closed on a network error', async () => {
    await expect(check((async () => { throw new Error('network unavailable'); }) as typeof fetch)).rejects.toThrow('network unavailable');
  });

  for (const body of [null, {}, { total_count: 1 }, { total_count: 1, workflow_runs: [] }]) {
    it(`refuses an incomplete API response: ${JSON.stringify(body)}`, async () => {
      await expect(check((async () => Response.json(body)) as typeof fetch)).rejects.toThrow();
    });
  }

  it('refuses a truncated search instead of overlooking a newer failure', async () => {
    await expect(check((async () => response(Array.from({ length: 100 }, () => run('ci.yml')), 1001)) as typeof fetch)).rejects.toThrow();
  });

  for (const overrides of [{ sha: 'main' }, { sha: '' }, { repo: '' }, { token: '' }]) {
    it(`rejects invalid configuration before making a request: ${JSON.stringify(overrides)}`, async () => {
      await expect(check((async () => { throw new Error('must not request'); }) as typeof fetch, overrides)).rejects.toThrow(/commit|repository|token/i);
    });
  }
});

describe('release gate command dry runs', () => {
  for (const scenario of ['missing', 'failed', 'green']) {
    it(`${scenario}: returns the expected exit status without publishing`, async () => {
      const server = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        fetch(request) {
          const file = new URL(request.url).pathname.includes('/ci.yml/') ? 'ci.yml' : 'windows.yml';
          const runs = scenario === 'missing' ? [] : [run(file, { conclusion: scenario === 'failed' ? 'failure' : 'success' })];
          return Response.json({ total_count: runs.length, workflow_runs: runs });
        },
      });
      try {
        const child = Bun.spawn(['node', 'scripts/check-release-ci.cjs'], {
          cwd: root, stdout: 'pipe', stderr: 'pipe',
          env: { ...process.env, GITHUB_API_URL: server.url.toString().replace(/\/$/, ''), GITHUB_REPOSITORY: repo,
            RELEASE_COMMIT: sha, GH_TOKEN: 'fixture-token', CHECK_COMMIT: sha, DRY_RUN: 'true' },
        });
        const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        expect(code).toBe(scenario === 'green' ? 0 : 1);
        expect(scenario === 'green' ? stdout : stderr).toContain(scenario === 'green' ? 'Release CI gate passed' : 'Release CI gate refused');
        console.log(`${scenario} dry run: exit ${code}; ${(stdout + stderr).trim()}`);
      } finally {
        server.stop(true);
      }
    });
  }

  it('rejects a historical commit override without dry-run mode', async () => {
    const { main } = require('../../scripts/check-release-ci.cjs');
    await expect(main({ CHECK_COMMIT: sha, DRY_RUN: 'false' })).rejects.toThrow('dry run');
  });
});
