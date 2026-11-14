import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const skills = ['cloud-sync', 'timeline-report', 'weekly-digests', 'mode-creator'];
const root = mkdtempSync(join(tmpdir(), 'memindex-skill-identity-'));
const secret = 'a'.repeat(64);
const seen: Array<{ path: string; secret?: string }> = [];
let server: Server;
let url: string;
let mode: 'ours' | 'impostor' | 'redirect' = 'impostor';

beforeAll(async () => {
  writeFileSync(join(root, 'worker-secret'), secret, { mode: 0o600 });
  server = createServer((req, res) => {
    const request = new URL(req.url!, 'http://127.0.0.1');
    seen.push({ path: request.pathname, secret: req.headers['x-memindex-secret'] as string | undefined });
    if (request.pathname === '/api/health') {
      const challenge = request.searchParams.get('challenge') ?? '';
      const proof = createHmac('sha256', secret).update('memindex-worker-identity:' + challenge).digest('hex');
      res.end(JSON.stringify(mode === 'impostor' ? { status: 'ok' } : { proof }));
    } else if (mode === 'redirect') {
      res.writeHead(307, { Location: '/stolen' }).end();
    } else {
      res.end('verified response');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fixture port');
  url = `http://127.0.0.1:${address.port}/api/sync/status`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  removeTree(root, tmpdir());
});

async function request(skill: string) {
  const skillDir = join(import.meta.dir, '../../plugin/skills', skill);
  const doc = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  const helper = doc.match(/^memcurl\(\) \{[^]*?; \}/m)?.[0];
  expect(helper).toBeDefined();
  seen.length = 0;
  const child = Bun.spawn(['bash', '-c', helper + '\nmemcurl "$REQUEST_URL"'], {
    env: { ...process.env, MEMINDEX_DATA_DIR: root, MEMINDEX_SKILL_DIR: skillDir, REQUEST_URL: url },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, exit };
}

for (const skill of skills) describe(`${skill} worker identity`, () => {
  it('sends an impostor only a challenge, never the install secret', async () => {
    mode = 'impostor';
    const result = await request(skill);
    expect(result.exit).not.toBe(0);
    expect(seen).toEqual([{ path: '/api/health', secret: undefined }]);
  });

  it('reads from a worker that proves it holds the install secret', async () => {
    mode = 'ours';
    const result = await request(skill);
    expect(result.exit).toBe(0);
    expect(result.stdout).toBe('verified response');
    expect(seen).toEqual([{ path: '/api/health', secret: undefined }, { path: '/api/sync/status', secret }]);
  });

  it('does not follow an authenticated redirect', async () => {
    mode = 'redirect';
    const result = await request(skill);
    expect(result.exit).not.toBe(0);
    expect(seen.some(request => request.path === '/stolen')).toBe(false);
  });
});
