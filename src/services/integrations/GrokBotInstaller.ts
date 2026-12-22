import { existsSync, mkdirSync, readdirSync, readFileSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { readJsonFileWithBom, writeFileAtomic } from '../../shared/atomic-json.js';
import { DEFAULT_CONFIG_PATH, DEFAULT_STATE_PATH, expandHomePath, SAMPLE_CONFIG } from '../transcripts/config.js';
import type { TranscriptSchema, TranscriptWatchConfig, WatchTarget } from '../transcripts/types.js';

export const GROK_BOT_SCHEMA: TranscriptSchema = {
  name: 'grok-bot',
  version: '1',
  description: 'Grok Bot transcript schema for agent-transcripts/*.jsonl exports',
  events: [
    {
      name: 'grok-user-message',
      match: { path: 'role', equals: 'user' },
      action: 'user_message',
      fields: {
        prompt: { coalesce: ['message.content[0].text', 'message.content[0].content'] },
      },
    },
    {
      name: 'grok-assistant-text',
      match: { path: 'role', equals: 'assistant' },
      action: 'assistant_message',
      fields: {
        message: { coalesce: ['message.content[0].text', 'message.content[0].content'] },
      },
    },
    {
      name: 'grok-tool-use',
      match: { path: 'message.content[0].type', equals: 'tool_use' },
      action: 'tool_use',
      fields: {
        toolId: { coalesce: ['message.content[0].toolUseId', 'message.content[0].tool_use_id', 'message.content[0].id'] },
        toolName: 'message.content[0].name',
        toolInput: { coalesce: ['message.content[0].input', 'message.content[0].arguments'] },
      },
    },
    {
      name: 'grok-tool-result',
      match: { path: 'role', equals: 'tool' },
      action: 'tool_result',
      fields: {
        toolId: { coalesce: ['message.content[0].toolUseId', 'message.content[0].tool_use_id', 'message.content[0].toolId', 'message.content[0].tool_id', 'message.content[0].id'] },
        toolUseId: { coalesce: ['message.content[0].toolUseId', 'message.content[0].tool_use_id', 'message.content[0].toolId', 'message.content[0].tool_id', 'message.content[0].id'] },
        toolName: 'message.content[0].name',
        toolResponse: { coalesce: ['message.content[0].content', 'message.content[0].output', 'message.content[0].text'] },
      },
    },
  ],
};

const GENERIC_DIRS = new Set([
  '',
  '/',
  'root',
  'claude',
  'user',
  'home',
  'work',
  'workspace',
  'tmp',
  'uploads',
  'outputs',
  'box',
]);

export function resolveGrokBotProject(name: string): string {
  const base = String(name ?? '').replace(/\/+$/, '').split('/').pop() || '';
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return 'memindex_work_' + (GENERIC_DIRS.has(slug) ? 'root' : slug);
}

/** An agent data root: an `agents` folder next to `agent-transcripts`, or agents that keep their chats in a `store.db`. */
export function isGrokBotAgentData(dir: string): boolean {
  const agentsDir = path.join(dir, 'agents');
  if (!existsSync(agentsDir)) return false;
  if (existsSync(path.join(dir, 'agent-transcripts'))) return true;
  try {
    return readdirSync(agentsDir, { withFileTypes: true }).some((entry) => entry.isDirectory() && existsSync(path.join(agentsDir, entry.name, 'store.db')));
  } catch {
    return false;
  }
}

export function wellKnownGrokBotAgentDataDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  const xdgDataHome = env.XDG_DATA_HOME?.trim() || path.join(home, '.local', 'share');
  const candidates = [
    path.join(home, '.grok-bot'),
    path.join(xdgDataHome, 'grok-bot'),
    path.join(home, 'Library', 'Application Support', 'Grok Bot'),
    path.join(home, 'Library', 'Application Support', 'GrokBot'),
    path.join(home, 'Library', 'Application Support', 'xAI', 'Grok Bot'),
    '/home/box',
  ];
  return [...new Set(candidates.filter((dir) => dir && dir !== '/'))];
}

function discoverGrokBotAgentDataRoot(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const override = env.GROK_BOT_AGENT_DATA?.trim();
  if (override) {
    return path.resolve(cwd, override);
  }

  for (const dir of wellKnownGrokBotAgentDataDirs(env)) {
    if (isGrokBotAgentData(dir)) {
      return dir;
    }
  }

  const nested = path.join(cwd, 'agent-data');
  if (isGrokBotAgentData(nested)) {
    return nested;
  }
  if (isGrokBotAgentData(cwd)) {
    return cwd;
  }
  return cwd;
}

function resolveGrokBotAgentDataRoot(workspaceRoot: string): string {
  if (isGrokBotAgentData(workspaceRoot)) {
    return workspaceRoot;
  }
  const nested = path.join(workspaceRoot, 'agent-data');
  if (isGrokBotAgentData(nested)) {
    return nested;
  }
  return workspaceRoot;
}

function grokBotProjectWorkspace(agentDataRoot: string, project: string): string {
  return path.join(agentDataRoot, '.memindex-projects', project);
}

function ensureGrokBotProjectWorkspace(agentDataRoot: string, project: string): string {
  const workspace = grokBotProjectWorkspace(agentDataRoot, project);
  mkdirSync(workspace, { recursive: true });
  return workspace;
}

function ensureGrokBotTranscriptDir(agentDataRoot: string, agentId: string): string {
  const transcriptDir = agentId === '*'
    ? path.join(agentDataRoot, 'agent-transcripts')
    : path.join(agentDataRoot, 'agent-transcripts', agentId);
  mkdirSync(transcriptDir, { recursive: true });
  return transcriptDir;
}

function buildGrokBotAgentWatch(
  agentDataRoot: string,
  agentId: string,
  project: string,
  workspace: string,
): WatchTarget {
  ensureGrokBotTranscriptDir(agentDataRoot, agentId);
  return {
    name: 'grok-bot',
    schema: 'grok-bot',
    path: path.join(agentDataRoot, 'agent-transcripts', agentId, '*.jsonl'),
    workspace,
    project,
    startAtEnd: true,
    ...(agentId !== '*' ? { agentId } : {}),
  };
}

/**
 * 'yes': it writes transcript files. 'no': it keeps its chats in `store.db` and writes none, so there is nothing to watch.
 * 'unknown': neither exists yet (a new bot), so the watch is set up and starts when transcripts appear.
 * An empty `agent-transcripts/<id>` folder proves nothing: older setups created them.
 */
export type GrokBotRecording = 'yes' | 'no' | 'unknown';

export interface GrokBotAgent {
  id: string;
  name: string;
  recording: GrokBotRecording;
}

function grokBotRecording(agentDataRoot: string, agentId: string): GrokBotRecording {
  try {
    if (readdirSync(path.join(agentDataRoot, 'agent-transcripts', agentId)).some((file) => file.endsWith('.jsonl'))) return 'yes';
  } catch {
    // no transcript folder, or one we cannot read: same as no transcripts
  }
  return existsSync(path.join(agentDataRoot, 'agents', agentId, 'store.db')) ? 'no' : 'unknown';
}

export function listGrokBotAgents(agentDataRoot: string): GrokBotAgent[] {
  const agentsDir = path.join(agentDataRoot, 'agents');
  if (!existsSync(agentsDir)) {
    return [];
  }

  const agents: GrokBotAgent[] = [];
  for (const entry of readdirSync(agentsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('sand-subagent-')) continue;
    const profilePath = path.join(agentsDir, entry.name, 'profile.json');
    const memoryDir = path.join(agentsDir, entry.name, 'memory');
    const hasProfile = existsSync(profilePath);
    const hasMemory = existsSync(memoryDir);
    const recording = grokBotRecording(agentDataRoot, entry.name);
    if (!hasProfile && !hasMemory && recording !== 'no') continue;

    let name = '';
    if (hasProfile) {
      try {
        const profile = JSON.parse(readFileSync(profilePath, 'utf-8')) as { name?: unknown };
        name = typeof profile.name === 'string' ? profile.name : '';
      } catch {
        if (!hasMemory && recording !== 'no') continue;
      }
    }
    agents.push({ id: entry.name, name, recording });
  }
  return agents;
}

export function buildGrokBotWatch(workspaceRoot = process.cwd()): WatchTarget {
  const agentDataRoot = resolveGrokBotAgentDataRoot(workspaceRoot);
  const project = resolveGrokBotProject('');
  return buildGrokBotAgentWatch(
    agentDataRoot,
    '*',
    project,
    grokBotProjectWorkspace(agentDataRoot, project),
  );
}

function buildGrokBotWatches(agentDataRoot: string, agents: GrokBotAgent[]): WatchTarget[] {
  if (agents.length === 0) {
    const project = resolveGrokBotProject('');
    const workspace = ensureGrokBotProjectWorkspace(agentDataRoot, project);
    return [buildGrokBotAgentWatch(agentDataRoot, '*', project, workspace)];
  }

  return agents.filter((agent) => agent.recording !== 'no').map((agent) => {
    const project = resolveGrokBotProject(agent.name);
    const workspace = ensureGrokBotProjectWorkspace(agentDataRoot, project);
    return buildGrokBotAgentWatch(agentDataRoot, agent.id, project, workspace);
  });
}

function loadOrCreateConfig(configPath: string): TranscriptWatchConfig {
  const resolvedPath = expandHomePath(configPath);
  if (!existsSync(resolvedPath)) {
    return {
      ...SAMPLE_CONFIG,
      schemas: { ...(SAMPLE_CONFIG.schemas ?? {}) },
      watches: [...SAMPLE_CONFIG.watches],
      stateFile: DEFAULT_STATE_PATH,
    };
  }

  const parsed = readJsonFileWithBom<TranscriptWatchConfig>(resolvedPath);
  return {
    version: 1,
    schemas: { ...(parsed.schemas ?? {}) },
    watches: Array.isArray(parsed.watches) ? parsed.watches : [],
    stateFile: parsed.stateFile ?? DEFAULT_STATE_PATH,
  };
}

/** What the user gives a Grok Bot whose chats MemIndex cannot record, so it searches and saves notes itself. */
export const GROK_BOT_STANDING_INSTRUCTION =
  'Before you start work, search MemIndex for what earlier work on this project learned. '
  + 'When you finish, call the save_memory tool with what you did, what you decided and why.';

export interface GrokBotSetup {
  configPath: string;
  watches: WatchTarget[];
  /** Agents that keep their chats where MemIndex cannot read them. */
  unrecordable: GrokBotAgent[];
}

export function setUpGrokBot(configPath = DEFAULT_CONFIG_PATH, workspaceRoot?: string): GrokBotSetup {
  const resolvedWorkspaceRoot = workspaceRoot?.trim()
    ? workspaceRoot.trim()
    : discoverGrokBotAgentDataRoot();
  const resolvedConfigPath = expandHomePath(configPath);
  const agentDataRoot = resolveGrokBotAgentDataRoot(resolvedWorkspaceRoot);
  const agents = listGrokBotAgents(agentDataRoot);
  const watches = buildGrokBotWatches(agentDataRoot, agents);
  const unrecordable = agents.filter((agent) => agent.recording === 'no');

  // With nothing to watch there is no config to make; one an earlier setup made only loses its Grok Bot watches.
  if (watches.length > 0 || existsSync(resolvedConfigPath)) {
    const configDir = path.dirname(resolvedConfigPath);
    if (!existsSync(configDir)) {
      mkdirSync(configDir, { recursive: true });
    }
    const config = loadOrCreateConfig(resolvedConfigPath);
    if (watches.length > 0) {
      config.schemas = { ...(config.schemas ?? {}), 'grok-bot': GROK_BOT_SCHEMA };
    }
    config.watches = [
      ...config.watches.filter((watch) => watch.name !== 'grok-bot'),
      ...watches,
    ];
    writeFileAtomic(resolvedConfigPath, JSON.stringify(config, null, 2) + '\n');
  }
  return { configPath: resolvedConfigPath, watches, unrecordable };
}

export function installGrokBotIntegration(configPath = DEFAULT_CONFIG_PATH, workspaceRoot?: string): number {
  const { configPath: resolvedConfigPath, watches, unrecordable } = setUpGrokBot(configPath, workspaceRoot);
  if (watches.length > 0) console.log(`  Configured Grok Bot transcript watcher: ${resolvedConfigPath}`);
  for (const watch of watches) {
    console.log(`  Watching: ${watch.path}`);
  }
  if (unrecordable.length > 0) console.log(`  ${unrecordable.length} Grok Bot agent(s) keep chats MemIndex cannot read, so they are not watched.`);
  return 0;
}

/** What this machine's Grok Bot data allows: how many agents MemIndex can record and how many it cannot. */
export function inspectGrokBot(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): { watchable: number; unrecordable: number } {
  const agents = listGrokBotAgents(resolveGrokBotAgentDataRoot(discoverGrokBotAgentDataRoot(env, cwd)));
  const unrecordable = agents.filter((agent) => agent.recording === 'no').length;
  return { watchable: agents.length - unrecordable, unrecordable };
}
