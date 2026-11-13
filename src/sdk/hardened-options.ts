import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { ensureObserverSessionsDir } from '../shared/paths.js';
import { recordObserverToolAttempt } from '../utils/observer-audit.js';
import { logger } from '../utils/logger.js';

export const OBSERVER_DISALLOWED_TOOLS = [
  'Bash',
  'Read',
  'Write',
  'Edit',
  'Grep',
  'Glob',
  'WebFetch',
  'WebSearch',
  'Task',
  'NotebookEdit',
  'AskUserQuestion',
  'TodoWrite',
  'SendMessage',
  'ListAgents',
] as const;

export interface HardenedSdkOptionsInput {
  source: 'Observer' | 'KnowledgeAgent';
  omitThinking?: boolean;
  sessionDbId?: number;
  contentSessionId?: string;
  project?: string;

  model: string;
  env: NodeJS.ProcessEnv;
  pathToClaudeCodeExecutable: string;
  cwd?: string;
  abortController?: AbortController;
  resume?: string;
  spawnClaudeCodeProcess?: Options['spawnClaudeCodeProcess'];
}

export function buildHardenedSdkOptions(input: HardenedSdkOptionsInput): Options {
  const canUseTool: Options['canUseTool'] = async (toolName, toolInput) => {
    recordObserverToolAttempt({
      source: input.source,
      sessionDbId: input.sessionDbId,
      contentSessionId: input.contentSessionId,
      project: input.project,
      tool_name: toolName,
      tool_input: toolInput,
      result: 'denied',
    });
    logger.warn('SECURITY', `Blocked tool use by ${input.source}: ${toolName}`, {
      sessionId: input.sessionDbId,
      source: input.source,
      tool_name: toolName,
    });
    return {
      behavior: 'deny',
      message: `${input.source} is forbidden from tool use (memindex hard lockdown).`,
    };
  };

  return {
    model: input.model,
    cwd: input.cwd ?? ensureObserverSessionsDir(),
    env: input.env,
    pathToClaudeCodeExecutable: input.pathToClaudeCodeExecutable,
    ...(input.abortController ? { abortController: input.abortController } : {}),
    ...(input.resume ? { resume: input.resume } : {}),
    ...(input.spawnClaudeCodeProcess ? { spawnClaudeCodeProcess: input.spawnClaudeCodeProcess } : {}),
    ...(input.source === 'Observer' && !input.omitThinking ? { thinking: { type: 'disabled' as const } } : {}),

    tools: [],
    allowedTools: [],
    disallowedTools: [...OBSERVER_DISALLOWED_TOOLS],
    permissionMode: 'dontAsk',
    canUseTool,

    additionalDirectories: [],
    mcpServers: {},
    settingSources: [],
    strictMcpConfig: true,
  };
}
