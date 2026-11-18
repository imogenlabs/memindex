import { existsSync, readdirSync } from 'fs';
import path from 'path';
import type { HookResult, NormalizedHookInput, PlatformAdapter } from '../types.js';
import { kimiCodeHome } from '../../shared/kimi-paths.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

const KIMI_ATTACHMENT_SCHEME = 'kimi-file://';

function normalizeToolInput(toolName: string | undefined, input: unknown): unknown {
  if (toolName !== 'Read' || !input || typeof input !== 'object' || Array.isArray(input)) return input;
  const readInput = input as Record<string, unknown>;
  if (typeof readInput.file_path === 'string' && readInput.file_path.length > 0) return input;
  return typeof readInput.path === 'string' && !readInput.path.startsWith(KIMI_ATTACHMENT_SCHEME)
    ? { ...readInput, file_path: readInput.path }
    : input;
}

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9_-]+$/;

const transcriptPathCache = new Map<string, string | undefined>();

export function deriveKimiTranscriptPath(sessionId: string): string | undefined {
  const cacheKey = `${kimiCodeHome()}|${sessionId}`;
  const cached = transcriptPathCache.get(cacheKey);
  if (cached !== undefined || transcriptPathCache.has(cacheKey)) {
    return cached;
  }
  if (!SAFE_SESSION_ID_RE.test(sessionId)) {
    transcriptPathCache.set(cacheKey, undefined);
    return undefined;
  }
  const sessionsRoot = path.join(kimiCodeHome(), 'sessions');
  let workDirs: string[];
  try {
    workDirs = readdirSync(sessionsRoot);
  } catch {
    transcriptPathCache.set(cacheKey, undefined);
    return undefined;
  }
  for (const workDir of workDirs) {
    const candidate = path.join(sessionsRoot, workDir, sessionId, 'agents', 'main', 'wire.jsonl');
    if (existsSync(candidate)) {
      transcriptPathCache.set(cacheKey, candidate);
      return candidate;
    }
  }
  transcriptPathCache.set(cacheKey, undefined);
  return undefined;
}

function promptText(prompt: unknown): string | undefined {
  if (!Array.isArray(prompt)) return stringOrUndefined(prompt);
  const text = prompt
    .map((part) => {
      if (typeof part === 'string') return part;
      const candidate = part as { type?: unknown; text?: unknown } | null;
      return candidate?.type === 'text' && typeof candidate.text === 'string' ? candidate.text : '';
    })
    .filter((partText) => partText.length > 0)
    .join('\n')
    .trim();
  return text || undefined;
}

export const kimiAdapter: PlatformAdapter = {
  normalizeInput(raw): NormalizedHookInput {
    const r = (raw ?? {}) as Record<string, unknown>;
    const cwd = typeof r.cwd === 'string' ? r.cwd : process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }
    const sessionId = stringOrUndefined(r.session_id);
    if (!sessionId) {
      throw new AdapterRejectedInput('missing_session_id');
    }
    const source = r.source;
    const toolName = stringOrUndefined(r.tool_name);
    return {
      sessionId,
      cwd,
      prompt: promptText(r.prompt),
      toolName,
      toolInput: normalizeToolInput(toolName, r.tool_input),
      toolResponse: r.hook_event_name === 'PostToolUseFailure'
        ? { is_error: true, error: r.tool_response ?? r.tool_output ?? r.error }
        : r.tool_response ?? r.tool_output ?? r.error,
      toolUseId: stringOrUndefined(r.tool_call_id),
      transcriptPath: deriveKimiTranscriptPath(sessionId),
      model: stringOrUndefined(r.model),
      sessionSource: source === 'startup' || source === 'resume' ? source : undefined,
      hookEventName: stringOrUndefined(r.hook_event_name),
    };
  },

  formatOutput(result: HookResult): unknown {
    const context = result?.hookSpecificOutput?.additionalContext;
    if (typeof context === 'string' && context.length > 0) return context;
    return '';
  },
};
