import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { basename, dirname, join } from 'path';
import type { ClaudeCodeSession, SessionFiles, TranscriptEvent } from '../claude-code-transcript.js';
import { asData, findFiles, isRecord, parseTime, textOf } from './walk.js';

export const GEMINI_CHATS_DIR = (): string => join(homedir(), '.gemini', 'tmp');

const SESSION = /^session-.*\.json$/;

export function findGeminiSessions(root: string): SessionFiles[] {
  return findFiles(root, SESSION, 3).map(file => ({
    sessionId: basename(file.path, '.json'),
    transcriptPath: file.path,
    subagentPaths: [],
    lastModifiedMs: file.mtimeMs,
  }));
}

/** Gemini CLI keeps a chat in `<project>/chats/`, and the folder the work was in in `<project>/.project_root`. */
function projectRootOf(chatPath: string): string | null {
  const marker = join(dirname(dirname(chatPath)), '.project_root');
  if (!existsSync(marker)) return null;
  try {
    return readFileSync(marker, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

function resultText(result: unknown): unknown {
  if (!Array.isArray(result)) return result ?? '';
  const parts = result.map(part => {
    if (!isRecord(part)) return part;
    const response = isRecord(part.functionResponse) ? part.functionResponse.response : undefined;
    if (isRecord(response)) return response.output ?? response.error ?? response;
    return part;
  });
  return parts.length === 1 ? parts[0] : parts;
}

export function parseGeminiChat(text: string, fallbackSessionId: string, transcriptPath: string): ClaudeCodeSession {
  const chat: unknown = JSON.parse(text);
  if (!isRecord(chat) || !Array.isArray(chat.messages)) throw new Error('this is not a Gemini CLI chat file');
  const sessionId = typeof chat.sessionId === 'string' && chat.sessionId ? chat.sessionId : fallbackSessionId;
  const events: TranscriptEvent[] = [];
  chat.messages.forEach((message: unknown, index: number) => {
    if (!isRecord(message)) return;
    const at = parseTime(message.timestamp);
    const id = typeof message.id === 'string' ? message.id : `m${index}`;
    if (message.type === 'user') {
      const body = textOf(message.content);
      if (body.trim()) events.push({ kind: 'prompt', timestampMs: at, uuid: id, text: body });
    } else if (message.type === 'gemini') {
      const body = textOf(message.content);
      if (body.trim()) events.push({ kind: 'assistant', timestampMs: at, messageId: id, text: body });
      for (const call of Array.isArray(message.toolCalls) ? message.toolCalls : []) {
        if (!isRecord(call)) continue;
        // Still waiting for approval or running: a later import picks it up whole.
        if (call.status === 'executing' || call.status === 'awaiting_approval' || call.status === 'scheduled' || call.status === 'validating' || call.status === 'pending') continue;
        const failed = call.status === 'error' || call.status === 'cancelled';
        const response = resultText(call.result);
        events.push({
          kind: 'tool', timestampMs: parseTime(call.timestamp) ?? at, toolUseId: typeof call.id === 'string' ? call.id : `${id}:${events.length}`,
          toolName: String(call.name ?? 'tool'), toolInput: asData(call.args ?? {}), toolResponse: response,
          failed, error: failed ? (typeof response === 'string' ? response : JSON.stringify(response)) : undefined, interrupted: call.status === 'cancelled',
        });
      }
    }
  });
  return { sessionId, transcriptPath, projectDir: projectRootOf(transcriptPath), events };
}

export async function readGeminiSession(files: SessionFiles): Promise<ClaudeCodeSession> {
  return parseGeminiChat(readFileSync(files.transcriptPath, 'utf8'), files.sessionId, files.transcriptPath);
}
