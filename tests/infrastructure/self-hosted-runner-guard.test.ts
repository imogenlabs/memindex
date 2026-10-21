import { YAML } from 'bun';
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const workflowsDir = resolve(import.meta.dir, '../../.github/workflows');
const guard = "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository";

type Job = {
  'runs-on'?: string | string[] | { labels: string | string[] };
  if?: string;
};

describe('self-hosted runner fork protection', () => {
  for (const file of readdirSync(workflowsDir).filter(file => /\.ya?ml$/.test(file)).sort()) {
    const workflow = YAML.parse(readFileSync(resolve(workflowsDir, file), 'utf8')) as { jobs: Record<string, Job> };

    for (const [id, job] of Object.entries(workflow.jobs)) {
      const runner = job['runs-on'];
      const labels = typeof runner === 'object' && !Array.isArray(runner) ? runner.labels : runner;
      if (!(Array.isArray(labels) ? labels : [labels]).includes('self-hosted')) continue;

      it(`${file}: ${id} rejects fork pull requests before scheduling a runner`, () => {
        const condition = job.if?.trim().replace(/^\$\{\{\s*|\s*\}\}$/g, '');
        // Existing conditions must be ANDed with the parenthesized guard.
        expect(condition === guard || (
          condition?.startsWith(`(${guard}) && (`) && condition.endsWith(')')
        )).toBe(true);
      });
    }
  }
});
