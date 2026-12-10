// SPDX-License-Identifier: Apache-2.0
// Adapted from the upstream project; attribution is preserved in NOTICE.
import { stripVTControlCharacters } from 'util';
import type { HookResult, NormalizedHookInput, PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';
import { normalizeMemoryMcpToolName } from './memory-mcp-tool-name.js';

const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
// Gemini includes SessionStart context as leading reserved hook_context blocks
// in BeforeAgent.prompt. Keep recall out of the next stored user prompt.
function submittedPrompt(value: unknown): string | undefined {
  return text(value)?.replace(/^(?:\s*<hook_context>[\s\S]*?<\/hook_context>\s*)+/, '');
}
const TOOL_NAMES: Record<string, string> = {
  read_file: 'Read', write_file: 'Write', replace: 'Edit', run_shell_command: 'Bash',
  list_directory: 'LS', glob: 'Glob', grep_search: 'Grep',
};

function normalizeToolName(nativeName: string | undefined): string | undefined {
  const memoryTool = normalizeMemoryMcpToolName(nativeName);
  if (!nativeName || memoryTool !== nativeName) return memoryTool;
  return Object.hasOwn(TOOL_NAMES, nativeName) ? TOOL_NAMES[nativeName] : nativeName;
}

// Gemini CLI 0.44.1 exposes no tool-call ID in AfterTool. Do not manufacture
// one from arguments: two identical calls can be distinct live events.
export const geminiAdapter: PlatformAdapter = {
  normalizeInput(raw): NormalizedHookInput {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (!isValidCwd(r.cwd)) throw new AdapterRejectedInput('invalid_cwd');
    if (!text(r.session_id)) throw new AdapterRejectedInput('missing_session_id');
    const toolName = normalizeToolName(text(r.tool_name));
    return {
      sessionId: r.session_id as string,
      cwd: r.cwd,
      platform: 'gemini',
      hookEventName: text(r.hook_event_name),
      prompt: submittedPrompt(r.prompt),
      toolName,
      nativeToolName: text(r.tool_name),
      toolInput: r.tool_input,
      // AfterTool fires for failed calls too, with the failure in `error`; mark it
      // so a failed replace or read is not recorded as file evidence.
      toolResponse: isRecord(r.tool_response) && r.tool_response.error ? { ...r.tool_response, is_error: true } : r.tool_response,
      transcriptPath: text(r.transcript_path),
      lastAssistantMessage: text(r.prompt_response),
      reason: text(r.reason),
      sessionSource: r.source === 'startup' || r.source === 'resume' || r.source === 'clear' ? r.source : undefined,
    };
  },
  formatOutput(result: HookResult): unknown {
    // Capture must never deny a Gemini tool, retry a turn, or rewrite arguments.
    // systemMessage is shown in Gemini's terminal, so drop ANSI styling meant for other hosts.
    const output: Record<string, unknown> = {};
    const context = result.hookSpecificOutput?.additionalContext;
    if (typeof context === 'string' && context.length > 0) output.hookSpecificOutput = { additionalContext: context };
    const message = typeof result.systemMessage === 'string' ? stripVTControlCharacters(result.systemMessage) : '';
    if (message.length > 0) output.systemMessage = message;
    return output;
  },
};
