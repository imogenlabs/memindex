import type { PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';
import type { NormalizedHookInput } from '../types.js';
import { contentToText, extractLastMessage, findLastJsonlEntryBackward, lastAntigravityNodeType } from '../../shared/transcript-parser.js';
import { logger } from '../../utils/logger.js';

function antigravityInvocationResponse(transcriptPath: string | undefined): string {
  if (!transcriptPath) return '';
  const text = findLastJsonlEntryBackward<string>(transcriptPath, (node) => {
    if (node?.type === 'USER_INPUT') return '';
    if (node?.type === 'PLANNER_RESPONSE') return contentToText(node.content) ?? '';
    return undefined;
  });
  return text?.trim() ? text : '';
}

function unwrapAgyUserInput(text: string): string {
  const match = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (match) return match[1].trim();
  return text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim();
}

export function resolveAntigravityPreInvocation(input: NormalizedHookInput): NormalizedHookInput {
  let startsTurn = false;
  try {
    startsTurn = input.transcriptPath ? lastAntigravityNodeType(input.transcriptPath) === 'USER_INPUT' : false;
  } catch (error) {
    logger.warn('HOOK', 'antigravity: transcript unreadable, not recording a prompt for this model call', {
      transcriptPath: input.transcriptPath,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (startsTurn) {
    return input.prompt === undefined ? input : { ...input, submittedPrompt: input.prompt };
  }
  return { ...input, submittedPrompt: null };
}

function unwrapAgyMcpCall(toolName: string | undefined, toolInput: unknown): { toolName: string; toolInput: unknown } | null {
  if (toolName !== 'call_mcp_tool' || !toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) return null;
  const { ServerName: server, ToolName: tool, Arguments: args } = toolInput as Record<string, unknown>;
  if (typeof server !== 'string' || !server.trim() || typeof tool !== 'string' || !tool.trim()) return null;
  return { toolName: `mcp__${server.trim()}__${tool.trim()}`, toolInput: args ?? {} };
}

function agyToolUseId(conversationId: unknown, stepIdx: unknown, toolCallId?: unknown): string | undefined {
  if (typeof conversationId !== 'string' || !conversationId) return undefined;
  if (typeof stepIdx === 'number' && Number.isInteger(stepIdx) && stepIdx >= 0) {
    return `${conversationId}-step-${stepIdx}`;
  }
  if (typeof toolCallId === 'string' && toolCallId.trim()) {
    return `${conversationId}-${toolCallId.trim()}`;
  }
  return undefined;
}

function hasNonEmptyToolResult(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return true;
}

export const antigravityCliAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = (raw ?? {}) as any;

    const cwd = r.workspacePaths?.[0]
      ?? r.cwd
      ?? process.env.GEMINI_CWD
      ?? process.env.GEMINI_PROJECT_DIR
      ?? process.env.CLAUDE_PROJECT_DIR
      ?? process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }

    const sessionId = r.conversationId
      ?? r.session_id
      ?? process.env.GEMINI_SESSION_ID
      ?? undefined;

    const transcriptPath = r.transcriptPath ?? r.transcript_path;

    const hasToolCall = Boolean(r.toolCall);
    const isInvocationEvent = 'invocationNum' in r && !hasToolCall;

    let toolName: string | undefined = r.toolCall?.name ?? r.tool_name;
    let toolInput: unknown = r.toolCall?.args ?? r.tool_input;
    const mcpCall = unwrapAgyMcpCall(toolName, toolInput);
    if (mcpCall) ({ toolName, toolInput } = mcpCall);
    let toolResponse: unknown = r.tool_response;
    const toolUseId = hasToolCall ? agyToolUseId(r.conversationId, r.stepIdx, r.toolCall?.id) : undefined;

    const transcriptPrompt = transcriptPath
      ? unwrapAgyUserInput(extractLastMessage(transcriptPath, 'user'))
      : '';
    const prompt: string | undefined = r.prompt ?? (transcriptPrompt || undefined);

    if (isInvocationEvent) {
      const response = antigravityInvocationResponse(transcriptPath);
      toolName = response ? 'AntigravityProvider' : undefined;
      toolInput = { prompt: prompt ?? 'User Query' };
      toolResponse = response ? { response } : undefined;
    }

    if (hasToolCall && toolName && toolResponse === undefined) {
      const hasError = typeof r.error === 'string' && r.error.length > 0;
      const hasResult = hasNonEmptyToolResult(r.result);
      if (hasError) {
        toolResponse = hasResult
          ? { is_error: true, error: r.error, result: r.result }
          : { is_error: true, error: r.error };
      } else if (hasResult) {
        toolResponse = r.result;
      } else {
        toolResponse = { status: 'completed' };
      }
    }

    return {
      sessionId,
      cwd,
      prompt,
      toolName,
      toolInput,
      toolResponse,
      toolUseId,
      transcriptPath,
    };
  },

  formatOutput(result) {
    const r = result ?? {};

    if (r.continue === false || r.decision === 'block') {
      return { decision: 'deny', reason: r.reason ?? 'Denied by hook' };
    }

    const additionalContext = r.hookSpecificOutput?.additionalContext ?? r.systemMessage;
    if (additionalContext) {
      const ansiRegex = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
      const cleanMessage = (additionalContext as string).replace(ansiRegex, '');
      // SessionStart and the older PreInvocation fallback share this output contract.
      return { injectSteps: [{ ephemeralMessage: cleanMessage }] };
    }

    return {};
  }
};
