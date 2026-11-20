import { describe, expect, it } from 'bun:test';
import { YAML } from 'bun';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { removeTree } from '../../src/shared/safe-remove.js';

const workflow = YAML.parse(readFileSync(join(import.meta.dir, '../../.github/workflows/upstream-watch.yml'), 'utf8'));

describe('daily watch workflow', () => {
  it('schedules a serialized self-hosted job with issue access and retained failure reports', () => {
    expect(workflow.on.schedule).toEqual([{ cron: '43 11 * * *' }]);
    expect(workflow.on.workflow_dispatch.inputs.from.type).toBe('string');
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
    expect(workflow.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(workflow.jobs.watch['runs-on']).toContain('self-hosted');
    expect(workflow.jobs.watch.steps.find((step: any) => step.uses?.startsWith('actions/upload-artifact@')).if).toContain('always()');
    expect(workflow.jobs.watch.steps.find((step: any) => step.name === 'Report operational failure').if).toBe('failure()');
  });

  it('captures scan exit codes under the Actions errexit shell so security findings can be delivered', () => {
    const root = mkdtempSync(join(tmpdir(), 'memindex-watch-workflow-'));
    try {
      writeFileSync(join(root, 'node'), '#!/bin/sh\nexit "$WATCH_TEST_STATUS"\n', { mode: 0o755 });
      const step = workflow.jobs.watch.steps.find((step: any) => step.id === 'scan');
      for (const status of [0, 1, 2]) {
        const output = join(root, `output-${status}`);
        const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', step.run], {
          cwd: root, encoding: 'utf8', env: {
            ...process.env, PATH: `${root}:${process.env.PATH}`, WATCH_TEST_STATUS: String(status),
            WATCH_WORK: root, GITHUB_WORKSPACE: root, GITHUB_OUTPUT: output, WATCH_FROM: 'baseline', WATCH_PATHS: '',
          },
        });
        expect(result.status).toBe(status);
        expect(readFileSync(output, 'utf8').trim()).toBe(`status=${status}`);
      }
    } finally { removeTree(root, tmpdir()); }
  });
});
