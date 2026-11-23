import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const root = join(import.meta.dir, '../..');
const notice = 'Windows reserved the usual port 39038; using 51038.';
const sandboxes: string[] = [];

afterEach(() => {
  for (const sandbox of sandboxes.splice(0)) removeTree(sandbox, tmpdir());
});

function run(script: string): string {
  const sandbox = mkdtempSync(join(tmpdir(), 'memindex-port-reporting-'));
  sandboxes.push(sandbox);
  const result = spawnSync(process.execPath, ['--eval', `
    import { mock } from 'bun:test';
    const isolation = { ...await import('./src/shared/worker-isolation.ts') };
    mock.module('./src/shared/worker-isolation.ts', () => ({
      ...isolation,
      windowsPortFallbackNotice: (port) => port === 51038 ? ${JSON.stringify(notice)} : undefined,
    }));
    ${script}
  `], {
    cwd: root,
    encoding: 'utf-8',
    timeout: 20_000,
    env: {
      ...process.env,
      HOME: sandbox,
      MEMINDEX_DATA_DIR: join(sandbox, '.memindex'),
      CLAUDE_CONFIG_DIR: join(sandbox, '.claude'),
      MEMINDEX_WORKER_PORT: '51038',
      MEMINDEX_TELEMETRY: '0',
      DO_NOT_TRACK: '1',
    },
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return result.stdout;
}

describe('Windows replacement port reporting', () => {
  it('doctor names the running port and why it changed', () => {
    const output = run(`
      const auth = { ...await import('./src/shared/worker-auth.ts') };
      mock.module('./src/shared/worker-auth.ts', () => ({
        ...auth, readWorkerSecret: () => { throw new Error('isolated test has no secret'); },
      }));
      globalThis.fetch = async () => new Response(JSON.stringify({ pid: 123, version: 'test' }));
      const { probeWorkerHealth } = await import('./src/npx-cli/commands/doctor.ts');
      const health = await probeWorkerHealth('127.0.0.1', '51038', process.env.MEMINDEX_DATA_DIR, null);
      console.log(health.detail);
    `);
    expect(output).toContain('healthy at http://127.0.0.1:51038');
    expect(output).toContain(notice);
  });

  it('status names the running port and why it changed', () => {
    const output = run(`
      const auth = { ...await import('./src/shared/worker-auth.ts') };
      mock.module('./src/shared/worker-auth.ts', () => ({ ...auth, verifyWorkerIdentity: async () => false }));
      const worker = { ...await import('./src/shared/worker-utils.ts') };
      mock.module('./src/shared/worker-utils.ts', () => ({
        ...worker,
        getWorkerPort: () => 51038,
        fetchWithTimeout: async () => new Response(JSON.stringify({ pid: 123 })),
      }));
      process.argv = [process.execPath, ${JSON.stringify(join(root, 'src/services/worker-service.ts'))}, 'status'];
      process.env.MEMINDEX_MANAGED = 'true';
      await import('./src/services/worker-service.ts');
    `);
    expect(output).toContain('Worker is running');
    expect(output).toContain('Port: 51038');
    expect(output).toContain(notice);
  });
});
