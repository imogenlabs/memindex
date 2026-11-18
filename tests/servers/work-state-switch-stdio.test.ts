import { removeTree } from '../../src/shared/safe-remove.js';
import { describe, expect, it } from 'bun:test';
import express from 'express';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { pathToFileURL } from 'node:url';
import { identityProofFor } from '../helpers/worker-identity.js';

async function withServer(
  env: Record<string, string>,
  run: (client: Client, workStateHits: () => string[], workStateWrites: () => Array<Record<string, unknown>>) => Promise<void>,
  options: { cwd?: string; pwd?: string; clientName?: string; roots?: Array<{ uri: string; name?: string }>; workStateText?: string } = {},
): Promise<void> {
  const hits: string[] = [];
  const writes: Array<Record<string, unknown>> = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { hits.push(`${req.method} ${req.path}`); next(); });
  app.get('/api/health', (req, res) => res.json({ status: 'ok', ...identityProofFor(`http://worker${req.originalUrl}`, dataDir) }));
  app.post('/api/work-state/entries', (req, res) => { writes.push(req.body); res.json({ entries: [] }); });
  app.get('/api/work-state', (_req, res) => options.workStateText === undefined
    ? res.json({ entries: [] }) : res.type('text').send(options.workStateText));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const dataDir = mkdtempSync(join(tmpdir(), 'memindex-work-state-'));
  const inherited = { ...process.env };
  delete inherited.MEMINDEX_WORK_STATE_ENABLED;
  delete inherited.CLAUDE_PROJECT_DIR;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dir, '..', '..', 'src', 'servers', 'mcp-server.ts')],
    cwd: options.cwd ?? process.cwd(),
    stderr: 'pipe',
    env: {
      ...inherited,
      MEMINDEX_DATA_DIR: dataDir,
      MEMINDEX_WORKER_PORT: String(port),
      MEMINDEX_WORKER_HOST: '127.0.0.1',
      MEMINDEX_WORKER_AUTOSTART: 'false',
      MEMINDEX_RUNTIME: 'worker',
      ...env,
      ...(options.pwd ? { PWD: options.pwd } : {}),
    } as Record<string, string>,
  });
  const client = new Client(
    { name: options.clientName ?? 'work-state-switch-fixture', version: '1' },
    options.roots ? { capabilities: { roots: { listChanged: true } } } : {},
  );
  if (options.roots) {
    client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: options.roots! }));
  }
  transport.stderr?.on('data', () => {});
  try {
    await client.connect(transport);
    await run(client, () => hits.filter(hit => hit.includes('/api/work-state')), () => writes);
  } finally {
    await client.close();
    await transport.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    removeTree(dataDir, tmpdir());
  }
}

const workStateCalls = [
  { name: 'work_state_write', arguments: { list: 'switch-fixture', fields: { task: 'Check the switch', status: 'doing' } } },
  { name: 'work_state_read', arguments: { list: 'switch-fixture' } },
];

describe('MEMINDEX_WORK_STATE_ENABLED over stdio (#4606)', () => {
  it('carries work-state truncation metadata and complete-export guidance over MCP', async () => {
    await withServer({}, async client => {
      const result = await client.callTool(workStateCalls[1]) as CallToolResult;
      expect(result._meta).toEqual({ 'memindex/truncated': true });
      const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
      expect(text).toContain('/api/work-state/export');
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(32 * 1024);
    }, { workStateText: '任務'.repeat(10_000) });
  }, 20_000);

  it('turned off: tools/list hides both work_state tools and tools/call rejects them without reaching the worker', async () => {
    await withServer({ MEMINDEX_WORK_STATE_ENABLED: 'false' }, async (client, workStateHits) => {
      const names = (await client.listTools()).tools.map(tool => tool.name);
      expect(names).not.toContain('work_state_write');
      expect(names).not.toContain('work_state_read');
      expect(names).toContain('mem_search');

      for (const call of workStateCalls) {
        const result = await client.callTool(call) as CallToolResult;
        expect(result.isError).toBe(true);
        const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
        expect(text).toContain('Work state is turned off (MEMINDEX_WORK_STATE_ENABLED=false).');
      }
      expect(workStateHits()).toEqual([]);
    });
  }, 20_000);

  it('uses the declared project when the client supplies no roots', async () => {
    const project = mkdtempSync(join(tmpdir(), 'stdio-declared-project-'));
    try {
      await withServer({ CLAUDE_PROJECT_DIR: project }, async (client, _hits, writes) => {
        await client.callTool(workStateCalls[0]);
        expect(writes()[0]?.cwd).toBe(project);
      }, { cwd: join(import.meta.dir, '..', '..'), pwd: join(import.meta.dir, '..', '..') });
    } finally {
      removeTree(project, tmpdir());
    }
  }, 20_000);

  it('uses Antigravity PWD when the MCP process was launched from its plugin root', async () => {
    const pluginRoot = join(import.meta.dir, '..', '..', 'src');
    const project = mkdtempSync(join(tmpdir(), 'antigravity-project-'));
    try {
      await withServer({}, async (client, _workStateHits, workStateWrites) => {
        await client.callTool(workStateCalls[0]);
        expect(workStateWrites()).toEqual([{
          cwd: project,
          list: 'switch-fixture',
          fields: { task: 'Check the switch', status: 'doing' },
        }]);
      }, { cwd: pluginRoot, pwd: project, clientName: 'agy' });
    } finally {
      removeTree(project, tmpdir());
    }
  }, 20_000);

  it('prefers client roots over Antigravity PWD and the plugin launch directory', async () => {
    const pluginRoot = join(import.meta.dir, '..', '..', 'src');
    const pwdProject = mkdtempSync(join(tmpdir(), 'antigravity-pwd-'));
    const clientProject = mkdtempSync(join(tmpdir(), 'antigravity-root-'));
    try {
      await withServer({}, async (client, _workStateHits, workStateWrites) => {
        await client.callTool(workStateCalls[0]);
        expect(workStateWrites()[0]?.cwd).toBe(clientProject);
      }, {
        cwd: pluginRoot,
        pwd: pwdProject,
        clientName: 'agy',
        roots: [{ uri: pathToFileURL(clientProject).href, name: 'current project' }],
      });
    } finally {
      removeTree(pwdProject, tmpdir());
      removeTree(clientProject, tmpdir());
    }
  }, 20_000);

  it('a client without the roots capability keeps main behavior: the launch directory, and no Antigravity tool-use record', async () => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'stdio-launch-project-')));
    const stalePwd = mkdtempSync(join(tmpdir(), 'stdio-stale-pwd-'));
    try {
      await withServer({}, async (client, _workStateHits, workStateWrites) => {
        await client.callTool(workStateCalls[0]);
        expect(workStateWrites()).toEqual([{
          cwd: project,
          list: 'switch-fixture',
          fields: { task: 'Check the switch', status: 'doing' },
        }]);
      }, { cwd: project, pwd: stalePwd });
    } finally {
      removeTree(project, tmpdir());
      removeTree(stalePwd, tmpdir());
    }
  }, 20_000);

  it('on by default: both tools are listed and calls reach the worker', async () => {
    await withServer({}, async (client, workStateHits) => {
      const names = (await client.listTools()).tools.map(tool => tool.name);
      expect(names).toContain('work_state_write');
      expect(names).toContain('work_state_read');

      for (const call of workStateCalls) {
        await client.callTool(call);
      }
      expect(workStateHits().length).toBeGreaterThanOrEqual(2);
    });
  }, 20_000);
});
