import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { PlatformAdapter, NormalizedHookInput, HookResult } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9_-]+$/;

export function deriveCursorTranscriptPath(cwd: string | undefined, sessionId: string | undefined): string | undefined {
  if (!cwd || !sessionId) return undefined;
  if (!SAFE_SESSION_ID_RE.test(sessionId)) return undefined;
  const slug = cwd.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  const candidate = join(homedir(), '.cursor', 'projects', slug, 'agent-transcripts', sessionId, `${sessionId}.jsonl`);
  return existsSync(candidate) ? candidate : undefined;
}

// afterMCPExecution serializes its arguments and result as JSON strings.
// Decode the host envelope once; worker ingestion owns the storage encoding.
function decodeMcpJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); }
  catch { return value; }
}

export const cursorAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = (raw ?? {}) as any;
    const isShellCommand = !!r.command && !r.tool_name;
    const isMcpEvent = r.result_json !== undefined || r.hook_event_name === 'afterMCPExecution'
      || typeof r.mcp_server_name === 'string';
    const cwd = r.workspace_roots?.[0] || r.cwd || process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }
    const sessionId = r.conversation_id || r.generation_id || r.id;
    const failureMessage = typeof r.error_message === 'string' ? r.error_message : undefined;
    const toolResponse = isShellCommand
      ? { output: r.output }
      : (r.result_json == null ? undefined : decodeMcpJson(r.result_json))
        ?? r.tool_output ?? (failureMessage === undefined ? undefined : { is_error: true, error: failureMessage });
    return {
      sessionId,
      cwd,
      prompt: r.prompt ?? r.query ?? r.input ?? r.message,
      toolName: isShellCommand ? 'Bash' : r.tool_name,
      toolInput: isShellCommand ? { command: r.command } : isMcpEvent ? decodeMcpJson(r.tool_input) : r.tool_input,
      toolResponse,
      toolUseId: typeof r.tool_use_id === 'string' ? r.tool_use_id : (typeof r.tool_call_id === 'string' ? r.tool_call_id : undefined),
      transcriptPath: deriveCursorTranscriptPath(cwd, sessionId),
      filePath: r.file_path,
      edits: r.edits,
    };
  },
  formatOutput(result) {
    return { continue: result.continue ?? true };
  }
};
