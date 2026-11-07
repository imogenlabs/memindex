import { describe, expect, it } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import { identityProofFor } from '../helpers/worker-identity.js';

async function supportsIpv6Loopback(): Promise<boolean> {
  const probe = http.createServer();
  return new Promise((resolve, reject) => {
    probe.once('error', (error: NodeJS.ErrnoException) => {
      probe.close(() => undefined);
      if (['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT'].includes(error.code ?? '')) {
        resolve(false);
      } else {
        reject(error);
      }
    });
    probe.listen(0, '::1', () => {
      probe.close(error => error ? reject(error) : resolve(true));
    });
  });
}

const ipv6LoopbackSupported = await supportsIpv6Loopback();

async function searchAgainst(host: string, listenHost: string, settingsOnly = false): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'memindex-search-ipv6-'));
  // search needs an installed copy; the current folder never counts as one.
  const installed = join(root, 'plugins', 'cache', 'memindex', 'memindex', '1.0.0', 'scripts');
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, 'worker-service.cjs'), '');
  getOrCreateWorkerSecret(root);
  const urls: string[] = [];
  const result = { observations: [{ id: 7, title: 'Native search result' }] };
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    const proof = identityProofFor(`http://worker${request.url ?? '/'}`, root);
    if (request.url?.startsWith('/api/health?') && proof.proof) {
      response.end(JSON.stringify({ status: 'ok', ...proof }));
      return;
    }
    urls.push(request.url ?? '');
    response.end(JSON.stringify(result));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, listenHost, resolve);
    });
    const port = (server.address() as AddressInfo).port;
    const modulePath = join(import.meta.dir, '../../src/npx-cli/commands/runtime.ts');
    const env: NodeJS.ProcessEnv = { ...process.env, MEMINDEX_DATA_DIR: root, CLAUDE_CONFIG_DIR: root,
      MEMINDEX_TELEMETRY: '0', DO_NOT_TRACK: '1' };
    delete env.MEMINDEX_WORKER_HOST;
    delete env.MEMINDEX_WORKER_PORT;
    if (settingsOnly) {
      writeFileSync(join(root, 'settings.json'), JSON.stringify({
        MEMINDEX_WORKER_HOST: host, MEMINDEX_WORKER_PORT: String(port),
      }));
    } else {
      env.MEMINDEX_WORKER_HOST = host;
      env.MEMINDEX_WORKER_PORT = String(port);
    }
    const child = Bun.spawn({
      cmd: [process.execPath, '-e', `import { runSearchCommand } from ${JSON.stringify(modulePath)};
        const nativeFetch = globalThis.fetch;
        globalThis.fetch = ((url, ...rest) => {
          if (new URL(String(url)).port !== ${JSON.stringify(String(port))}) {
            throw new Error('Refusing a request outside the isolated fixture listener');
          }
          return nativeFetch(url, ...rest);
        });
        await runSearchCommand(['query', '&', '日本語']);`],
      cwd: join(import.meta.dir, '../..'),
      env,
      stdout: 'pipe', stderr: 'pipe',
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect({ exitCode, stderr }).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(stdout)).toEqual(result);
    expect(urls).toEqual(['/api/search?query=' + encodeURIComponent('query & 日本語')]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}

describe('npx search native worker host URLs', () => {
  it.skipIf(!ipv6LoopbackSupported)('searches an unbracketed IPv6 loopback host', async () => {
    await searchAgainst('::1', '::1');
  });
  it.skipIf(!ipv6LoopbackSupported)('preserves an already bracketed IPv6 host', async () => {
    await searchAgainst('[::1]', '::1');
  });
  it('loads the saved custom worker host and port when environment overrides are absent', async () => {
    await searchAgainst('127.0.0.1', '127.0.0.1', true);
  });
  it('preserves IPv4 and query encoding', async () => {
    await searchAgainst('127.0.0.1', '127.0.0.1');
  });
});
