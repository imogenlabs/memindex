import { identityProofFor } from '../helpers/worker-identity.js';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import { describe, expect, it } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Without format=json, /api/search answers in the MCP tool shape
// ({ content: [{ type: 'text', text }] }, SearchManager.search). The CLI must
// print that rendered text, not the JSON wrapper around it.
describe('npx memindex search output', () => {
  async function runSearchAgainst(body: unknown): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const root = mkdtempSync(join(tmpdir(), 'memindex-search-output-'));
    getOrCreateWorkerSecret(root);
    const server = http.createServer((_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      const url = new URL(_request.url!, 'http://127.0.0.1');
      response.end(JSON.stringify(url.pathname === '/api/health' ? { status: 'ok', ...identityProofFor(url, root) } : body));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const port = (server.address() as AddressInfo).port;
      const modulePath = join(import.meta.dir, '../../src/npx-cli/commands/runtime.ts');
      const env: NodeJS.ProcessEnv = { ...process.env, MEMINDEX_DATA_DIR: root, CLAUDE_CONFIG_DIR: root,
        MEMINDEX_WORKER_SCRIPT_PATH: join(import.meta.dir, '../../plugin/scripts/worker-service.cjs'), MEMINDEX_TELEMETRY: '0', DO_NOT_TRACK: '1', MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: String(port) };
      const child = Bun.spawn({
        cmd: [process.execPath, '-e', `import { runSearchCommand } from ${JSON.stringify(modulePath)};
          await runSearchCommand(['auth']);`],
        cwd: join(import.meta.dir, '../..'),
        env,
        stdout: 'pipe', stderr: 'pipe',
      });
      const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { exitCode, stdout, stderr };
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('prints the worker\'s rendered result text', async () => {
    const text = 'Found 1 result(s) matching "auth"\n\n| ID | Time | T | Title | Read |\n| #7 | 3:00 PM | 🔵 | Fix JWT refresh | ~120 |';
    const { exitCode, stdout, stderr } = await runSearchAgainst({ content: [{ type: 'text', text }] });
    expect(exitCode, stderr).toBe(0);
    expect(stdout.trim()).toBe(text);
  }, 30_000);

  it('exits non-zero when the worker reports an error result', async () => {
    const { exitCode, stdout, stderr } = await runSearchAgainst({ content: [{ type: 'text', text: 'Search failed: boom' }], isError: true });
    expect(exitCode).toBe(1);
    expect(stdout.trim(), stderr).toBe('Search failed: boom');
  }, 30_000);
});
