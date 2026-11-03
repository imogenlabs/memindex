import type { NormalizedHookInput, PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';

// Copilot CLI sends camelCase payloads for camelCase hook names and snake_case
// payloads for the PascalCase (VS Code style) names. Read either.
const TOOL_NAMES: Record<string, string> = {
  bash: 'Bash', powershell: 'PowerShell', view: 'Read', edit: 'Edit', create: 'Write', grep: 'Grep', glob: 'Glob',
};

// Copilot names MCP tools "<server>-<tool>"; the shared handlers know mcp__<server>__<tool>.
const MEMINDEX_MCP_TOOL = /^(memindex|mcp-search|agent-mem)[-_.:](.+)$/i;
function canonicalToolName(name: string): string {
  const match = MEMINDEX_MCP_TOOL.exec(name);
  return match ? `mcp__${match[1]}__${match[2]}` : TOOL_NAMES[name] ?? name;
}

// The shared file handling reads file_path; Copilot's file tools send path.
function withFilePath(name: string, input: unknown): unknown {
  if (!['Read', 'Edit', 'Write'].includes(name) || input === null || typeof input !== 'object' || Array.isArray(input)) return input;
  const args = input as Record<string, unknown>;
  const filePath = text(args.file_path) ?? text(args.path);
  return filePath && !text(args.file_path) ? { ...args, file_path: filePath } : input;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// toolArgs arrives as an object in the current reference and as a JSON string in earlier builds.
function toolInput(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

function toolResponse(raw: Record<string, unknown>): unknown {
  const error = text(raw.error);
  if (error) return { error };
  const result = record(raw.toolResult ?? raw.tool_result);
  if (Object.keys(result).length === 0) return raw.toolResult ?? raw.tool_result;
  const output = result.textResultForLlm ?? result.text_result_for_llm;
  const resultType = result.resultType ?? result.result_type;
  return resultType !== undefined && resultType !== 'success' ? { error: output ?? resultType } : output ?? result;
}

export const copilotCliAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = record(raw);
    const sessionId = text(r.sessionId) ?? text(r.session_id);
    if (!sessionId) throw new AdapterRejectedInput('missing_session_id');
    const cwd = r.cwd ?? process.cwd();
    if (!isValidCwd(cwd)) throw new AdapterRejectedInput('invalid_cwd');
    const nativeName = text(r.toolName) ?? text(r.tool_name);
    const hasTool = nativeName !== undefined;
    const name = hasTool ? canonicalToolName(nativeName) : '';
    const source = r.source === 'new' ? 'startup' : r.source;
    return {
      sessionId, cwd,
      hookEventName: text(r.hook_event_name),
      prompt: text(r.prompt),
      reason: text(r.reason),
      transcriptPath: text(r.transcriptPath) ?? text(r.transcript_path),
      lastAssistantMessage: text(r.lastAssistantMessage) ?? text(r.last_assistant_message) ?? text(r.response),
      stopHookActive: r.stop_hook_active === true ? true : undefined,
      agentId: text(r.agentId) ?? text(r.agent_id),
      agentType: text(r.agentType) ?? text(r.agent_type),
      sessionSource: source === 'startup' || source === 'resume' || source === 'clear' || source === 'compact' ? source : undefined,
      ...(hasTool ? {
        toolName: name,
        toolInput: withFilePath(name, toolInput(r.toolArgs ?? r.tool_input)),
        toolResponse: toolResponse(r),
      } : {}),
    } satisfies NormalizedHookInput;
  },

  // Copilot reads `additionalContext` at the top level of a sessionStart hook's stdout.
  formatOutput(result) {
    const additionalContext = result.hookSpecificOutput?.additionalContext;
    return additionalContext ? { additionalContext } : '';
  },
};
