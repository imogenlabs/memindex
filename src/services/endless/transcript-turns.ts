/**
 * The conversation in a Claude Code transcript, without its tool traffic:
 * what the person typed and the text Claude wrote back, turn by turn.
 *
 * Read as a stream, one line at a time, so a transcript of any size (they
 * reach gigabytes) never sits in memory whole. A line that is not complete
 * JSON is skipped: Claude Code appends while the session runs, so the last
 * line can be half-written, and the next render picks it up.
 */
import { createReadStream } from 'fs';
import { createInterface } from 'readline';
import { promptTextOf } from '../transcripts/claude-code-transcript.js';
import { isInternalProtocolPayload } from '../../utils/tag-stripping.js';

export interface TranscriptMessage {
  text: string;
  timestampMs: number | null;
}

export interface TranscriptTurn {
  /** What the person sent. Null for replies written before the first message in the file. */
  prompt: TranscriptMessage | null;
  /** Claude's text blocks in this turn, in order. Tool calls and thinking are left out. */
  replies: TranscriptMessage[];
}

export interface TranscriptConversation {
  turns: TranscriptTurn[];
  /** The directory the session ran in, from the first line that names one. */
  cwd: string | null;
  startedAtMs: number | null;
  /** True once Claude Code has compacted this session at least once. */
  compacted: boolean;
  /** Messages on branches the user rewound away from, in file order. Left out of `turns`. */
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
  /** The line's id, when it has one: which branch of the conversation it is on. */
  uuid: string | null;
  /** Assistant lines: the API message they are part of (one message can span several lines). */
  messageId?: string | null;
  kind: 'prompt' | 'reply';
  texts: string[];
  timestampMs: number | null;
}

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/**
 * A prompt the person typed while Claude was busy. Claude Code records it,
 * when delivered, as an attachment line rather than a user line. Task
 * notifications travel the same way and are not the person's words.
 */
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

/**
 * Which lines are on an abandoned branch. Every line points at the one before
 * it (`parentUuid`; a compaction boundary points across with
 * `logicalParentUuid`). Walking back from the last line gives the live
 * conversation. After /rewind, or a resume from an earlier message, the file
 * still holds the branch that was left: lines whose own walk back joins the
 * live conversation without being on it. Only those are dropped. A line whose
 * links never reach the live conversation (a broken or missing link) is kept,
 * so a damaged chain can only ever keep too much, never lose the conversation.
 */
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

    // Subagent work lives in its own files; a sidechain line here is not the main conversation.
    if (line.isSidechain === true) continue;

    const uuid = stringOrNull(line.uuid);
    const queuedPrompt = queuedPromptText(line);
    if (uuid) {
      // Every line links the graph; only conversation lines can be its tip.
      // A progress or other bookkeeping line written late can point back at
      // an older message and would make the newest conversation look abandoned.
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
      // promptTextOf keeps only what a person sent: tool results, task
      // notifications, hook feedback, compaction summaries and local command
      // echoes are written as user lines too, and are left out.
      const text = promptTextOf(line);
      if (text !== null) events.push({ uuid, kind: 'prompt', texts: [text], timestampMs });
    }
  }

  const isAbandoned = abandonedBranchTest(parentOf, lastId);
  // Claude Code writes one API message's text and tool blocks as sibling
  // lines, and only one of them may sit on the parent chain. A text sibling of
  // a live message is live.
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
