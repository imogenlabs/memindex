import { YAML } from 'bun';
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Jobs choose their runner by repository visibility: the owner's self-hosted machines while the
// repository is private, GitHub-hosted machines once it is public. A fork pull request must never
// reach a self-hosted machine. The older guard test only sees literal label arrays, so it does not
// see these expression-valued runners; this one does.
const workflowsDir = resolve(import.meta.dir, '../../.github/workflows');
// Scheduled runs carry no repository payload, so upstream-watch reads visibility from a hosted job first.
const privatePredicates = ['github.event.repository.private == true', "needs.visibility.outputs.private == 'true'"];
// Either guard keeps fork pull requests off self-hosted machines; the second also keeps them off once public.
const forkGuards = [
  "github.event.repository.private != true || github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository",
  "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository",
];

type Job = { 'runs-on'?: unknown; if?: string };

const expressionJobs: Array<{ file: string; id: string; runner: string; condition: string }> = [];
for (const file of readdirSync(workflowsDir).filter(f => /\.ya?ml$/.test(f)).sort()) {
  const workflow = YAML.parse(readFileSync(resolve(workflowsDir, file), 'utf8')) as { jobs?: Record<string, Job> };
  for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
    const runner = job['runs-on'];
    if (typeof runner === 'string' && runner.includes('${{') && runner.includes('self-hosted')) {
      expressionJobs.push({ file, id, runner, condition: (job.if ?? '').trim().replace(/^\$\{\{\s*|\s*\}\}$/g, '') });
    }
  }
}

describe('runner choice by repository visibility', () => {
  it('finds the visibility-chosen jobs', () => {
    expect(expressionJobs.length).toBeGreaterThan(0);
  });

  for (const job of expressionJobs) {
    it(`${job.file}: ${job.id} uses self-hosted labels only while the repository is private`, () => {
      const body = job.runner.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
      const [whenPrivate, ...rest] = body.split('||');
      expect(privatePredicates.some(p => whenPrivate.trim().startsWith(`${p} && fromJSON(`))).toBe(true);
      expect(whenPrivate).toContain('self-hosted');
      const fallback = rest.join('||').trim();
      expect(fallback).toMatch(/^'(ubuntu|macos|windows)-[a-z0-9.]+'$/);
      expect(fallback).not.toContain('self-hosted');
    });

    it(`${job.file}: ${job.id} refuses fork pull requests while it can reach a self-hosted machine`, () => {
      expect(forkGuards.some(g => job.condition === g || job.condition.startsWith(`(${g}) && (`))).toBe(true);
    });
  }
});
