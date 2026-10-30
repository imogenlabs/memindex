import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { basename, join } from 'path';
import { createInterface } from 'readline';

export interface TranscriptPromptEvent {
  kind: 'prompt';
  timestampMs: number | null;
  uuid: string;
  text: string;
}

export interface TranscriptToolEvent {
  kind: 'tool';
  timestampMs: number | null;
  toolUseId: string;
  toolName: string;
  toolInput: unknown;
  toolResponse?: unknown;
  failed: boolean;
  error?: string;
  interrupted: boolean;
  agentId?: string;
  agentType?: string;
}

export interface TranscriptAssistantEvent {
  kind: 'assistant';
  timestampMs: number | null;
  messageId: string;
  text: string;
}

export type TranscriptEvent = TranscriptPromptEvent | TranscriptToolEvent | TranscriptAssistantEvent;

export interface ClaudeCodeSession {
  sessionId: string;
  transcriptPath: string;
  projectDir: string | null;
  events: TranscriptEvent[];
}

export interface SessionFiles {
  sessionId: string;
  transcriptPath: string;
  subagentPaths: string[];
  lastModifiedMs: number;
}

interface PendingToolUse {
  name: string;
  input: unknown;
}

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is JsonRecord => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join('\n');
}

const LOCAL_COMMAND_PREFIXES = ['<command-name>', '<command-message>', '<local-command-stdout>', '<local-command-stderr>', '<local-command-caveat>'];

// Prompts a person wrote, when the line has no origin: typed or queued in the
// terminal, or passed to `claude -p` (written as "sdk", with no origin).
const PERSON_PROMPT_SOURCES = new Set(['typed', 'queued', 'sdk']);

export function promptTextOf(line: JsonRecord): string | null {
  if (line.type !== 'user' || line.isSidechain === true || line.isMeta === true || line.isCompactSummary === true) return null;
  const message = isRecord(line.message) ? line.message : null;
  if (!message) return null;
  const content = message.content;
  if (Array.isArray(content) && content.some(block => isRecord(block) && block.type === 'tool_result')) return null;
  const origin = isRecord(line.origin) ? line.origin : null;
  if (origin) {
    if (origin.kind !== 'human') return null;
  } else if (typeof line.promptSource === 'string' && !PERSON_PROMPT_SOURCES.has(line.promptSource)) {
    return null;
  }
  const text = textOfContent(content);
  const trimmed = text.trimStart();
  if (!origin && LOCAL_COMMAND_PREFIXES.some(prefix => trimmed.startsWith(prefix))) return null;
  if (!text.trim() && !Array.isArray(content)) return null;
  return text;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return textOfContent(content);
}

async function* jsonLines(path: string): AsyncGenerator<JsonRecord> {
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const raw of lines) {
    if (!raw.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) yield parsed;
    } catch {
    }
  }
}

interface FileParseResult {
  events: TranscriptEvent[];
  firstCwd: string | null;
}

export interface ParseOptions {
  agentId?: string;
  agentType?: string;
  keepToolAt?: (timestampMs: number | null) => boolean;
}

export async function parseTranscriptFile(
  path: string,
  options: ParseOptions = {},
): Promise<FileParseResult> {
  const events: TranscriptEvent[] = [];
  const pending = new Map<string, PendingToolUse>();
  let firstCwd: string | null = null;
  const isSubagentFile = options.agentId !== undefined;

  let lineNumber = 0;
  for await (const line of jsonLines(path)) {
    lineNumber++;
    if (firstCwd === null && typeof line.cwd === 'string' && line.cwd.trim()) firstCwd = line.cwd;
    const timestampMs = parseTimestamp(line.timestamp);
    const message = isRecord(line.message) ? line.message : null;

    if (line.type === 'assistant' && message && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!isRecord(block)) continue;
        if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
          pending.set(block.id, { name: block.name, input: block.input });
        } else if (!isSubagentFile && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          events.push({
            kind: 'assistant',
            timestampMs,
            messageId: typeof message.id === 'string' ? message.id : String(line.uuid ?? ''),
            text: block.text,
          });
        }
      }
      continue;
    }

    if (line.type !== 'user' || !message) continue;

    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!isRecord(block) || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
        const call = pending.get(block.tool_use_id);
        if (!call) continue;
        pending.delete(block.tool_use_id);
        if (options.keepToolAt && !options.keepToolAt(timestampMs)) continue;
        const failed = block.is_error === true;
        const text = resultText(block.content);
        events.push({
          kind: 'tool',
          timestampMs,
          toolUseId: block.tool_use_id,
          toolName: call.name,
          toolInput: call.input,
          toolResponse: failed ? undefined : (line.toolUseResult ?? block.content),
          failed,
          error: failed ? text : undefined,
          interrupted: failed && text.includes('[Request interrupted by user'),
          agentId: options.agentId,
          agentType: options.agentType,
        });
      }
    }

    if (!isSubagentFile) {
      const text = promptTextOf(line);
      if (text !== null) {
        const uuid = typeof line.uuid === 'string' && line.uuid ? line.uuid : `${basename(path)}:${lineNumber}`;
        events.push({ kind: 'prompt', timestampMs, uuid, text });
      }
    }
  }

  return { events, firstCwd };
}

function readAgentType(metaPath: string): string | undefined {
  try {
    const meta: unknown = JSON.parse(readFileSync(metaPath, 'utf8'));
    return isRecord(meta) && typeof meta.agentType === 'string' && meta.agentType ? meta.agentType : undefined;
  } catch {
    return undefined;
  }
}

export async function readClaudeCodeSession(
  files: SessionFiles,
  keepToolAt?: (timestampMs: number | null) => boolean,
): Promise<ClaudeCodeSession> {
  const main = await parseTranscriptFile(files.transcriptPath, { keepToolAt });
  const tagged: Array<{ event: TranscriptEvent; source: number; index: number }> = main.events
    .map((event, index) => ({ event, source: 0, index }));

  for (let fileIndex = 0; fileIndex < files.subagentPaths.length; fileIndex++) {
    const subagentPath = files.subagentPaths[fileIndex];
    const agentId = basename(subagentPath, '.jsonl').replace(/^agent-/, '');
    const agentType = readAgentType(subagentPath.replace(/\.jsonl$/, '.meta.json'));
    const parsed = await parseTranscriptFile(subagentPath, { agentId, agentType, keepToolAt });
    parsed.events.forEach((event, index) => tagged.push({ event, source: fileIndex + 1, index }));
  }

  let lastTime = Number.NEGATIVE_INFINITY;
  const keyed = tagged.map(item => {
    if (item.event.timestampMs !== null) lastTime = item.event.timestampMs;
    return { ...item, sortTime: item.event.timestampMs ?? lastTime };
  });
  keyed.sort((a, b) => a.sortTime - b.sortTime || a.source - b.source || a.index - b.index);

  return {
    sessionId: files.sessionId,
    transcriptPath: files.transcriptPath,
    projectDir: main.firstCwd,
    events: keyed.map(item => item.event),
  };
}

const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

function safeMtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function listDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

export function findSessionsInProjectDir(projectDir: string): SessionFiles[] {
  const sessions: SessionFiles[] = [];
  for (const name of listDir(projectDir).sort()) {
    const match = SESSION_FILE.exec(name);
    if (!match) continue;
    const sessionId = match[1];
    const transcriptPath = join(projectDir, name);
    const subagentDir = join(projectDir, sessionId, 'subagents');
    const subagentPaths = existsSync(subagentDir)
      ? listDir(subagentDir).filter(file => file.startsWith('agent-') && file.endsWith('.jsonl')).sort().map(file => join(subagentDir, file))
      : [];
    const lastModifiedMs = Math.max(safeMtime(transcriptPath), ...subagentPaths.map(safeMtime));
    sessions.push({ sessionId, transcriptPath, subagentPaths, lastModifiedMs });
  }
  return sessions;
}

export function findClaudeCodeSessions(root: string): SessionFiles[] {
  const direct = findSessionsInProjectDir(root);
  if (direct.length > 0) return direct;
  return listDir(root)
    .sort()
    .map(name => join(root, name))
    .filter(path => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    })
    .flatMap(findSessionsInProjectDir);
}
