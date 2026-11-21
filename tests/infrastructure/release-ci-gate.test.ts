import { YAML } from 'bun';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
const workflow = (name: string) => YAML.parse(readFileSync(resolve(root, '.github/workflows', name), 'utf8'));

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
});
