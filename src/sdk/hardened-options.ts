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
  /**
   * System framing for the observer generation. KnowledgeAgent and one-turn
   * helpers leave this unset; the observer passes its fixed instructions so a
   * summary request is not read as an instruction from the observed session
   * (#7041).
   */
  systemPrompt?: Options['systemPrompt'];
}

function normalizeModelForThinking(model: string): string {
  return model.trim().replace(/(?:\[1m\])+$/i, '').trim().toLowerCase();
}

function shouldPinHaikuThinking(model: string, env: NodeJS.ProcessEnv): boolean {
  // Gateways can map Claude model names to upstreams that reject disabled thinking.
  if (env.ANTHROPIC_BASE_URL && !/^https:\/\/api\.anthropic\.com\/?$/i.test(env.ANTHROPIC_BASE_URL)) {
    return false;
  }
  const cloudFlags = [env.CLAUDE_CODE_USE_BEDROCK, env.CLAUDE_CODE_USE_VERTEX, env.CLAUDE_CODE_USE_FOUNDRY];
  if (cloudFlags.some(value => value && !/^(?:0|false)$/i.test(value.trim()))) return false;

  const requested = normalizeModelForThinking(model);
  // --model haiku uses the main model override. SMALL_FAST_MODEL is for helpers.
  const haiku = requested === 'haiku'
    ? normalizeModelForThinking(env.ANTHROPIC_DEFAULT_HAIKU_MODEL ?? 'haiku')
    : requested;
  // A dated Haiku 5.5 snapshot takes the same request shape as the alias.
  return haiku === 'haiku' || /^claude-haiku-5-5(?:-\d{8})?$/.test(haiku);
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

  const thinking = input.source === 'Observer' && !input.omitThinking ? { type: 'disabled' as const } : undefined;
  const pinHaikuThinking = thinking && shouldPinHaikuThinking(input.model, input.env);
  return {
    model: input.model,
    cwd: input.cwd ?? ensureObserverSessionsDir(),
    env: input.env,
    pathToClaudeCodeExecutable: input.pathToClaudeCodeExecutable,
    title: SDK_SESSION_TITLES[input.source],
    ...(input.abortController ? { abortController: input.abortController } : {}),
    ...(input.resume ? { resume: input.resume } : {}),
    ...(input.spawnClaudeCodeProcess ? { spawnClaudeCodeProcess: input.spawnClaudeCodeProcess } : {}),
    ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
    ...(thinking ? { thinking } : {}),
    ...(pinHaikuThinking ? { settings: JSON.stringify({ env: {
      CLAUDE_CODE_DISABLE_THINKING: '1', CLAUDE_CODE_EXTRA_BODY: JSON.stringify({ thinking }),
    } }) } : {}),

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
