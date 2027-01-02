import { afterEach, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { spawnSync } from 'child_process';
import { removeTree } from '../../src/shared/safe-remove.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, dirname(root)); });
const hook = join(import.meta.dir, '../../integrations/cowork/scripts/memindex-hook.mjs');
const apiKey = 'fixture-configured-key-12345678901234567890';

function capture(toolResponse: unknown): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'memindex-cowork-redaction-'));
  roots.push(root);
  const captured = join(root, 'request.json');
  const child = spawnSync(process.execPath, ['-e', `
    const { writeFileSync } = await import('node:fs');
    globalThis.fetch = async (url, options) => {
      writeFileSync(process.env.CAPTURED, options.body);
      return new Response('{}', { status: 202 });
    };
    process.argv = ['bun', ${JSON.stringify(hook)}, 'observation'];
    await import(${JSON.stringify(hook)});
  `], {
    env: { ...process.env, HOME: root, MEMINDEX_DATA_DIR: join(root, 'data'), MEMINDEX_API_BASE: 'https://fixture.invalid', MEMINDEX_API_KEY: apiKey, MEMINDEX_PROJECT_ID: 'fixture', CAPTURED: captured },
    input: JSON.stringify({ tool_name: 'Read', tool_input: {}, tool_response: toolResponse }),
    encoding: 'utf8', timeout: 10_000,
  });
  expect(child.status).toBe(0);
  return JSON.stringify(JSON.parse(readFileSync(captured, 'utf8')).payload);
}

for (const nested of [false, true]) {
  it(`redacts a complete private key before the tool field cap (${nested ? 'nested' : 'string'})`, () => {
    const key = '-----BEGIN PRIVATE KEY-----\nprivate-material' + 'a'.repeat(1000) + '\n-----END PRIVATE KEY-----';
    const field = 'x'.repeat(5900) + key;
    const payload = capture(nested ? { content: field } : field);
    expect(payload).not.toContain('private-material');
    expect(payload).not.toContain('BEGIN PRIVATE KEY');
    expect(payload).toContain('[memindex-redacted]');
  });
}

for (const nested of [false, true]) {
  it(`redacts the configured API key before the field cap cuts off its tail (${nested ? 'nested' : 'string'})`, () => {
    const field = 'x'.repeat(5960) + apiKey;
    const payload = capture(nested ? { content: field } : field);
    expect(payload).not.toContain(apiKey.slice(0, 10));
    expect(payload).toContain('[memindex-redacted]');
  });
}

it('redacts an unfinished private key through the end of its field', () => {
  const payload = capture('before\n-----BEGIN RSA PRIVATE KEY-----\nprivate-material');
  expect(payload).not.toContain('private-material');
  expect(payload).toContain('[memindex-redacted]');
});

it('redacts secrets in colored terminal output', () => {
  const color = (text: string) => `\x1b[01;31m\x1b[K${text}\x1b[m\x1b[K`;
  const github = 'ghp_' + 'G'.repeat(36);
  const output = [
    color(github),
    `GITHUB_TOKEN=${color(github)}`,
    `GITHUB_TOKEN=${color('ghp_')}${'G'.repeat(36)}`,
    `token=${color('abc')} password="hunter2secret"`,
    `password=${color('plumjam9jars')}`,
    `phx_${'A'.repeat(43)}\x1b[31mBBBBB\x1b[m`,
  ].join('\n');
  const payload = capture(output);
  expect(payload).not.toContain('G'.repeat(36));
  expect(payload).not.toContain('hunter2secret');
  expect(payload).not.toContain('abc');
  expect(payload).not.toContain('plumjam9jars');
  expect(payload).not.toContain('BBBBB');
  expect(payload).toContain('[memindex-redacted]');
});

it('redacts short letters-only base64 registry logins in Docker config and .npmrc', () => {
  const dockerLogin = btoa('user:pass');
  const npmLogin = btoa('user:abcdefghij');
  const npmPass = btoa('abcdefghijkl');
  const output = [
    `{"auths":{"registry.example.invalid":{"auth":"${dockerLogin}"}}}`,
    `//registry.example.invalid/:_auth=${npmLogin}`,
    `//registry.example.invalid/:_password=${npmPass}`,
    '{"auth":"serviceAccount"}',
  ].join('\n');
  const payload = capture(output);
  expect(payload).not.toContain(dockerLogin);
  expect(payload).not.toContain(npmLogin);
  expect(payload).not.toContain(npmPass);
  expect(payload).toContain('serviceAccount');
  expect(payload).toContain('[memindex-redacted]');
});

it('redacts base64-encoded DSA, encrypted Sigstore, and encrypted cosign private keys', () => {
  const keys = [
    btoa('-----BEGIN DSA ' + 'PRIVATE KEY-----\n' + 'A'.repeat(300)),
    btoa('-----BEGIN ENCRYPTED SIGSTORE ' + 'PRIVATE KEY-----\n' + 'A'.repeat(300)),
    btoa('-----BEGIN ENCRYPTED COSIGN ' + 'PRIVATE KEY-----\n' + 'A'.repeat(300)),
  ];
  const payload = capture(keys.join('\n'));
  for (const key of keys) {
    expect(payload).not.toContain(key.slice(0, 32));
  }
  expect(payload).toContain('[memindex-redacted]');
});
