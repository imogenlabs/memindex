import { describe, expect, it } from 'bun:test';
import { YAML } from 'bun';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { removeTree } from '../../src/shared/safe-remove.js';

const workflow = YAML.parse(readFileSync(join(import.meta.dir, '../../.github/workflows/upstream-watch.yml'), 'utf8'));

describe('daily watch workflow', () => {
  it.each([{ blocked: true, reason: 'would open 16 issues; limit is 15' }, { blocked: false, issues: 15 }])(
    'keeps a refusal or exhausted budget red without opening a failure issue (%j)', async plan => {
    const root = mkdtempSync(join(tmpdir(), 'memindex-watch-refusal-'));
    try {
      mkdirSync(join(root, 'report'));
      writeFileSync(join(root, 'report/delivery-plan.json'), JSON.stringify(plan));
      const step = workflow.jobs.watch.steps.find((step: any) => step.name === 'Report operational failure');
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
      const execute = new AsyncFunction('require', 'process', 'github', 'context', 'core', step.with.script);
      const writes: unknown[] = [], errors: string[] = [];
      await execute(require, { env: { WATCH_WORK: root } }, {
        paginate: async () => [], rest: { issues: { listForRepo: {},
          create: async (value: unknown) => writes.push(value), createComment: async (value: unknown) => writes.push(value),
        } },
      }, { repo: {} }, { setFailed: (message: string) => errors.push(message) });
      expect(writes).toHaveLength(0);
      expect(errors.join(' ')).toContain('15');
    } finally { removeTree(root, tmpdir()); }
  });

  it('schedules a serialized self-hosted job with issue access and retained failure reports', () => {
    expect(workflow.on.schedule).toEqual([{ cron: '43 11 * * *' }]);
    expect(workflow.on.workflow_dispatch.inputs.from.type).toBe('string');
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
    expect(workflow.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(workflow.jobs.watch['runs-on']).toContain('self-hosted');
    expect(workflow.jobs.watch.steps.find((step: any) => step.uses?.startsWith('actions/upload-artifact@')).if).toContain('always()');
    expect(workflow.jobs.watch.steps.find((step: any) => step.name === 'Report operational failure').if).toBe('failure()');
  });

  it('captures scan exit codes under the Actions errexit shell', () => {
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

  it('publishes only completed scans and keeps a successful security delivery green', () => {
    const steps = workflow.jobs.watch.steps;
    const publish = steps.find((step: any) => step.name === 'Deliver fixes and then advance checkpoint');
    const reject = steps.find((step: any) => step.name === 'Reject incomplete scans');
    const enabled = (condition: string, status: string) => new Function('steps', 'env', 'always', 'failure', `return (${condition})`)(
      { scan: { outputs: { status } } }, { WATCH_FROM: '', WATCH_PATHS: '' }, () => true, () => false);
    expect(enabled(publish.if, '0')).toBe(true);
    for (const status of ['1', '2']) {
      expect(enabled(publish.if, status)).toBe(false);
      expect(enabled(reject.if, status)).toBe(true);
    }
    for (const step of steps.slice(steps.indexOf(publish) + 1)) {
      if (step.run && enabled(step.if, '0')) {
        const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', step.run], { encoding: 'utf8' });
        expect(result.status).toBe(0);
      }
    }
  });

  it.each([false, true])('retains delivery outcomes after publication (rejected: %s)', async rejected => {
    const root = mkdtempSync(join(tmpdir(), 'memindex-watch-delivery-'));
    const out = join(root, 'report');
    mkdirSync(out);
    const from = 'a'.repeat(40), to = 'b'.repeat(40);
    writeFileSync(join(out, 'report.json'), JSON.stringify({ from, to, target: 'c'.repeat(40), paths: [], rows: [
      { commit: 'd'.repeat(40), title: 'fix(auth): reject invalid credentials', kind: 'security', status: 'applies', reason: 'review required', paths: [], area: 'server' },
    ] }));
    const server = Bun.serve({ port: 0, fetch(request) {
      if (rejected) return new Response('Rejected fixture credentials', { status: 401 });
      if (request.method === 'GET') return Response.json([{ number: 1, body: `<!-- upstream-watch-state -->\n\`\`\`json\n{"lastChecked":"${from}"}\n\`\`\`` }]);
      return Response.json({});
    } });
    try {
      let result: number | undefined;
      let retained: Record<string, string> = {};
      for (const step of workflow.jobs.watch.steps) {
        if (step.name === 'Deliver fixes and then advance checkpoint') {
          const proc = Bun.spawn(['bash', '-e', '-o', 'pipefail', '-c', step.run], {
            cwd: join(import.meta.dir, '../..'), stdout: 'pipe', stderr: 'pipe', env: {
              ...process.env, WATCH_WORK: root, GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'fixture-token',
              GITHUB_API_URL: `http://127.0.0.1:${server.port}`, WATCH_NOTIFY: '',
            },
          });
          result = await proc.exited;
        }
        if (step.uses?.startsWith('actions/upload-artifact@') && (result !== 1 || step.if?.includes('always()'))) {
          const artifactPath = step.with.path.replace('${{ env.WATCH_WORK }}', root);
          retained = Object.fromEntries(readdirSync(artifactPath).map(file => [file, readFileSync(join(artifactPath, file), 'utf8')]));
        }
      }
      expect(result).toBe(rejected ? 1 : 0);
      expect(retained['report.json']).toBeDefined();
      if (rejected) expect(retained['failure.md']).toContain('HTTP 401');
      else {
        expect(retained['delivered.json']).toBeDefined();
        expect(JSON.parse(retained['delivered.json']).lastChecked).toBe(to);
      }
    } finally { server.stop(true); removeTree(root, tmpdir()); }
  });
});
