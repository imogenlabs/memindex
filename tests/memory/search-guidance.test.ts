import { describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MEMORY_PLUGIN_INSTRUCTIONS } from '../../src/shared/memory-instructions.js';
import { formatMcpPayload } from '../../src/servers/mcp-text-format.js';

const root = resolve(import.meta.dir, '../..');
const skill = readFileSync(join(root, 'plugin/skills/mem-search/SKILL.md'), 'utf8');

function orderedCalls(text: string, names: string[]) {
  let previous = -1;
  for (const name of names) {
    const position = text.search(new RegExp(`\\b${name}\\s*\\(`));
    expect(position, `${name} must follow the preceding search layer`).toBeGreaterThan(previous);
    previous = position;
  }
}

function text(result: CallToolResult) {
  expect(result.isError).not.toBe(true);
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
}

describe('memory search guidance contract', () => {
  it('setup instructions and the skill lead with caller-selected search, context, then details', () => {
    for (const guidance of [MEMORY_PLUGIN_INSTRUCTIONS, skill]) {
      orderedCalls(guidance, ['search', 'timeline', 'get_observations']);
      expect(guidance).not.toMatch(/(?:search first with|use .*for every memory search).*mem_search|use .?mem_search.? for every memory search/i);
      expect(guidance).toMatch(/auto[\s\S]*title[ -]word/i);
      expect(guidance).toMatch(/server[\s\S]*observation_search[\s\S]*observation_context/i);
      expect(guidance).toContain('projectId');
    }
  });

  it('worker search results send the caller to timeline before fetching chosen details', () => {
    const result = formatMcpPayload('search', { observations: [{ id: 42, title: 'Token renewal', project: 'fixture' }] });
    orderedCalls(text(result), ['timeline', 'get_observations']);
    expect(text(result)).not.toContain('Use mem_search');
  });

  for (const runtime of ['worker', 'server', 'server-beta']) {
    it(`${runtime} tool descriptions and workflow match the instructions and keep server recall on the server`, async () => {
      const home = mkdtempSync(join(tmpdir(), 'memindex-search-guidance-'));
      const data = join(home, 'data');
      mkdirSync(data);
      // Keep the fixture for failure evidence; never remove anything outside this checkout.
      writeFileSync(join(data, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_AUTOSTART: 'false' }));
      const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
      const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
        const path = new URL(request.url).pathname;
        const body = request.method === 'POST' ? await request.json() as Record<string, unknown> : {};
        requests.push({ path, body });
        if (path === '/v1/search') return Response.json({ observations: [{ id: 'server-only', projectId: 'server-project', metadata: { title: 'Server token renewal' } }] });
        if (path === '/v1/context') return Response.json({ context: 'SERVER_ONLY_EVIDENCE' });
        if (path.startsWith('/api/')) return Response.json({ status: 'ok', observations: [{ id: 42, title: 'WRONG_LOCAL_CORPUS' }] });
        return new Response('Unexpected route', { status: 404 });
      } });
      const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !/^(MEMINDEX_|AGENT_MEM_|CLAUDE_MEM_)/.test(key))) as Record<string, string>;
      Object.assign(env, {
        HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'),
        MEMINDEX_DATA_DIR: data, MEMINDEX_RUNTIME: runtime, MEMINDEX_WORKER_AUTOSTART: 'false',
        MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: String(server.port),
        MEMINDEX_SERVER_URL: `http://127.0.0.1:${server.port}`, MEMINDEX_SERVER_API_KEY: 'fixture-key', MEMINDEX_SERVER_PROJECT_ID: 'server-project',
        DO_NOT_TRACK: '1',
      });
      const client = new Client({ name: 'search-guidance-regression', version: '1' });
      const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'src/servers/mcp-server.ts')], cwd: root, env, stderr: 'pipe' });
      transport.stderr?.on('data', () => {});
      try {
        await client.connect(transport);
        const tools = (await client.listTools()).tools;
        const description = (name: string) => {
          const tool = tools.find(tool => tool.name === name);
          expect(tool, `${name} must be advertised`).toBeDefined();
          return tool!.description!;
        };
        for (const [index, name] of ['search', 'timeline', 'get_observations'].entries()) {
          expect(description(name)).toContain(`Step ${index + 1}`);
          expect(description(name)).not.toMatch(/legacy|prefer mem_search/i);
        }
        expect(description('mem_search')).toMatch(/auto[\s\S]*title[ -]word/i);
        orderedCalls(description('important_workflow'), ['search', 'timeline', 'get_observations']);
        const workflow = text(await client.callTool({ name: 'important_workflow', arguments: {} }) as CallToolResult);
        if (runtime === 'worker') {
          orderedCalls(workflow, ['search', 'timeline', 'get_observations']);
        } else {
          orderedCalls(workflow, ['observation_search', 'observation_context']);
          expect(workflow).toContain('projectId');
          expect(workflow).not.toMatch(/\b(?:search|timeline|get_observations|mem_search)\s*\(/);
          expect(description('observation_search')).toContain('observation_context');
          expect(description('observation_context')).toContain('observation_search');
          const unavailable = await client.callTool({ name: 'mem_search', arguments: { query: 'token renewal' } }) as CallToolResult;
          expect(unavailable.isError).toBe(true);
          const advice = unavailable.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
          expect(advice).toContain('observation_search');
          expect(advice).toContain('observation_context');
          expect(advice).not.toContain('restart mem_search');
          const index = text(await client.callTool({ name: 'observation_search', arguments: { query: 'token renewal', limit: 5 } }) as CallToolResult);
          expect(index).toContain('server-only');
          expect(index).not.toContain('WRONG_LOCAL_CORPUS');
          const details = text(await client.callTool({ name: 'observation_context', arguments: { query: 'token renewal', limit: 1 } }) as CallToolResult);
          expect(details).toContain('SERVER_ONLY_EVIDENCE');
          expect(requests).toEqual([
            { path: '/v1/search', body: { projectId: 'server-project', query: 'token renewal', limit: 5 } },
            { path: '/v1/context', body: { projectId: 'server-project', query: 'token renewal', limit: 1 } },
          ]);
        }
      } finally {
        await client.close();
        await transport.close();
        server.stop(true);
      }
    }, 30_000);
  }
});
