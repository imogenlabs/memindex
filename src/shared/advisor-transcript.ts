import { closeSync, existsSync, fstatSync, openSync, readSync } from 'fs';
import { stripEditorContext, stripMemoryTags, stripSystemReminders } from '../utils/tag-stripping.js';

export const ADVISOR_SCAN_TAIL_BYTES = 2 * 1024 * 1024;

export interface TranscriptAdvisorCall {
  toolUseId: string;
  advisorModel: string | null;
  advice: string;
  occurredAtEpoch: number;
  transcriptByteOffset: number;
  lastUserMessage: string | null;
}

interface PendingCall {
  advisorModel: string | null;
  occurredAtEpoch: number;
  transcriptByteOffset: number;
  lastUserMessage: string | null;
  userTurnLine: number;
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c): c is { type: 'text'; text: string } =>
      !!c && typeof c === 'object' && (c as { type?: unknown }).type === 'text' && typeof (c as { text?: unknown }).text === 'string')
    .map(c => c.text)
    .join('\n');
}

function parseEpoch(timestamp: unknown): number | null {
  if (typeof timestamp !== 'string') return null;
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) ? ms : null;
}

export interface ExtractAdvisorCallsOptions {
  currentTurnOnly?: boolean;
  maxTailBytes?: number;
}

export function readTranscriptTail(transcriptPath: string, maxBytes: number): { text: string; startOffset: number } {
  const fd = openSync(transcriptPath, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const allocated = Buffer.alloc(size - start);
    let bytesRead = 0;
    while (bytesRead < allocated.length) {
      const count = readSync(fd, allocated, bytesRead, allocated.length - bytesRead, start + bytesRead);
      if (count === 0) break;
      bytesRead += count;
    }
    // A successful read may be short, and the file may shrink after fstat.
    // Decode only actual bytes, after completing the bounded read.
    const buffer = allocated.subarray(0, bytesRead);
    if (start === 0) {
      return { text: buffer.toString('utf-8'), startOffset: 0 };
    }
    const precedingByte = Buffer.alloc(1);
    if (readSync(fd, precedingByte, 0, 1, start - 1) === 1 && precedingByte[0] === 0x0a) {
      return { text: buffer.toString('utf-8'), startOffset: start };
    }
    const firstNewline = buffer.indexOf(0x0a);
    if (firstNewline === -1) {
      return { text: '', startOffset: size };
    }
    return {
      text: buffer.subarray(firstNewline + 1).toString('utf-8'),
      startOffset: start + firstNewline + 1,
    };
  } finally {
    closeSync(fd);
  }
}

export function extractAdvisorCalls(
  transcriptPath: string,
  options: ExtractAdvisorCallsOptions = {}
): TranscriptAdvisorCall[] {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return [];
  }
  const { text, startOffset } = readTranscriptTail(transcriptPath, options.maxTailBytes ?? ADVISOR_SCAN_TAIL_BYTES);
  if (!text.trim()) {
    return [];
  }
  return extractAdvisorCallsFromJsonl(text, options, startOffset);
}

export function extractAdvisorCallsFromJsonl(
  content: string,
  options: ExtractAdvisorCallsOptions = {},
  startOffset = 0
): TranscriptAdvisorCall[] {
  const lines = content.split('\n');

  let lastUserMessage: string | null = null;
  let lastUserLine = 0;
  const pending = new Map<string, PendingCall>();
  const completed: Array<{ call: TranscriptAdvisorCall; userTurnLine: number }> = [];

  let lineOffset = startOffset;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const offsetOfLine = lineOffset;
    lineOffset += Buffer.byteLength(rawLine, 'utf-8') + 1;
    if (!rawLine || !rawLine.trim()) continue;
    let entry: any;
    try {
      entry = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (entry?.isSidechain === true) continue;

    const entryType = entry?.type ?? entry?.message?.role;
    const msgContent = entry?.message?.content;

    if (entryType === 'user') {
      if (entry.isMeta === true) continue;
      const text = stripSystemReminders(textFromContent(msgContent))
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      const hasMedia = Array.isArray(msgContent) && msgContent.some(block =>
        block && typeof block === 'object' && (block.type === 'image' || block.type === 'document'));
      if (text || hasMedia) {
        lastUserMessage = text || null;
        lastUserLine = i + 1;
      }
      continue;
    }

    if (entryType !== 'assistant' || !Array.isArray(msgContent)) continue;

    for (const block of msgContent) {
      if (!block || typeof block !== 'object') continue;

      if (block.type === 'server_tool_use' && block.name === 'advisor' && typeof block.id === 'string') {
        pending.set(block.id, {
          advisorModel: typeof entry.advisorModel === 'string' ? entry.advisorModel : null,
          occurredAtEpoch: parseEpoch(entry.timestamp) ?? 0,
          transcriptByteOffset: offsetOfLine,
          lastUserMessage,
          userTurnLine: lastUserLine,
        });
        continue;
      }

      if (block.type === 'advisor_tool_result' && typeof block.tool_use_id === 'string') {
        const started = pending.get(block.tool_use_id);
        if (!started) continue;
        pending.delete(block.tool_use_id);

        const result = block.content;
        if (!result || typeof result !== 'object' || result.type !== 'advisor_result') {
          continue;
        }
        const advice = typeof result.text === 'string' ? result.text.trim() : '';
        if (!advice) continue;

        completed.push({
          call: {
            toolUseId: block.tool_use_id,
            advisorModel: started.advisorModel,
            advice,
            occurredAtEpoch: started.occurredAtEpoch || (parseEpoch(entry.timestamp) ?? Date.now()),
            transcriptByteOffset: started.transcriptByteOffset,
            lastUserMessage: started.lastUserMessage,
          },
          userTurnLine: started.userTurnLine,
        });
      }
    }
  }

  return completed
    .filter(c => !options.currentTurnOnly || c.userTurnLine === lastUserLine)
    .map(c => c.call);
}

/** Whether the entire originating user prompt was marked private. */
export function isPrivatePrompt(text: string): boolean {
  return text.trim() !== '' && stripMemoryTags(text).trim() === '';
}

/**
 * isPrivatePrompt for a Claude Code transcript row; undefined when the row is
 * not a prompt the user sent (a reply, a tool result, a notice, a subagent's).
 */
export function isPrivatePromptRow(row: any): boolean | undefined {
  if (row.type !== 'user' || row.isSidechain || row.isMeta || row.isCompactSummary) return undefined;
  if (row.origin && row.origin.kind !== 'human') return undefined;
  const content = row.message?.content;
  const prompt = stripSystemReminders(textFromContent(content)).trim();
  const hasMedia = Array.isArray(content) && content.some(block => block?.type === 'image' || block?.type === 'document');
  return prompt || hasMedia ? isPrivatePrompt(stripEditorContext(prompt)) : undefined;
}
