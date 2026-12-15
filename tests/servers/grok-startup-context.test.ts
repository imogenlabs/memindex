import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import express from 'express';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from '../helpers/esbuild-build';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { identityProofFor } from '../helpers/worker-identity.js';
import { RECORDED_NOTE } from '../../src/shared/mcp-recorded-note.js';

interface FixtureOptions {
  grok?: boolean;
  failContext?: boolean | 'disconnect';
  excluded?: boolean;
  memoryInstructions?: boolean;
  hookFixture?: 'oversize' | 'hang' | 'nonzero';
}

const repository = join(import.meta.dir, '../..');
// A hung hook is abandoned after the MCP server's own 10 s startup limit, so this test spends 10 s
// waiting by design. Give it that wait plus the 20 s every other test has.
const HUNG_HOOK_TEST_LIMIT_MS = 30_000;
let bundleRoot: string;
beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'memindex-grok-node-'));
  await build({
    entryPoints: [join(repository, 'src/servers/mcp-server.ts')],
    outfile: join(bundleRoot, 'mcp-server.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    external: ['bun:*'],
    logLevel: 'silent',
  });
  // The MCP consumer is Node. A Bun runner would hide accidental transitive
  // SQLite imports, even when every protocol assertion happened to pass.
  expect(readFileSync(join(bundleRoot, 'mcp-server.cjs'), 'utf8')).not.toMatch(/require\(["']bun:/);
  // The first launch pays for loading Node and compiling the hook's TypeScript from a cold
  // disk, which a busy runner stretches past a test's budget. Launch once untimed so each
  // test measures only its own startup. A failure here is not the tests' business: each one
  // reports its own.
  await withMcp({ grok: true }, async client => { await client.listTools(); }).catch(() => {});
}, 120_000);
afterAll(() => { if (bundleRoot) removeTree(bundleRoot, tmpdir()); });

async function withMcp(
  options: FixtureOptions,
  run: (client: Client, hits: URL[]) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'memindex-grok-startup-'));
  const project = join(root, 'grok-project');
  for (const directory of ['home', 'grok', 'data', 'grok-project']) mkdirSync(join(root, directory));
  copyFileSync(join(bundleRoot, 'mcp-server.cjs'), join(root, 'mcp-server.cjs'));
  const hookCommandUrl = pathToFileURL(join(repository, 'src/cli/hook-command.ts')).href;
  const hookScript = options.hookFixture === 'oversize' ? "process.stdout.write('x'.repeat(256 * 1024));"
    : options.hookFixture === 'hang' ? 'setInterval(() => {}, 1000);'
    : options.hookFixture === 'nonzero' ? 'process.exit(1);'
    : `void (async () => { const { hookCommand } = await import(${JSON.stringify(hookCommandUrl)}); await hookCommand(process.argv[3], process.argv[4]); })();`;
  writeFileSync(join(root, 'hook-runner.cjs'), hookScript);
  const hits: URL[] = [];
  const app = express();
  app.get('/api/health', (req, res) => res.json({ status: 'ok', ...identityProofFor(`http://worker${req.originalUrl}`, join(root, 'data')) }));
  app.get('/api/version', (_req, res) => res.json({ version: 'fixture' }));
  app.get('/api/ready', (_req, res) => res.status(404).end());
  app.get('/api/readiness', (_req, res) => res.json({ ready: true }));
  app.get('/api/context/inject', (req, res) => {
    hits.push(new URL(req.originalUrl, 'http://fixture'));
    if (options.failContext === 'disconnect') return res.destroy();
    if (options.failContext) return res.status(503).send('Context unavailable');
    return res.type('text').send(`Fresh Grok project memory ${hits.length}.`);
  });
  app.get('/api/search', (_req, res) => res.json({
    content: [{ type: 'text', text: 'Search found the Grok project decision.' }],
  }));
  const worker = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => worker.once('listening', resolve));
  const { port } = worker.address() as { port: number };
  const env = sanitizeEnv({
    PATH: process.env.PATH,
    BUN: process.execPath,
    NODE_PATH: join(repository, 'node_modules'),
    HOME: join(root, 'home'),
    GROK_HOME: join(root, 'grok'),
    MEMINDEX_DATA_DIR: join(root, 'data'),
    MEMINDEX_WORKER_PORT: String(port),
    MEMINDEX_WORKER_HOST: '127.0.0.1',
    MEMINDEX_WORKER_AUTOSTART: 'false',
    MEMINDEX_RUNTIME: 'worker',
    MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false',
    MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: options.memoryInstructions ? 'true' : 'false',
    MEMINDEX_EXCLUDED_PROJECTS: options.excluded ? 'grok-project' : '',
  });
  const transport = new StdioClientTransport({
    command: Bun.which('node')!,
    args: [join(root, 'mcp-server.cjs'), ...(options.grok ? ['--grok'] : [])],
    cwd: project,
    stderr: 'pipe',
    env: env as Record<string, string>,
  });
  transport.stderr?.on('data', () => {});
  const client = new Client({ name: 'grok-startup-fixture', version: '1' });
  try {
    await client.connect(transport);
    await run(client, hits);
  } finally {
    await client.close();
    await transport.close();
    await new Promise<void>((resolve, reject) => worker.close(error => error ? reject(error) : resolve()));
    removeTree(root, tmpdir());
  }
}

async function expectSearchAvailable(client: Client): Promise<void> {
  expect((await client.listTools()).tools.some(tool => tool.name === 'search')).toBe(true);
  const result = await client.callTool({ name: 'search', arguments: { query: 'project decision' } });
  expect(result.isError).not.toBe(true);
  expect(JSON.stringify(result.content)).toContain('Search found the Grok project decision.');
}

describe('Grok --grok MCP startup context over stdio', () => {
  it('--grok injects current project memory into initialize instructions and answers search', async () => {
    await withMcp({ grok: true }, async (client, hits) => {
      expect(client.getInstructions()).toBe(`${RECORDED_NOTE}\n\nFresh Grok project memory 1.`);
      expect(hits).toHaveLength(1);
      expect(hits[0].searchParams.get('platformSource')).toBe('grok');
      expect(hits[0].searchParams.get('projects')).toContain('grok-project');
      expect(hits[0].searchParams.get('cwd')).toEndWith('/grok-project');
      await expectSearchAvailable(client);
    });
  }, 20_000);

  it('standard MCP launch requests no startup context and advertises only the recorded note', async () => {
    await withMcp({}, async (client, hits) => {
      expect(client.getInstructions()).toBe(RECORDED_NOTE);
      expect(hits).toHaveLength(0);
      await expectSearchAvailable(client);
    });
  }, 20_000);

  it('--grok keeps MCP search available when startup context fails', async () => {
    await withMcp({ grok: true, failContext: true }, async (client, hits) => {
      expect(hits).toHaveLength(1);
      expect(client.getInstructions()).toBe(RECORDED_NOTE);
      await expectSearchAvailable(client);
    });
  }, 20_000);

  it('--grok honors excluded projects without requesting context', async () => {
    await withMcp({ grok: true, excluded: true }, async (client, hits) => {
      expect(client.getInstructions()).toBe(RECORDED_NOTE);
      expect(hits).toHaveLength(0);
      await expectSearchAvailable(client);
    });
  }, 20_000);

  it('--grok keeps MCP search available when the context handler throws', async () => {
    await withMcp({ grok: true, failContext: 'disconnect' }, async (client, hits) => {
      expect(hits.length).toBeGreaterThan(0);
      expect(client.getInstructions()).toBe(RECORDED_NOTE);
      await expectSearchAvailable(client);
    });
  }, 20_000);

  it('--grok preserves the shared memory-instruction setting', async () => {
    await withMcp({ grok: true, memoryInstructions: true }, async (client) => {
      expect(client.getInstructions()).toContain('Fresh Grok project memory 1.');
      expect(client.getInstructions()).toContain('memindex');
    });
  }, 20_000);

  for (const hookFixture of ['oversize', 'nonzero', 'hang'] as const) {
    it(`--grok keeps Node MCP search available after a ${hookFixture} context subprocess`, async () => {
      await withMcp({ grok: true, hookFixture }, async (client) => {
        expect(client.getInstructions()).toBe(RECORDED_NOTE);
        await expectSearchAvailable(client);
      });
    }, hookFixture === 'hang' ? HUNG_HOOK_TEST_LIMIT_MS : 20_000);
  }
});
