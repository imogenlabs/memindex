import type { NormalizedHookInput, PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function commonInput(raw: Record<string, unknown>): NormalizedHookInput {
  const sessionId = text(raw.session_id) ?? text(process.env.MUSE_SESSION_ID);
  if (!sessionId) throw new AdapterRejectedInput('missing_session_id');
  const cwd = raw.cwd ?? process.cwd();
  if (!isValidCwd(cwd)) throw new AdapterRejectedInput('invalid_cwd');
  const source = raw.source;
  return {
    sessionId, cwd,
    hookEventName: text(raw.hook_event_name),
    prompt: text(raw.prompt) ?? text(raw.user_input),
    lastAssistantMessage: text(raw.last_assistant_message),
    reason: text(raw.reason),
    turnId: text(raw.turn_id),
    model: text(raw.model),
    agentId: text(raw.agent_id),
    agentType: text(raw.agent_type),
    sessionSource: source === 'startup' || source === 'resume' || source === 'clear' || source === 'compact'
      ? source : undefined,
  };
}

export const museAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = record(raw);
    if (r.hook_event_name === 'PostToolBatch' || 'tool_calls' in r) {
      throw new AdapterRejectedInput('batch_requires_expansion');
    }
    return commonInput(r);
  },

  normalizeInputs(raw) {
    const r = record(raw);
    if (r.hook_event_name !== 'PostToolBatch' && !('tool_calls' in r)) {
      return [this.normalizeInput(raw)];
    }
    const common = commonInput(r);
    if (!Array.isArray(r.tool_calls)) throw new AdapterRejectedInput('invalid_tool_batch');
    return r.tool_calls.flatMap(call => {
      const tool = record(call);
      const toolName = text(tool.tool_name);
      if (!toolName) return [];
      return [{ ...common, toolName, toolInput: tool.tool_input,
        toolResponse: tool.tool_response, toolUseId: text(tool.tool_use_id) }];
    });
  },

  formatOutput(result) {
    const additionalContext = result.hookSpecificOutput?.additionalContext;
    if (!additionalContext) return '';
    return { hookSpecificOutput: {
      hookEventName: result.hookSpecificOutput!.hookEventName,
      additionalContext,
    } };
  },
};
