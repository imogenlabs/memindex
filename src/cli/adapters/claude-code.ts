import type { PlatformAdapter, NormalizedHookInput, HookResult } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';
import { withPersistedOutputTail } from './claude-code-persisted-output.js';
import { resolveHookProjectPath } from '../../utils/project-name.js';

const MAX_AGENT_FIELD_LEN = 128;
const pickAgentField = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 && v.length <= MAX_AGENT_FIELD_LEN ? v : undefined;
const pickStringField = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined;

const failedToolResponse = (r: Record<string, unknown>): { is_error: true; error: unknown; is_interrupt: boolean } | undefined =>
  r.hook_event_name === 'PostToolUseFailure' ? { is_error: true, error: r.error, is_interrupt: r.is_interrupt === true } : undefined;

export const normalizeSubmittedPrompt = (raw: unknown): string | null | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, 'submitted_prompt')) return undefined;
  const value = record.submitted_prompt;
  if (typeof value !== 'string') return null;
  return value.trim() ? value : null;
};

export const claudeCodeAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = (raw ?? {}) as any;
    const inputCwd = r.cwd ?? process.cwd();
    if (!isValidCwd(inputCwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }
    const cwd = resolveHookProjectPath(inputCwd);
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }
    const source = r.source;
    return {
      sessionId: r.session_id ?? r.id ?? r.sessionId,
      hookEventName: pickStringField(r.hook_event_name),
      cwd,
      sessionSource: source === 'startup' || source === 'resume' || source === 'clear' || source === 'compact'
        ? source
        : undefined,
      prompt: r.prompt,
      submittedPrompt: normalizeSubmittedPrompt(r),
      toolName: r.tool_name,
      toolInput: r.tool_input,
      toolResponse: withPersistedOutputTail(r.tool_response) ?? failedToolResponse(r),
      toolUseId: typeof r.tool_use_id === 'string' ? r.tool_use_id : undefined,
      transcriptPath: r.transcript_path,
      // The session's current prompt, also on a subagent's events. The prompt's transcript row carries it as promptId.
      turnId: pickStringField(r.prompt_id),
      lastAssistantMessage: pickStringField(r.last_assistant_message),
      reason: pickStringField(r.reason),
      agentId: pickAgentField(r.agent_id),
      agentType: pickAgentField(r.agent_type),
    };
  },
  formatOutput(result) {
    const r = result ?? ({} as HookResult);
    if (r.hookSpecificOutput) {
      const output: Record<string, unknown> = { hookSpecificOutput: result.hookSpecificOutput };
      if (r.systemMessage) {
        output.systemMessage = r.systemMessage;
      }
      return output;
    }
    const output: Record<string, unknown> = {};
    if (r.systemMessage) {
      output.systemMessage = r.systemMessage;
    }
    return output;
  }
};
