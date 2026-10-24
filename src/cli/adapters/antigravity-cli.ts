import type { PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';
import { extractLastMessage } from '../../shared/transcript-parser.js';

function unwrapAgyUserInput(text: string): string {
  const match = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (match) return match[1].trim();
  return text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim();
}

let lastRawInput: Record<string, any> = {};

export const antigravityCliAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = (raw ?? {}) as any;
    lastRawInput = r;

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
    const hasErrorKey = 'error' in r;
    const isInvocationEvent = 'invocationNum' in r && !hasToolCall;

    let toolName: string | undefined = r.toolCall?.name ?? r.tool_name;
    let toolInput: unknown = r.toolCall?.args ?? r.tool_input;
    let toolResponse: unknown = r.tool_response;

    const transcriptPrompt = transcriptPath
      ? unwrapAgyUserInput(extractLastMessage(transcriptPath, 'user'))
      : '';
    const prompt: string | undefined = r.prompt ?? (transcriptPrompt || undefined);

    if (isInvocationEvent) {
      const response = transcriptPath
        ? extractLastMessage(transcriptPath, 'assistant')
        : '';
      toolName = 'AntigravityProvider';
      toolInput = { prompt: prompt ?? 'User Query' };
      toolResponse = { response: response || 'Completed' };
    }

    if (hasToolCall && !hasErrorKey && toolName && !toolResponse) {
      toolResponse = { _preExecution: true };
    }

    if (hasToolCall && hasErrorKey && toolName && !toolResponse) {
      toolResponse = typeof r.error === 'string' && r.error
        ? { error: r.error }
        : { status: 'completed' };
    }

    return {
      sessionId,
      cwd,
      prompt,
      toolName,
      toolInput,
      toolResponse,
      transcriptPath,
    };
  },

  formatOutput(result) {
    const r = result ?? {};
    const raw = lastRawInput ?? {};
    const isPreTool = Boolean(raw.toolCall) && !('error' in raw);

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

    if (isPreTool) {
      return { decision: 'allow' };
    }

    return {};
  }
};
