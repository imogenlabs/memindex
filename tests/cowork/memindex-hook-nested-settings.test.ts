import { expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOOK = join(import.meta.dir, '../../integrations/cowork/scripts/memindex-hook.mjs');

it.each([
  ['inside the env block', { env: { MEMINDEX_API_KEY: 'saved-token', MEMINDEX_PROJECT_ID: 'proj-saved' } }],
  ['at the top level beside an unrelated env block', { apiKey: 'saved-token', projectId: 'proj-saved', env: { MEMINDEX_MODEL: 'haiku' } }],
  ['split between the two', { projectId: 'proj-saved', env: { MEMINDEX_API_KEY: 'saved-token' } }],
])('Cowork signs in with hosted credentials saved %s of settings.json', async (_name, settings) => {
  const home = mkdtempSync(join(tmpdir(), 'cowork-nested-settings-'));
  const authorizations: Array<string | undefined> = [];
  const server = createServer((request, response) => {
    authorizations.push(request.headers.authorization);
    request.resume();
    response.writeHead(202, { 'content-type': 'application/json' });
    response.end('{"accepted":1}');
  });
  try {
    mkdirSync(join(home, '.memindex'));
    writeFileSync(join(home, '.memindex', 'settings.json'), JSON.stringify(settings));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve, reject) => {
      const child = execFile('node', [HOOK, 'observation'], {
        env: { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, MEMINDEX_API_BASE: `http://127.0.0.1:${port}` },
        timeout: 10_000,
      }, error => error ? reject(error) : resolve());
      child.stdin!.end(JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_use_id: 't' }));
    });
    expect(authorizations).toEqual(['Bearer saved-token']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
});

it('Cowork falls back to top-level apiKey and projectId when env only sets other MEMINDEX_* keys', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cowork-mixed-settings-'));
  const authorizations: Array<string | undefined> = [];
  const server = createServer((request, response) => {
    authorizations.push(request.headers.authorization);
    request.resume();
    response.writeHead(202, { 'content-type': 'application/json' });
    response.end('{"accepted":1}');
  });
  try {
    mkdirSync(join(home, '.memindex'));
    writeFileSync(join(home, '.memindex', 'settings.json'), JSON.stringify({
      apiKey: 'top-level-token',
      projectId: 'proj-top',
      env: {
        MEMINDEX_MODEL: 'claude-sonnet-4-5',
      },
    }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve, reject) => {
      const child = execFile('node', [HOOK, 'observation'], {
        env: { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, MEMINDEX_API_BASE: `http://127.0.0.1:${port}` },
        timeout: 10_000,
      }, error => error ? reject(error) : resolve());
      child.stdin!.end(JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_use_id: 't' }));
    });
    expect(authorizations).toEqual(['Bearer top-level-token']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
});
