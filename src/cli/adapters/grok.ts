import type { PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';

const tools: Record<string, string> = {
  bash: 'Bash', run_terminal_command: 'Bash', read_file: 'Read', write_file: 'Write', search_replace: 'Edit',
  grep_search: 'Grep', grep: 'Grep', glob: 'Glob', list_dir: 'LS',
};
const text = (value: unknown): string | undefined => typeof value === 'string' && value.length > 0 ? value : undefined;
function eventName(value: unknown): string | undefined {
  return text(value)?.replace(/(^|_)([a-z])/g, (_match, _separator, letter: string) => letter.toUpperCase());
}
function toolName(value: unknown): string | undefined {
  const name = text(value);
  if (!name) return undefined;
  if (name.includes('__') && !name.startsWith('mcp__')) return `mcp__${name}`;
  return Object.hasOwn(tools, name) ? tools[name] : name;
}
function toolInput(name: string | undefined, value: unknown): unknown {
  if (!['Read', 'Write', 'Edit'].includes(name ?? '') || !value || typeof value !== 'object' || Array.isArray(value)) return value;
  const input = value as Record<string, unknown>;
  const filePath = text(input.file_path) ?? text(input.target_file) ?? text(input.path);
  return filePath && !text(input.file_path) ? { ...input, file_path: filePath } : value;
}

export const grokAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const cwd = r.cwd ?? r.workspaceRoot ?? process.env.GROK_WORKSPACE_ROOT ?? process.cwd();
    if (!isValidCwd(cwd)) throw new AdapterRejectedInput('invalid_cwd');
    const sessionId = text(r.sessionId) ?? text(r.session_id) ?? text(process.env.GROK_SESSION_ID);
    if (!sessionId) throw new AdapterRejectedInput('missing_session_id');
    let nativeName = r.toolName ?? r.effectiveToolName ?? r.tool_name;
    let nativeInput = r.toolInput ?? r.tool_input;
    // Grok's lazy MCP discovery invokes tools through this wrapper. Unwrap it
    // so shared retrieval suppression and explicit save_memory capture apply.
    if (nativeName === 'use_tool' && nativeInput && typeof nativeInput === 'object' && !Array.isArray(nativeInput)) {
      const call = nativeInput as Record<string, unknown>;
      if (text(call.tool_name)) {
        nativeName = call.tool_name;
        nativeInput = call.tool_input;
      }
    }
    const name = toolName(nativeName);
    const prompt = text(r.prompt)?.replace(/^\s*<user_query>\s*([\s\S]*?)\s*<\/user_query>\s*$/, '$1');
    const source = r.source === 'new' ? 'startup' : r.source;
    return {
      sessionId, cwd, prompt, toolName: name, toolInput: toolInput(name, nativeInput),
      toolResponse: r.toolResult ?? r.toolResponse ?? r.tool_response ?? (r.error !== undefined ? { error: r.error } : undefined),
      toolUseId: text(r.toolUseId) ?? text(r.tool_use_id),
      hookEventName: eventName(r.hookEventName ?? r.hook_event_name ?? process.env.GROK_HOOK_EVENT),
      sessionSource: source === 'startup' || source === 'resume' || source === 'clear' || source === 'compact' ? source : undefined,
      lastAssistantMessage: text(r.lastAssistantMessage),
      reason: text(r.reason), turnId: text(r.promptId),
      // Grok's persisted updates are not Claude transcripts. Do not hand their
      // path to the shared transcript parser or invent unavailable tool output.
    };
  },
  // Grok ignores passive hook stdout. The Node MCP launcher also runs this
  // hook under Bun and reads its text for initialize.instructions, keeping
  // the Bun-only renderer out of the Node bundle.
  formatOutput(result) { return result.hookSpecificOutput?.additionalContext ?? ''; },
};
