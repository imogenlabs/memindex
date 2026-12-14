import { describe, expect, it } from 'bun:test';
import express from 'express';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { identityProofFor } from '../helpers/worker-identity.js';

interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body: Record<string, unknown>;
}

async function withWorkerMcp(
  fn: (client: Client, requests: RecordedRequest[]) => Promise<void>,
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    requests.push({
      method: req.method,
      path: req.path,
      query: req.query as Record<string, unknown>,
      body: (req.body ?? {}) as Record<string, unknown>,
    });
    next();
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'memindex-mcp-project-scope-'));
  app.get('/api/health', (req, res) => res.json({ status: 'ok', ...identityProofFor(`http://worker${req.originalUrl}`, dataDir) }));
  app.get('/api/search', (_req, res) => res.json({ content: [{ type: 'text', text: 'ok' }] }));
  app.get('/api/timeline', (_req, res) => res.json({ content: [{ type: 'text', text: 'ok' }] }));
  app.post('/api/observations/batch', (_req, res) => res.json([]));

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as { port: number }).port;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/servers/mcp-server.ts'],
    cwd: process.cwd(),
    stderr: 'pipe',
    env: {
      ...process.env,
      MEMINDEX_DATA_DIR: dataDir,
      MEMINDEX_WORKER_HOST: '127.0.0.1',
      MEMINDEX_WORKER_PORT: String(port),
      MEMINDEX_WORKER_AUTOSTART: 'false',
      MEMINDEX_RUNTIME: 'worker',
    },
  });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  try {
    await client.connect(transport);
    await fn(client, requests);
  } finally {
    await client.close().catch(() => {});
    await new Promise<void>(resolve => server.close(() => resolve()));
    removeTree(dataDir, tmpdir());
  }
}

describe('worker recall project scope', () => {
  const recallPaths = ['/api/search', '/api/timeline', '/api/observations/batch'];
  const textOf = (result: unknown) =>
    (result as { content: Array<{ text: string }> }).content.map(block => block.text).join('\n');

  it.each([
    ['search', { query: 'restore', projectId: 'other-project' }],
    ['timeline', { query: 'restore', projectId: 'other-project' }],
    ['get_observations', { ids: [1], projectId: 'other-project' }],
    ['search', { query: 'restore', project: '  ', projectId: 'other-project' }],
    ['get_observations', { ids: [1], project: '', projectId: 'other-project' }],
  ])('%s refuses projectId instead of reading every project', async (name, args) => {
    await withWorkerMcp(async (client, requests) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('project');
      expect(requests.filter(request => recallPaths.includes(request.path))).toEqual([]);
    });
  }, 30_000);

  it('get_observations advertises the worker filters to local clients', async () => {
    await withWorkerMcp(async client => {
      const tool = (await client.listTools()).tools.find(candidate => candidate.name === 'get_observations');
      expect(tool?.inputSchema.properties).toMatchObject({
        project: { type: 'string' },
        orderBy: { type: 'string', enum: ['date_desc', 'date_asc'] },
        limit: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      });
    });
  }, 30_000);

  it('get_observations sends the declared project to the worker', async () => {
    await withWorkerMcp(async (client, requests) => {
      const result = await client.callTool({ name: 'get_observations', arguments: { ids: [1], project: 'memory-practice' } });
      expect(result.isError).toBeFalsy();
      const batch = requests.find(request => request.path === '/api/observations/batch');
      expect(batch?.body.project).toBe('memory-practice');
    });
  }, 30_000);

  it('get_observations keeps scoping by project when projectId comes with it', async () => {
    await withWorkerMcp(async (client, requests) => {
      const result = await client.callTool({
        name: 'get_observations',
        arguments: { ids: [1], project: 'memory-practice', projectId: 'server-project' },
      });
      expect(result.isError).toBeFalsy();
      const batch = requests.find(request => request.path === '/api/observations/batch');
      expect(batch?.body.project).toBe('memory-practice');
    });
  }, 30_000);

  it('get_observations accepts an explicit non-empty projects list alongside projectId and still refuses blank projects', async () => {
    await withWorkerMcp(async (client, requests) => {
      const allowed = await client.callTool({
        name: 'get_observations',
        arguments: { ids: [1], projects: ['memory-practice'], projectId: 'server-project' },
      });
      expect(allowed.isError).toBeFalsy();
      const batch = requests.find(request => request.path === '/api/observations/batch');
      expect(batch?.body.projects).toEqual(['memory-practice']);

      const blank = await client.callTool({
        name: 'get_observations',
        arguments: { ids: [1], projects: ['  '], projectId: 'server-project' },
      });
      expect(blank.isError).toBe(true);
    });
  }, 30_000);
});
