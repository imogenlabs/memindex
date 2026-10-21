import { YAML } from 'bun';
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove';

const workflow = YAML.parse(readFileSync(resolve(import.meta.dir, '../../.github/workflows/site.yml'), 'utf8')) as any;
const image = workflow.jobs.image;
const repository = 'ghcr.io/imogenlabs/memindex-site';

describe('site production publication', () => {
  it('schedules a replacement publisher when a worker-only main commit supersedes a site commit', () => {
    expect(workflow.on.push.branches).toContain('main');
    expect(workflow.on.push.paths).toBeUndefined();
    expect(workflow.on.push['paths-ignore']).toBeUndefined();
  });

  it('retains current publisher C when older B finishes verification after C behind running A', () => {
    // The default single pending slot lets B evict C before either freshness check runs.
    expect(image.concurrency.queue).toBe('max');
  });

  it('serializes publishers without cancelling running publications or serializing verification', () => {
    expect(image.concurrency?.group).toBeTruthy();
    expect(image.concurrency.group).not.toContain('${{');
    expect(image.concurrency['cancel-in-progress']).toBe(false);
    expect(workflow.jobs.site.concurrency).toBeUndefined();
    expect(workflow.concurrency.group).toContain('github.run_id');
  });

  it('builds only a commit tag before the guarded latest promotion', () => {
    const build = image.steps.find((step: any) => step.uses?.startsWith('docker/build-push-action@'));
    expect(build.with.tags.trim()).toBe(`${repository}:sha-${'${{ github.sha }}'}`);
    const promoteIndex = image.steps.findIndex((step: any) => step.name === 'Publish latest only for current main');
    expect(promoteIndex).toBeGreaterThan(image.steps.indexOf(build));
    expect(image.steps[promoteIndex].env.BUILT_DIGEST).toBe(`\${{ steps.${build.id}.outputs.digest }}`);
  });

  // Execute the workflow shell, replacing only external Git/registry calls.
  for (const scenario of [
    { name: 'current main', main: 'current', sha: 'current', gitExit: 0, publishes: true },
    { name: 'older run after newer main', main: 'newer', sha: 'older', gitExit: 0, publishes: false },
    { name: 'failed main lookup', main: '', sha: 'current', gitExit: 2, publishes: false },
  ]) {
    it(`handles ${scenario.name} before changing latest`, () => {
      const promote = image.steps.find((step: any) => step.name === 'Publish latest only for current main');
      expect(promote).toBeDefined();
      expect(promote.shell).toBe('bash'); // Explicit bash enables -e and pipefail in Actions.
      const root = mkdtempSync(join(tmpdir(), 'site-publication-'));
      const calls = join(root, 'docker-calls');
      const gitCalls = join(root, 'git-calls');
      try {
        writeFileSync(join(root, 'git'), '#!/bin/sh\nprintf "%s\\n" "$*" > "$GIT_CALLS"\nif [ "$GIT_EXIT" != 0 ]; then exit "$GIT_EXIT"; fi\nprintf "%s\\trefs/heads/main\\n" "$MAIN_SHA"\n', { mode: 0o755 });
        writeFileSync(join(root, 'docker'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$DOCKER_CALLS"\n', { mode: 0o755 });
        const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', promote.run], {
          env: { ...process.env, ...promote.env, PATH: `${root}:/usr/bin:/bin`,
            GITHUB_SHA: scenario.sha, MAIN_SHA: scenario.main, GIT_EXIT: String(scenario.gitExit),
            BUILT_DIGEST: 'sha256:fixture', DOCKER_CALLS: calls, GIT_CALLS: gitCalls },
          encoding: 'utf8', timeout: 5000,
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(scenario.gitExit ? scenario.gitExit : 0);
        expect(readFileSync(gitCalls, 'utf8').trim()).toBe('ls-remote --exit-code origin refs/heads/main');
        expect(existsSync(calls)).toBe(scenario.publishes);
        if (scenario.publishes) {
          expect(readFileSync(calls, 'utf8').trim()).toBe(`buildx imagetools create --tag ${repository}:latest ${repository}@sha256:fixture`);
        }
      } finally {
        removeTree(root, tmpdir());
      }
    });
  }
});
