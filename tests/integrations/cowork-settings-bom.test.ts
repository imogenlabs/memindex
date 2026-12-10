import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const HOOK_SCRIPT = path.resolve(import.meta.dir, '../../integrations/cowork/scripts/memindex-hook.mjs');

function runHook(args: string[], input: string, env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile('node', [HOOK_SCRIPT, ...args], { env, timeout: 15_000 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout, stderr });
    });
    child.stdin?.end(input);
  });
}

describe('Cowork hook settings.json UTF-8 BOM handling', () => {
  let root: string;
  let server: Server;
  let port: number;
  let hits: Array<{ url: string; auth: string | undefined }>;

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'cowork-settings-bom-'));
    hits = [];
    server = createServer((req, res) => {
      hits.push({ url: req.url ?? '', auth: req.headers.authorization });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server port');
    port = address.port;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    removeTree(root, tmpdir());
  });

  it('reads pairing credentials from a UTF-8 BOM-prefixed settings.json', async () => {
    const home = path.join(root, 'home');
    mkdirSync(path.join(home, '.memindex'), { recursive: true });
    writeFileSync(
      path.join(home, '.memindex', 'settings.json'),
      '\uFEFF' + JSON.stringify({
        apiBase: `http://127.0.0.1:${port}`,
        apiKey: 'bom-test-key',
        projectId: 'bom-project',
      }),
      'utf8',
    );

    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.MEMINDEX_API_BASE;
    delete env.MEMINDEX_API_KEY;
    delete env.MEMINDEX_PROJECT_ID;

    const { stdout } = await runHook(['status'], '', env);

    expect(stdout).toContain('project  : bom-project');
    expect(stdout).toContain('api key  : configured');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].auth).toBe('Bearer bom-test-key');
  });
});
