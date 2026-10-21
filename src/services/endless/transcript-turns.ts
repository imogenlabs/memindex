import { createReadStream } from 'fs';
import { createInterface } from 'readline';
import { promptTextOf } from '../transcripts/claude-code-transcript.js';
import { isInternalProtocolPayload } from '../../utils/tag-stripping.js';

export interface TranscriptMessage {
  text: string;
  timestampMs: number | null;
}

export interface TranscriptTurn {
  prompt: TranscriptMessage | null;
  replies: TranscriptMessage[];
}

export interface TranscriptConversation {
  turns: TranscriptTurn[];
  cwd: string | null;
  startedAtMs: number | null;
  compacted: boolean;
  abandonedPrompts: string[];
}

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function assistantTexts(line: JsonRecord): string[] {
  const message = isRecord(line.message) ? line.message : null;
  if (!message || !Array.isArray(message.content)) return [];
  return message.content
    .filter((block): block is JsonRecord => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .filter(text => text.trim().length > 0);
}

interface ConversationEvent {
  uuid: string | null;
  messageId?: string | null;
  kind: 'prompt' | 'reply';
  texts: string[];
  timestampMs: number | null;
}

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

function queuedPromptText(line: JsonRecord): string | null {
  if (line.type !== 'attachment' || !isRecord(line.attachment)) return null;
  const attachment = line.attachment;
  if (attachment.type !== 'queued_command' || typeof attachment.prompt !== 'string') return null;
  if (attachment.commandMode !== undefined && attachment.commandMode !== 'prompt') return null;
  if (isRecord(attachment.origin) && attachment.origin.kind !== 'human') return null;
  const prompt = attachment.prompt;
  if (!prompt.trim() || isInternalProtocolPayload(prompt) || prompt.trimStart().startsWith('<task-notification>')) return null;
  return prompt;
}

function abandonedBranchTest(parentOf: Map<string, string | null>, lastId: string | null): (id: string) => boolean {
  const live = new Set<string>();
  for (let id = lastId; id !== null && parentOf.has(id) && !live.has(id); id = parentOf.get(id) ?? null) live.add(id);

  const abandoned = new Map<string, boolean>();
  return (start: string): boolean => {
    if (live.has(start)) return false;
    const path: string[] = [];
    const seen = new Set<string>();
    let verdict = false;
    for (let id: string | null = start; id !== null; id = parentOf.get(id) ?? null) {
      if (live.has(id)) { verdict = true; break; }
      const known = abandoned.get(id);
      if (known !== undefined) { verdict = known; break; }
      if (seen.has(id) || !parentOf.has(id)) break;
      seen.add(id);
      path.push(id);
    }
    for (const id of path) abandoned.set(id, verdict);
    return verdict;
  };
}

export async function readTranscriptConversation(transcriptPath: string): Promise<TranscriptConversation> {
  const conversation: TranscriptConversation = { turns: [], cwd: null, startedAtMs: null, compacted: false, abandonedPrompts: [] };
  const events: ConversationEvent[] = [];
  const parentOf = new Map<string, string | null>();
  const messageIdOf = new Map<string, string>();
  let lastId: string | null = null;
  const lines = createInterface({ input: createReadStream(transcriptPath, { encoding: 'utf8' }), crlfDelay: Infinity });

  for await (const raw of lines) {
    if (!raw.trim()) continue;
    let line: JsonRecord;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) continue;
      line = parsed;
    } catch {
      continue;
    }

    const timestampMs = parseTimestamp(line.timestamp);
    if (conversation.startedAtMs === null && timestampMs !== null) conversation.startedAtMs = timestampMs;
    if (conversation.cwd === null && typeof line.cwd === 'string' && line.cwd.trim()) conversation.cwd = line.cwd;

    if (line.isSidechain === true) continue;

    const uuid = stringOrNull(line.uuid);
    const queuedPrompt = queuedPromptText(line);
    if (uuid) {
      parentOf.set(uuid, stringOrNull(line.parentUuid) ?? stringOrNull(line.logicalParentUuid));
      if (line.type === 'user' || line.type === 'assistant' || queuedPrompt !== null) lastId = uuid;
    }
    if (queuedPrompt !== null) {
      events.push({ uuid, kind: 'prompt', texts: [queuedPrompt], timestampMs });
      continue;
    }

    if (line.type === 'system' && line.subtype === 'compact_boundary') {
      conversation.compacted = true;
      continue;
    }

    if (line.type === 'assistant') {
      const messageId = isRecord(line.message) ? stringOrNull(line.message.id) : null;
      if (uuid && messageId) messageIdOf.set(uuid, messageId);
      const texts = assistantTexts(line);
      if (texts.length > 0) events.push({ uuid, messageId, kind: 'reply', texts, timestampMs });
      continue;
    }

    if (line.type === 'user') {
      const text = promptTextOf(line);
      if (text !== null) events.push({ uuid, kind: 'prompt', texts: [text], timestampMs });
    }
  }

  const isAbandoned = abandonedBranchTest(parentOf, lastId);
  const liveMessageIds = new Set<string>();
  for (const [id, messageId] of messageIdOf) if (!isAbandoned(id)) liveMessageIds.add(messageId);
  for (const event of events) {
    const siblingOfLive = event.messageId ? liveMessageIds.has(event.messageId) : false;
    if (event.uuid && isAbandoned(event.uuid) && !siblingOfLive) {
      if (event.kind === 'prompt') conversation.abandonedPrompts.push(event.texts[0]);
      continue;
    }
    if (event.kind === 'prompt') {
      conversation.turns.push({ prompt: { text: event.texts[0], timestampMs: event.timestampMs }, replies: [] });
      continue;
    }
    let turn = conversation.turns[conversation.turns.length - 1];
    if (!turn) {
      turn = { prompt: null, replies: [] };
      conversation.turns.push(turn);
    }
    for (const text of event.texts) turn.replies.push({ text, timestampMs: event.timestampMs });
  }

  return conversation;
}
