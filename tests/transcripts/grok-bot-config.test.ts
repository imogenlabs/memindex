import { describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { buildGrokBotWatch, GROK_BOT_SCHEMA, inspectGrokBot, installGrokBotIntegration, isGrokBotAgentData, resolveGrokBotProject, setUpGrokBot } from '../../src/services/integrations/GrokBotInstaller.js';

const fixturePath = path.join(__dirname, '..', 'fixtures', 'grok-bot-session.jsonl');

function writeAgent(root: string, agentId: string, name: string): void {
  mkdirSync(path.join(root, 'agents', agentId), { recursive: true });
  writeFileSync(path.join(root, 'agents', agentId, 'profile.json'), JSON.stringify({ name }));
  mkdirSync(path.join(root, 'agent-transcripts', agentId), { recursive: true });
}

describe('Grok Bot transcript integration', () => {
  it('defines tool_result events with toolId join keys', () => {
    const toolResult = GROK_BOT_SCHEMA.events.find((event) => event.name === 'grok-tool-result');
    expect(toolResult?.action).toBe('tool_result');
    expect(toolResult?.fields?.toolId).toBeDefined();
    expect(toolResult?.fields?.toolUseId).toBeDefined();
  });

  it('maps agent profile names to memindex_work_ project slugs', () => {
    expect(resolveGrokBotProject('Agent Gamma')).toBe('memindex_work_agent-gamma');
    expect(resolveGrokBotProject('New Bot')).toBe('memindex_work_new-bot');
    expect(resolveGrokBotProject('box')).toBe('memindex_work_root');
    expect(resolveGrokBotProject('workspace')).toBe('memindex_work_root');
    expect(resolveGrokBotProject('')).toBe('memindex_work_root');
  });

  it('builds the expected agent-transcripts watch path', () => {
    const watch = buildGrokBotWatch('/tmp/example-repo');
    expect(watch.name).toBe('grok-bot');
    expect(watch.path).toBe(path.join('/tmp/example-repo', 'agent-transcripts', '*', '*.jsonl'));
    expect(watch.schema).toBe('grok-bot');
    expect(watch.project).toBe('memindex_work_root');
    expect(watch.workspace).toBe(path.join('/tmp/example-repo', '.memindex-projects', 'memindex_work_root'));
    expect(watch.startAtEnd).toBe(true);
    expect(watch.agentId).toBeUndefined();
  });

  it('writes an idempotent transcript-watch config with the Grok Bot schema', () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), 'grok-bot-config-'));
    const configPath = path.join(tempRoot, 'transcript-watch.json');
    const workspaceRoot = path.join(tempRoot, 'example-repo');
    mkdirSync(workspaceRoot);
    try {
      expect(installGrokBotIntegration(configPath, workspaceRoot)).toBe(0);
      expect(installGrokBotIntegration(configPath, workspaceRoot)).toBe(0);

      const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
      expect(parsed.schemas['grok-bot'].name).toBe('grok-bot');
      expect(parsed.watches).toHaveLength(1);
      expect(parsed.watches[0].path).toBe(path.join(workspaceRoot, 'agent-transcripts', '*', '*.jsonl'));
      expect(parsed.watches[0].project).toBe('memindex_work_root');
      expect(parsed.watches[0].workspace).toBe(path.join(workspaceRoot, '.memindex-projects', 'memindex_work_root'));
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('writes one watch per agent profile using memindex_work_ project names', () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), 'grok-bot-agents-'));
    const configPath = path.join(tempRoot, 'transcript-watch.json');
    const workspaceRoot = path.join(tempRoot, 'agent-host');
    const gammaId = '33333333-3333-4333-8333-333333333333';
    const newBotId = 'aaaaaaaa-bbbb-cccc-dddd-222222222222';
    try {
      writeAgent(workspaceRoot, gammaId, 'Agent Gamma');
      writeAgent(workspaceRoot, newBotId, 'New Bot');
      writeAgent(workspaceRoot, 'sand-subagent-zzzz', 'Subagent');

      writeFileSync(configPath, JSON.stringify({
        version: 1,
        schemas: { cursor: { name: 'cursor', events: [] } },
        watches: [{ name: 'cursor', path: '/tmp/cursor.jsonl', schema: 'cursor' }],
      }));

      expect(installGrokBotIntegration(configPath, workspaceRoot)).toBe(0);
      expect(installGrokBotIntegration(configPath, workspaceRoot)).toBe(0);

      const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
      expect(parsed.schemas.cursor.name).toBe('cursor');
      expect(parsed.schemas['grok-bot'].name).toBe('grok-bot');

      const grokWatches = parsed.watches.filter((watch: { name: string }) => watch.name === 'grok-bot');
      const otherWatches = parsed.watches.filter((watch: { name: string }) => watch.name !== 'grok-bot');
      expect(otherWatches).toHaveLength(1);
      expect(grokWatches).toHaveLength(2);

      const byProject = Object.fromEntries(
        grokWatches.map((watch: { project: string }) => [watch.project, watch]),
      );
      expect(byProject['memindex_work_agent-gamma'].agentId).toBe(gammaId);
      expect(byProject['memindex_work_agent-gamma'].path).toBe(
        path.join(workspaceRoot, 'agent-transcripts', gammaId, '*.jsonl'),
      );
      expect(byProject['memindex_work_agent-gamma'].workspace).toBe(
        path.join(workspaceRoot, '.memindex-projects', 'memindex_work_agent-gamma'),
      );
      expect(byProject['memindex_work_new-bot'].agentId).toBe(newBotId);
      expect(byProject['memindex_work_new-bot'].path).toBe(
        path.join(workspaceRoot, 'agent-transcripts', newBotId, '*.jsonl'),
      );
      expect(byProject['memindex_work_new-bot'].workspace).toBe(
        path.join(workspaceRoot, '.memindex-projects', 'memindex_work_new-bot'),
      );

      expect(grokWatches.some((watch: { path: string }) => watch.path.includes(`${path.sep}*${path.sep}`))).toBe(false);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('ships a Grok Bot transcript fixture with tool_use and tool result lines', () => {
    const lines = readFileSync(fixturePath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line));
    expect(lines[0].role).toBe('assistant');
    expect(lines[0].message.content[0].type).toBe('tool_use');
    expect(lines[1].role).toBe('tool');
    expect(lines[1].message.content[0].toolUseId).toBe('toolu_123');
  });

  it('no-arg install watches a well-known agent-data directory instead of cwd', () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), 'grok-bot-discover-'));
    const fakeHome = path.join(tempRoot, 'home');
    const agentData = path.join(fakeHome, '.grok-bot');
    const installCwd = path.join(tempRoot, 'workspace-a');
    const agentId = 'aaaaaaaa-bbbb-cccc-dddd-333333333333';
    const configPath = path.join(tempRoot, 'transcript-watch.json');
    const previousHome = process.env.HOME;
    const previousAgentData = process.env.GROK_BOT_AGENT_DATA;
    const previousCwd = process.cwd();
    try {
      mkdirSync(installCwd, { recursive: true });
      writeAgent(agentData, agentId, 'Alpha');
      process.env.HOME = fakeHome;
      delete process.env.GROK_BOT_AGENT_DATA;
      process.chdir(installCwd);

      expect(installGrokBotIntegration(configPath)).toBe(0);

      const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
      const grokWatches = parsed.watches.filter((watch: { name: string }) => watch.name === 'grok-bot');
      expect(grokWatches).toHaveLength(1);
      expect(grokWatches[0].path).toBe(path.join(agentData, 'agent-transcripts', agentId, '*.jsonl'));
      expect(grokWatches[0].agentId).toBe(agentId);
      expect(grokWatches[0].project).toBe('memindex_work_alpha');
      expect(grokWatches[0].path.includes(installCwd)).toBe(false);
    } finally {
      process.chdir(previousCwd);
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousAgentData === undefined) delete process.env.GROK_BOT_AGENT_DATA;
      else process.env.GROK_BOT_AGENT_DATA = previousAgentData;
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('creates missing agent transcript directories so glob watches do not abort', () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), 'grok-bot-mkdir-'));
    const configPath = path.join(tempRoot, 'transcript-watch.json');
    const workspaceRoot = path.join(tempRoot, 'agent-host');
    const agentId = 'aaaaaaaa-bbbb-cccc-dddd-444444444444';
    try {
      mkdirSync(path.join(workspaceRoot, 'agents', agentId), { recursive: true });
      writeFileSync(path.join(workspaceRoot, 'agents', agentId, 'profile.json'), JSON.stringify({ name: 'Delta' }));
      mkdirSync(path.join(workspaceRoot, 'agent-transcripts'), { recursive: true });

      expect(installGrokBotIntegration(configPath, workspaceRoot)).toBe(0);
      expect(existsSync(path.join(workspaceRoot, 'agent-transcripts', agentId))).toBe(true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('watches agents that have a memory tree even without profile.json', () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), 'grok-bot-memory-'));
    const configPath = path.join(tempRoot, 'transcript-watch.json');
    const workspaceRoot = path.join(tempRoot, 'agent-host');
    const memoryAgentId = '11111111-1111-4111-8111-111111111111';
    try {
      mkdirSync(path.join(workspaceRoot, 'agents', memoryAgentId, 'memory', 'log'), { recursive: true });
      mkdirSync(path.join(workspaceRoot, 'agent-transcripts'), { recursive: true });

      expect(installGrokBotIntegration(configPath, workspaceRoot)).toBe(0);

      const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
      const grokWatches = parsed.watches.filter((watch: { name: string }) => watch.name === 'grok-bot');
      expect(grokWatches).toHaveLength(1);
      expect(grokWatches[0].agentId).toBe(memoryAgentId);
      expect(grokWatches[0].path).toBe(
        path.join(workspaceRoot, 'agent-transcripts', memoryAgentId, '*.jsonl'),
      );
      expect(existsSync(path.join(workspaceRoot, 'agent-transcripts', memoryAgentId))).toBe(true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  describe('a Grok Bot that keeps its chats in store.db', () => {
    const storeId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
    const writerId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
    const withTemp = (run: (tempRoot: string, root: string, configPath: string) => void): void => {
      const tempRoot = mkdtempSync(path.join(tmpdir(), 'grok-bot-store-'));
      try {
        run(tempRoot, path.join(tempRoot, 'agent-host'), path.join(tempRoot, 'transcript-watch.json'));
      } finally {
        removeTree(tempRoot, tmpdir());
      }
    };
    const writeStoreAgent = (root: string, id: string): void => {
      mkdirSync(path.join(root, 'agents', id), { recursive: true });
      writeFileSync(path.join(root, 'agents', id, 'store.db'), '');
    };
    const writeTranscript = (root: string, id: string): void => {
      mkdirSync(path.join(root, 'agent-transcripts', id), { recursive: true });
      writeFileSync(path.join(root, 'agent-transcripts', id, 'chat.jsonl'), fs_line);
    };
    const fs_line = readFileSync(fixturePath, 'utf-8');

    it('is found as agent data without an agent-transcripts folder', () => {
      withTemp((_temp, root) => {
        writeStoreAgent(root, storeId);
        expect(isGrokBotAgentData(root)).toBe(true);
        expect(inspectGrokBot({ GROK_BOT_AGENT_DATA: root }, root)).toEqual({ watchable: 0, unrecordable: 1 });
      });
    });

    it('creates no folders, no watch and no config, and says the chats cannot be recorded', () => {
      withTemp((_temp, root, configPath) => {
        writeStoreAgent(root, storeId);
        const result = setUpGrokBot(configPath, root);
        expect(result.watches).toEqual([]);
        expect(result.unrecordable.map((agent) => agent.id)).toEqual([storeId]);
        expect(existsSync(path.join(root, 'agent-transcripts'))).toBe(false);
        expect(existsSync(path.join(root, '.memindex-projects'))).toBe(false);
        expect(existsSync(configPath)).toBe(false);
      });
    });

    it('does not count an empty transcript folder an older setup made', () => {
      withTemp((_temp, root, configPath) => {
        writeStoreAgent(root, storeId);
        mkdirSync(path.join(root, 'agent-transcripts', storeId), { recursive: true });
        const result = setUpGrokBot(configPath, root);
        expect(result.watches).toEqual([]);
        expect(result.unrecordable).toHaveLength(1);
        expect(existsSync(configPath)).toBe(false);
      });
    });

    it('removes the grok-bot watch an earlier setup left and keeps every other watch', () => {
      withTemp((_temp, root, configPath) => {
        writeStoreAgent(root, storeId);
        mkdirSync(path.join(root, 'agent-transcripts', storeId), { recursive: true });
        writeFileSync(configPath, JSON.stringify({
          version: 1,
          schemas: { cursor: { name: 'cursor', events: [] }, 'grok-bot': GROK_BOT_SCHEMA },
          watches: [
            { name: 'cursor', path: '/tmp/cursor.jsonl', schema: 'cursor' },
            { name: 'grok-bot', path: path.join(root, 'agent-transcripts', storeId, '*.jsonl'), schema: 'grok-bot', agentId: storeId },
          ],
        }));
        expect(installGrokBotIntegration(configPath, root)).toBe(0);
        const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
        expect(parsed.watches.map((watch: { name: string }) => watch.name)).toEqual(['cursor']);
      });
    });

    it('still watches an agent that writes transcript files, even when it also has a store.db', () => {
      withTemp((_temp, root, configPath) => {
        writeStoreAgent(root, storeId);
        writeStoreAgent(root, writerId);
        writeFileSync(path.join(root, 'agents', writerId, 'profile.json'), JSON.stringify({ name: 'Writer' }));
        writeTranscript(root, writerId);
        const result = setUpGrokBot(configPath, root);
        expect(result.watches.map((watch) => watch.agentId)).toEqual([writerId]);
        expect(result.unrecordable.map((agent) => agent.id)).toEqual([storeId]);
        expect(existsSync(path.join(root, 'agent-transcripts', storeId))).toBe(false);
        expect(inspectGrokBot({ GROK_BOT_AGENT_DATA: root }, root)).toEqual({ watchable: 1, unrecordable: 1 });
      });
    });

    it('treats a brand-new agent with neither store.db nor transcripts as one that may record later', () => {
      withTemp((_temp, root, configPath) => {
        writeAgent(root, storeId, 'Fresh');
        const result = setUpGrokBot(configPath, root);
        expect(result.unrecordable).toEqual([]);
        expect(result.watches).toHaveLength(1);
        expect(result.watches[0].agentId).toBe(storeId);
      });
    });
  });
});
