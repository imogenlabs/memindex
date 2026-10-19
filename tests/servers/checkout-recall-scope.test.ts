import { describe, expect, it } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { DataRoutes } from '../../src/services/worker/http/routes/DataRoutes.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';

const root = resolve(import.meta.dir, '../..');

describe('MCP recall after a checkout is renamed', () => {
  it('opens old search results with the current project through timeline and details', async () => {
    ModeManager.getInstance().loadMode('code');
    // The child Git ceiling keeps the fixture's former folder name "api"
    // independent of any enclosing repository.
    // Retain fixtures: this task permits no deletes outside the worktree.
    const home = mkdtempSync(join(tmpdir(), 'memindex-recall-scope-'));
    const cwd = join(home, 'api');
    const data = join(home, 'data');
    mkdirSync(cwd);
    mkdirSync(data);
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_AUTOSTART: 'false' }));
    const store = new SessionStore(':memory:');
    const epoch = Date.now();
    function seed(project: string, title: string, offset: number, platform = 'claude') {
      const session = `${project}-${platform}`;
      const id = store.createSDKSession(session, project, 'prompt', undefined, platform);
      store.ensureMemorySessionIdRegistered(id, session);
      return store.storeObservation(session, project, {
        type: 'discovery', title, subtitle: null, facts: [], narrative: `${title} recallneedle`,
        concepts: [], files_read: [], files_modified: [],
      }, 1, 0, epoch + offset).id;
    }
    const oldId = seed('api', 'OLD_PROJECT_EVIDENCE', 0);
    const currentId = seed('acme/api', 'CURRENT_PROJECT_EVIDENCE', 1000);
    const unrelatedId = seed('other', 'UNRELATED_EVIDENCE', 500);
    const otherPlatformId = seed('api', 'OTHER_PLATFORM_EVIDENCE', 600, 'cursor');
    const summaryId = store.storeSummary('api-claude', 'api', {
      request: 'OLD_PROJECT_SUMMARY', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch).id;
    store.saveUserPrompt('api-claude', 1, 'OLD_PROJECT_PROMPT');
    store.db.prepare('UPDATE user_prompts SET created_at_epoch = ?').run(epoch);
    const manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService());
    const app = express();
    const requests: string[] = [];
    app.use((req, _res, next) => { requests.push(req.url); next(); });
    app.use(express.json());
    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    app.get('/api/readiness', (_req, res) => res.json({ status: 'ok' }));
    new SearchRoutes(manager).setupRoutes(app);
    new DataRoutes(null as any, { getSessionStore: () => store } as any, null as any, null as any, null as any, 0).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as { port: number }).port;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !/^(MEMINDEX_|AGENT_MEM_|CLAUDE_MEM_)/.test(key))) as Record<string, string>;
    Object.assign(env, {
      HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'),
      GIT_CEILING_DIRECTORIES: home,
      MEMINDEX_DATA_DIR: data, MEMINDEX_RUNTIME: 'worker', MEMINDEX_WORKER_AUTOSTART: 'false',
      MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: String(port),
      MEMINDEX_PROJECT_ENVIRONMENTS: JSON.stringify([{ name: 'acme/api', patterns: ['api'] }]),
      DO_NOT_TRACK: '1',
    });
    const client = new Client({ name: 'checkout-recall-regression', version: '1' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'src/servers/mcp-server.ts')], cwd, env, stderr: 'pipe' });
    transport.stderr?.on('data', () => {});
    async function call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args }) as CallToolResult;
      const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
      expect(result.isError, text).not.toBe(true);
      return text;
    }
    try {
      await client.connect(transport);
      const project = 'acme/api';
      const index = await call('search', { query: 'recallneedle', project, platformSource: 'claude' });
      expect(index, JSON.stringify(requests)).toContain('OLD_PROJECT_EVIDENCE');
      expect(index).not.toContain('UNRELATED_EVIDENCE');
      const timeline = await call('timeline', { anchor: oldId, project, platformSource: 'claude', depth_before: 3, depth_after: 3 });
      expect(timeline).toContain('OLD_PROJECT_EVIDENCE');
      expect(timeline).toContain('CURRENT_PROJECT_EVIDENCE');
      expect(timeline).toContain('OLD_PROJECT_SUMMARY');
      expect(timeline).toContain('OLD_PROJECT_PROMPT');
      expect(timeline).not.toContain('UNRELATED_EVIDENCE');
      expect(timeline).not.toContain('OTHER_PLATFORM_EVIDENCE');
      const details = await call('get_observations', { ids: [oldId, currentId, unrelatedId, otherPlatformId], project, platformSource: 'claude' });
      expect(details).toContain('OLD_PROJECT_EVIDENCE');
      expect(details).toContain('CURRENT_PROJECT_EVIDENCE');
      expect(details).not.toContain('UNRELATED_EVIDENCE');
      expect(details).not.toContain('OTHER_PLATFORM_EVIDENCE');
      const queryTimeline = await call('timeline', { query: 'OLD_PROJECT_EVIDENCE', project, platformSource: 'claude' });
      expect(queryTimeline).toContain('OLD_PROJECT_EVIDENCE');
      expect(queryTimeline).toContain('CURRENT_PROJECT_EVIDENCE');
      for (const anchor of [`S${summaryId}`, new Date(epoch).toISOString()]) {
        const result = await manager.timeline({ anchor, project, projects: ['api', project], platformSource: 'claude' });
        expect(result.isError).not.toBe(true);
        expect(result.content[0].text).toContain('OLD_PROJECT_EVIDENCE');
        expect(result.content[0].text).toContain('CURRENT_PROJECT_EVIDENCE');
        expect(result.content[0].text).not.toContain('UNRELATED_EVIDENCE');
      }
      // Only the external vector transport is substituted; hydration and the
      // timeline window still read SQLite. The query has no keyword match.
      const semantic = new SearchManager(new SessionSearch(store.db), store, {
        queryChroma: async () => ({ ids: [oldId], distances: [0], metadatas: [{ created_at_epoch: epoch }] }),
      } as any, new FormattingService(), new TimelineService());
      const semanticTimeline = await semantic.timeline({ query: 'semantic synonym', project, projects: ['api', project], platformSource: 'claude' });
      expect(semanticTimeline.content[0].text).toContain('OLD_PROJECT_EVIDENCE');
      expect(semanticTimeline.content[0].text).toContain('CURRENT_PROJECT_EVIDENCE');
      const combinedScope = { project, projects: ['other'] };
      const combinedIndex = await call('search', { query: 'recallneedle', ...combinedScope });
      expect(combinedIndex).toContain('CURRENT_PROJECT_EVIDENCE');
      expect(combinedIndex).toContain('UNRELATED_EVIDENCE');
      const combinedDetails = await call('get_observations', { ids: [currentId, unrelatedId], ...combinedScope });
      expect(combinedDetails).toContain('CURRENT_PROJECT_EVIDENCE');
      expect(combinedDetails).toContain('UNRELATED_EVIDENCE');
      for (const scope of [{ project: 'other' }, { project, projects: ['acme/api'] }]) {
        const timeline = await client.callTool({ name: 'timeline', arguments: { anchor: oldId, ...scope } }) as CallToolResult;
        expect(timeline.isError).toBe(true);
        const scoped = await call('get_observations', { ids: [oldId, currentId, unrelatedId], ...scope });
        expect(scoped).not.toContain('OLD_PROJECT_EVIDENCE');
        expect(scoped).toContain(scope.project === 'other' ? 'UNRELATED_EVIDENCE' : 'CURRENT_PROJECT_EVIDENCE');
      }
    } finally {
      await client.close();
      await transport.close();
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      store.close();
    }
  }, 30_000);
});
