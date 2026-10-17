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

export async function readTranscriptConversation(transcriptPath: string): Promise<TranscriptConversation> {
  const conversation: TranscriptConversation = { turns: [], cwd: null, startedAtMs: null, compacted: false };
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

    if (line.type === 'system' && line.subtype === 'compact_boundary') {
      conversation.compacted = true;
      continue;
    }
    // Subagent work lives in its own files; a sidechain line here is not the main conversation.
    if (line.isSidechain === true) continue;

    if (line.type === 'assistant') {
      const texts = assistantTexts(line);
      if (texts.length === 0) continue;
      let turn = conversation.turns[conversation.turns.length - 1];
      if (!turn) {
        turn = { prompt: null, replies: [] };
        conversation.turns.push(turn);
      }
      for (const text of texts) turn.replies.push({ text, timestampMs });
      continue;
    }

    if (line.type === 'user') {
      // promptTextOf keeps only what a person sent: tool results, task
      // notifications, hook feedback, compaction summaries and local command
      // echoes are written as user lines too, and are left out.
      const text = promptTextOf(line);
      if (text === null) continue;
      conversation.turns.push({ prompt: { text, timestampMs }, replies: [] });
    }
  }

  return conversation;
}
