import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { windsurfAdapter } from '../../../src/cli/adapters/windsurf.js';
import { observationHandler } from '../../../src/cli/handlers/observation.js';
import { settleHookSpoolNudges } from '../../../src/cli/spool-hook-event.js';
import { ServerClient, type ServerRecordEventRequest } from '../../../src/services/hooks/server-client.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import { drainHookSpool } from '../../../src/services/worker/hook-spool-drain.js';
import { ingestObservation, setIngestContext } from '../../../src/services/worker/http/shared.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import * as hookSettings from '../../../src/shared/hook-settings.js';
import { HookSpool, type SpooledObservationPayload } from '../../../src/shared/hook-spool.js';
import { removeTree } from '../../../src/shared/safe-remove.js';
import * as workerUtils from '../../../src/shared/worker-utils.js';

// Native post_mcp_tool_use carries the server separately from its bare tool name.
describe('Windsurf MCP identity through the shared capture path', () => {
  let store: SessionStore;
  let manager: SessionManager;
  let sessionId: number;
  let workspace: string;
  let spool: HookSpool;
  let settings: ReturnType<typeof spyOn>;
  let hookSettingsSpy: ReturnType<typeof spyOn>;
  let cwdSpy: ReturnType<typeof spyOn>;
  let nudgeSpy: ReturnType<typeof spyOn>;
  let serverSpy: ReturnType<typeof spyOn>;
  let requests: string[];
  let workerEvents: SpooledObservationPayload[];
  let serverEvents: ServerRecordEventRequest[];
  let currentSettings: ReturnType<typeof SettingsDefaultsManager.getAllDefaults>;
  let originalDataDir: string | undefined;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'windsurf-mcp-'));
    originalDataDir = process.env.MEMINDEX_DATA_DIR;
    process.env.MEMINDEX_DATA_DIR = workspace;
    cwdSpy = spyOn(process, 'cwd').mockReturnValue(workspace);
    currentSettings = {
      ...SettingsDefaultsManager.getAllDefaults(),
      MEMINDEX_RUNTIME: 'worker', MEMINDEX_SKIP_TOOLS: '', MEMINDEX_EXCLUDED_PROJECTS: '',
      MEMINDEX_OBSERVER_ENABLED: 'true',
    };
    settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => currentSettings);
    hookSettingsSpy = spyOn(hookSettings, 'loadFromFileOnce').mockImplementation(() => currentSettings);
    store = new SessionStore(new Database(':memory:'), { syncOpsEnabled: false });
    sessionId = store.createSDKSession('windsurf-native', 'project', 'Investigate this issue.', undefined, 'windsurf');
    store.saveUserPrompt('windsurf-native', 1, 'Investigate this issue.', sessionId);
    const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) };
    manager = new SessionManager(dbManager as never);
    setIngestContext({ dbManager: dbManager as never, sessionManager: manager,
      eventBroadcaster: { broadcastObservationQueued() {} } as never,
      ensureGeneratorRunning: async () => {},
    });
    spool = new HookSpool();
    requests = [];
    workerEvents = [];
    serverEvents = [];
    // Intercept the wake-up request. The test drains only its own spool below;
    // no installed worker, provider, or hosted service receives the fixture.
    nudgeSpy = spyOn(workerUtils, 'workerHttpRequest').mockImplementation(async route => {
      requests.push(route);
      expect(route).toBe('/api/spool/nudge');
      return new Response(null, { status: 202 });
    });
    serverSpy = spyOn(ServerClient.prototype, 'recordEvent').mockImplementation(async event => {
      serverEvents.push(event);
      return { event: { id: 'fixture-event', projectId: 'fixture-project', serverSessionId: null } };
    });
  });

  afterEach(async () => {
    await settleHookSpoolNudges();
    manager.discardBufferedWork(sessionId);
    store.close();
    serverSpy.mockRestore();
    nudgeSpy.mockRestore();
    hookSettingsSpy.mockRestore();
    settings.mockRestore();
    cwdSpy.mockRestore();
    if (originalDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
    else process.env.MEMINDEX_DATA_DIR = originalDataDir;
    removeTree(workspace, tmpdir());
  });

  function nativeCall(server: string | undefined, tool: string) {
    return windsurfAdapter.normalizeInput({
      trajectory_id: 'windsurf-native', agent_action_name: 'post_mcp_tool_use',
      tool_info: { mcp_server_name: server, mcp_tool_name: tool,
        mcp_tool_arguments: { query: 'existing fix' }, mcp_result: 'Previous investigation details.' },
    });
  }

  function configureCapture(runtime: 'worker' | 'server', skipTools: string) {
    currentSettings = {
      ...currentSettings, MEMINDEX_RUNTIME: runtime, MEMINDEX_SKIP_TOOLS: skipTools,
      MEMINDEX_SERVER_URL: 'http://127.0.0.1:1',
      MEMINDEX_SERVER_API_KEY: 'fixture-key', MEMINDEX_SERVER_PROJECT_ID: 'fixture-project',
    };
  }

  async function capture(input: ReturnType<typeof nativeCall>) {
    await observationHandler.execute(input);
    await settleHookSpoolNudges();
    for (const entry of spool.entries()) {
      if (entry.kind === 'observation') workerEvents.push(entry.payload);
    }
    const drained = await drainHookSpool(spool);
    expect(drained.retained).toBe(0);
    expect(drained.quarantined).toBe(0);
  }

  it('keeps memory retrieval out of the worker observer queue', async () => {
    for (const tool of ['search', 'timeline', 'get_observations']) {
      const input = nativeCall('memindex', tool);
      const result = await ingestObservation({ contentSessionId: input.sessionId,
        platformSource: input.platform, cwd: input.cwd, toolName: input.toolName!,
        nativeToolName: input.nativeToolName, toolInput: input.toolInput, toolResponse: input.toolResponse,
      });
      expect(result).toMatchObject({ status: 'skipped', reason: 'memory_retrieval' });
    }
    expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(0);
  });

  it('applies the hook recursion gate before spooling retrieved memory', async () => {
    await capture(nativeCall('memindex', 'search'));
    expect(requests).toEqual([]);
    expect(workerEvents).toEqual([]);
    expect(serverEvents).toEqual([]);
    expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(0);
  });

  it('captures external same-named searches with their distinct server identities', async () => {
    for (const server of ['github', 'docs']) await capture(nativeCall(server, 'search'));
    expect(requests).toEqual(['/api/spool/nudge', '/api/spool/nudge']);
    const messages = Array.from({ length: 2 }, () => manager.getMessageBuffer().claimNextMatching(sessionId, () => true)!);
    expect(messages.map(message => message.tool_name)).toEqual(['mcp__github__search', 'mcp__docs__search']);
    expect(messages.map(message => JSON.parse(message.tool_input!))).toEqual([
      { query: 'existing fix' }, { query: 'existing fix' },
    ]);
    expect(messages.every(message => JSON.parse(message.tool_response!) === 'Previous investigation details.')).toBe(true);
  });

  it('retains legacy tool names when no server identity was provided', async () => {
    for (const name of ['external_search', 'mcp__github__search']) {
      const input = nativeCall(undefined, name);
      expect(input.toolName).toBe(name);
      await capture(input);
    }
    expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(2);
  });

  it('preserves the exact native name in the local spool and worker ingestion', async () => {
    configureCapture('worker', 'search');
    for (const tool of ['search', 'search__issues']) await capture(nativeCall('corp__github', tool));
    expect(workerEvents.map(({ toolName, nativeToolName }) => ({ toolName, nativeToolName }))).toEqual([
      { toolName: 'mcp__corp__github__search', nativeToolName: 'search' },
      { toolName: 'mcp__corp__github__search__issues', nativeToolName: 'search__issues' },
    ]);
    expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(1);
    expect(manager.getMessageBuffer().claimNextMatching(sessionId, () => true)!.tool_name)
      .toBe('mcp__corp__github__search__issues');
  });

  for (const runtime of ['worker', 'server'] as const) {
    it(`preserves native bare-name exclusions in ${runtime} capture`, async () => {
      configureCapture(runtime, ' SEARCH , Search__Issues ');
      for (const server of ['github', 'docs', 'corp__github', undefined]) {
        for (const tool of ['search', 'search__issues']) {
          const input = nativeCall(server, tool);
          if (server === undefined) delete input.nativeToolName;
          await capture(input);
        }
      }
      expect(serverEvents).toEqual([]);
      expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(0);
      if (runtime === 'server') expect(requests).toEqual([]);
    });

    it(`keeps qualified exclusions specific to their MCP server in ${runtime} capture`, async () => {
      configureCapture(runtime, ' MCP__GITHUB__Search ');
      await capture(nativeCall('github', 'search'));
      expect(serverEvents).toEqual([]);
      expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(0);
      for (const tool of ['search', 'mcp__github__search']) await capture(nativeCall('docs', tool));
      const expectedNames = ['mcp__docs__search', 'mcp__docs__mcp__github__search'];
      if (runtime === 'server') {
        expect(serverEvents.map(event => (event.payload as { tool_name: string }).tool_name)).toEqual(expectedNames);
      } else {
        const messages = Array.from({ length: 2 }, () => manager.getMessageBuffer().claimNextMatching(sessionId, () => true)!);
        expect(messages.map(message => message.tool_name)).toEqual(expectedNames);
      }
    });

    it(`does not treat a native tool-name suffix as an exclusion in ${runtime} capture`, async () => {
      configureCapture(runtime, 'issues, mcp__github__search');
      await capture(nativeCall('github', 'search__issues'));
      if (runtime === 'server') {
        expect(serverEvents.map(event => (event.payload as { tool_name: string }).tool_name)).toEqual(['mcp__github__search__issues']);
      } else {
        expect(manager.getMessageBuffer().claimNextMatching(sessionId, () => true)!.tool_name).toBe('mcp__github__search__issues');
      }
    });

    it(`leaves other hosts' qualified-name matching unchanged in ${runtime} capture`, async () => {
      configureCapture(runtime, 'search');
      const otherSessionId = store.createSDKSession('cursor-native', 'project', 'Investigate this issue.', undefined, 'cursor');
      store.saveUserPrompt('cursor-native', 1, 'Investigate this issue.', otherSessionId);
      try {
        await capture({ sessionId: 'cursor-native', platform: 'cursor', cwd: workspace,
          toolName: 'mcp__github__search', toolInput: { query: 'existing fix' }, toolResponse: 'Previous investigation details.' });
        if (runtime === 'server') {
          expect(serverEvents.map(event => (event.payload as { tool_name: string }).tool_name)).toEqual(['mcp__github__search']);
        } else {
          expect(manager.getMessageBuffer().claimNextMatching(otherSessionId, () => true)!.tool_name).toBe('mcp__github__search');
        }
      } finally {
        manager.discardBufferedWork(otherSessionId);
      }
    });
  }
});
