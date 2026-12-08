import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { ensureObserverSessionsDir } from '../shared/paths.js';
import { recordObserverToolAttempt } from '../utils/observer-audit.js';
import { logger } from '../utils/logger.js';

export type ObserverThinkingOption = Options['thinking'] | 'omit';
export const DEFAULT_OBSERVER_THINKING_BUDGET_TOKENS = 1024;

export function resolveObserverThinkingOption(raw: string | undefined): ObserverThinkingOption {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'omit') return 'omit';
  if (value === 'adaptive') return { type: 'adaptive' };
  if (value === 'enabled' || value.startsWith('enabled:')) {
    const requested = value === 'enabled' ? DEFAULT_OBSERVER_THINKING_BUDGET_TOKENS : Number(value.slice('enabled:'.length));
    const budget = Number.isSafeInteger(requested) && requested > 0
      ? Math.max(DEFAULT_OBSERVER_THINKING_BUDGET_TOKENS, requested)
      : DEFAULT_OBSERVER_THINKING_BUDGET_TOKENS;
    return { type: 'enabled', budgetTokens: budget };
  }
  if (value !== '' && value !== 'disabled') {
    logger.warn('SDK', 'Unrecognized MEMINDEX_OBSERVER_THINKING value; keeping thinking disabled', { value: raw });
  }
  return { type: 'disabled' };
}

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

export const SDK_SESSION_TITLES: Record<HardenedSdkOptionsInput['source'], string> = {
  Observer: 'memindex observer',
  KnowledgeAgent: 'memindex knowledge agent',
};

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
    title: SDK_SESSION_TITLES[input.source],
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
