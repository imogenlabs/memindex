import { closeSync, existsSync, fstatSync, openSync, readSync } from 'fs';
import { logger } from '../utils/logger.js';
import { stripMemoryTags, stripSystemReminders as removeSystemReminders } from '../utils/tag-stripping.js';

export const TRANSCRIPT_TAIL_INITIAL_BYTES = 256 * 1024;

export const TRANSCRIPT_TAIL_MAX_CHUNK_BYTES = 64 * 1024 * 1024;

export const TRANSCRIPT_MODEL_SEARCH_BUDGET_BYTES = TRANSCRIPT_TAIL_MAX_CHUNK_BYTES;

export interface TranscriptTailOptions {
  includeTurnId?: boolean;
  initialBytes?: number;
  maxChunkBytes?: number;
  modelSearchBudgetBytes?: number;
}

function readFully(fd: number, buffer: Buffer, position: number): number {
  let filled = 0;
  while (filled < buffer.length) {
    const n = readSync(fd, buffer, filled, buffer.length - filled, position + filled);
    if (n === 0) break;
    filled += n;
  }
  return filled;
}

function* readTranscriptChunksBackward(
  transcriptPath: string,
  options: TranscriptTailOptions
): Generator<{ text: string; byteLength: number; isFirstChunkOfFile: boolean }> {
  const maxChunk = Math.max(1, options.maxChunkBytes ?? TRANSCRIPT_TAIL_MAX_CHUNK_BYTES);
  let chunkBytes = Math.min(maxChunk, Math.max(1, options.initialBytes ?? TRANSCRIPT_TAIL_INITIAL_BYTES));

  const fd = openSync(transcriptPath, 'r');
  try {
    let end = fstatSync(fd).size;
    let carry: Buffer[] = []; // torn line fragments, newest first
    let carryBytes = 0;
    const completeLine = (head: Buffer): Buffer => carry.length
      ? Buffer.concat([head, ...carry.reverse()], head.length + carryBytes)
      : head;

    while (end > 0) {
      const start = Math.max(0, end - chunkBytes);
      const chunk = Buffer.alloc(end - start);
      const got = readFully(fd, chunk, start);
      const data = got === chunk.length ? chunk : chunk.subarray(0, got);
      if (start === 0) {
        yield { text: completeLine(data).toString('utf-8'), byteLength: data.length, isFirstChunkOfFile: true };
        return;
      }

      const firstNewline = data.indexOf(0x0a);
      if (firstNewline === -1) {
        // The whole chunk is the middle of one line - keep carrying it, but
        // still report the bytes read so budgets advance.
        carry.push(data);
        carryBytes += data.length;
        yield { text: '', byteLength: data.length, isFirstChunkOfFile: false };
      } else {
        const text = completeLine(data.subarray(firstNewline + 1)).toString('utf-8');
        carryBytes = firstNewline;
        carry = firstNewline ? [data.subarray(0, firstNewline)] : [];
        yield { text, byteLength: data.length, isFirstChunkOfFile: false };
      }

      end = start;
      chunkBytes = Math.min(chunkBytes * 4, maxChunk);
    }

  } finally {
    closeSync(fd);
  }
}

function scanTranscriptBackward<T>(
  transcriptPath: string,
  probe: (chunkText: string, isFirstChunkOfFile: boolean, chunkBytes: number) => T | undefined,
  options: TranscriptTailOptions = {}
): T | undefined {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    logger.warn('PARSER', `Transcript path missing or file does not exist: ${transcriptPath}`);
    return undefined;
  }

  let sawContent = false;
  for (const chunk of readTranscriptChunksBackward(transcriptPath, options)) {
    if (!sawContent && chunk.text.trim()) sawContent = true;
    const hit = probe(chunk.text, chunk.isFirstChunkOfFile, chunk.byteLength);
    if (hit !== undefined) return hit;
  }

  if (!sawContent) {
    logger.warn('PARSER', `Transcript file exists but is empty: ${transcriptPath}`);
  }
  return undefined;
}

function* parseJsonlLinesBackward(content: string): Generator<any> {
  const lines = content.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const rawLine = lines[i];
    if (!rawLine) continue;
    let line: any;
    try {
      line = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (typeof line === 'object' && line !== null && !Array.isArray(line)) yield line;
  }
}

export function findLastJsonlEntryBackward<T>(
  transcriptPath: string,
  pick: (entry: any) => T | undefined,
  options: TranscriptTailOptions = {}
): T | undefined {
  return scanTranscriptBackward(
    transcriptPath,
    (chunkText) => {
      for (const entry of parseJsonlLinesBackward(chunkText)) {
        const picked = pick(entry);
        if (picked !== undefined) return picked;
      }
      return undefined;
    },
    options
  );
}

export function extractLastMessage(
  transcriptPath: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean = false,
  tailOptions?: TranscriptTailOptions
): string {
  return extractLastTurnBackward(transcriptPath, role, stripSystemReminders, false, tailOptions).text;
}

function extractLastTurnBackward(
  transcriptPath: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean,
  wantModel: boolean,
  tailOptions?: TranscriptTailOptions
): { text: string; model?: string; turnId?: string } {
  let text: string | undefined;
  let fallbackText: string | null = null;
  let model: string | undefined;
  let turnId: string | undefined;
  let sawAssistant = false;
  let bytesPastText = 0;
  const kimiStep: KimiAssistantStep = { parts: [] };
  const modelBudget = Math.max(0, tailOptions?.modelSearchBudgetBytes ?? TRANSCRIPT_MODEL_SEARCH_BUDGET_BYTES);

  const result = scanTranscriptBackward(
    transcriptPath,
    (chunkText, isFirstChunkOfFile, chunkBytes) => {
      if (tailOptions?.includeTurnId && !sawAssistant) {
        for (const entry of parseJsonlLinesBackward(chunkText)) {
          if (entry.type !== 'assistant' && entry.message?.role !== 'assistant') continue;
          sawAssistant = true;
          const identity = entry.uuid ?? entry.message?.id;
          if (typeof identity === 'string' && identity) turnId = identity;
          break;
        }
      }
      if (text !== undefined) bytesPastText += chunkBytes;
      if (wantModel && model === undefined) {
        model = extractLastAssistantModelFromJsonl(chunkText);
      }
      if (text === undefined) {
        const hit = findLastMessageInChunk(chunkText, role, stripSystemReminders, kimiStep, isFirstChunkOfFile);
        if (hit.kind === 'text') {
          text = hit.text;
        } else if (hit.kind !== 'none' && fallbackText === null) {
          fallbackText = hit.text;
        }
      }
      const modelSettled = !wantModel || model !== undefined || bytesPastText >= modelBudget;
      const done = text !== undefined && modelSettled;
      if (done || isFirstChunkOfFile) {
        return { text: text ?? fallbackText ?? '', model, turnId };
      }
      return undefined;
    },
    tailOptions
  );

  if (!result) return { text: '' };
  return wantModel ? result : { text: result.text };
}

export function extractLastAssistantTurn(
  transcriptPath: string,
  stripSystemReminders: boolean = false,
  tailOptions?: TranscriptTailOptions
): { text: string; model?: string; turnId?: string } {
  const turn = extractLastTurnBackward(transcriptPath, 'assistant', stripSystemReminders, true, tailOptions);
  return {
    text: turn.text,
    ...(turn.model === undefined ? {} : { model: turn.model }),
    ...(turn.turnId === undefined ? {} : { turnId: turn.turnId }),
  };
}

const ANTIGRAVITY_TYPE_TO_ROLE: Record<string, 'user' | 'assistant'> = {
  USER_INPUT: 'user',
  PLANNER_RESPONSE: 'assistant',
};

// Copilot CLI session events: {"type":"assistant.message","data":{"content":"..."}}
const COPILOT_TYPE_TO_ROLE: Record<string, 'user' | 'assistant'> = {
  'user.message': 'user',
  'assistant.message': 'assistant',
};

export function contentToText(msgContent: unknown): string | null {
  if (typeof msgContent === 'string') return msgContent;
  if (Array.isArray(msgContent)) {
    return msgContent
      .filter(
        (c: any): c is { text: string } =>
          !!c && typeof c === 'object' && typeof c.text === 'string' &&
          (c.type === undefined || c.type === 'text')
      )
      .map((c) => c.text)
      .join('\n');
  }
  return null;
}

function kimiWireRole(line: any): 'user' | 'assistant' | undefined {
  if (line?.type === 'context.append_message') {
    const role = line.message?.role;
    return role === 'user' || role === 'assistant' ? role : undefined;
  }
  if (
    line?.type === 'context.append_loop_event' &&
    line.event?.type === 'content.part' &&
    line.event?.part?.type === 'text'
  ) {
    return 'assistant';
  }
  return undefined;
}

function kimiWireText(line: any, role: 'user' | 'assistant'): string {
  if (line?.type === 'context.append_message') {
    return contentToText(line.message?.content) ?? '';
  }
  if (role === 'assistant' && line?.type === 'context.append_loop_event') {
    const text = line.event?.part?.text;
    return typeof text === 'string' ? text : '';
  }
  return '';
}

interface KimiAssistantStep {
  uuid?: string;
  parts: string[];
}

/** Kimi records each content block separately, but stepUuid identifies one
 * assistant message. Keep collecting across disk chunks until its step.begin.
 * Numeric turn/step counters can repeat after a session resumes.
 */
function* coalesceKimiAssistantSteps(
  content: string,
  state: KimiAssistantStep,
  isFirstChunkOfFile: boolean,
): Generator<any> {
  const completeStep = () => {
    const text = state.parts.reverse().join('');
    state.uuid = undefined;
    state.parts = [];
    return { type: 'assistant', message: { content: text } };
  };

  for (const line of parseJsonlLinesBackward(content)) {
    const event = line?.type === 'context.append_loop_event' ? line.event : undefined;
    const isTextPart = event?.type === 'content.part' && event.part?.type === 'text'
      && typeof event.part.text === 'string';
    if (state.uuid !== undefined) {
      if (isTextPart && event.stepUuid === state.uuid) {
        state.parts.push(event.part.text);
      } else if (event?.type === 'step.begin' && event.uuid === state.uuid) {
        yield completeStep();
      }
      continue;
    }
    if (isTextPart && typeof event.stepUuid === 'string') {
      state.uuid = event.stepUuid;
      state.parts.push(event.part.text);
      continue;
    }
    yield line;
  }
  if (isFirstChunkOfFile && state.uuid !== undefined) yield completeStep();
}

function synthesizeToolDescription(msgContent: any[]): string {
  const toolUses = msgContent.filter((c: any) => c?.type === 'tool_use');
  if (toolUses.length === 0) return '';
  const labels = toolUses.map((t: any) => {
    const name: string = t.name ?? 'unknown';
    const input = t.input ?? {};
    if (input.file_path) return `${name}(${input.file_path})`;
    if (input.command) return `${name}(${String(input.command).slice(0, 60)})`;
    return name;
  });
  return `[Session ended mid-task. Last tools used: ${labels.join(', ')}]`;
}

function unwrapAntigravityArg(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim() || undefined;
    } catch {
      return trimmed.slice(1, -1).trim() || undefined;
    }
  }
  return trimmed;
}

function synthesizeAntigravityToolDescription(toolCalls: unknown): string {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return '';
  const labels = toolCalls
    .filter((t: any) => t && typeof t === 'object' && typeof t.name === 'string' && t.name)
    .map((t: any) => {
      const name: string = t.name;
      const args = (t.args && typeof t.args === 'object' && !Array.isArray(t.args))
        ? t.args as Record<string, unknown>
        : {};
      const rawFilePath = unwrapAntigravityArg(args.file_path ?? args.Path ?? args.path);
      const filePath = rawFilePath ? stripMemoryTags(rawFilePath) : '';
      if (filePath) return `${name}(${filePath})`;
      const rawCommand = unwrapAntigravityArg(args.command ?? args.CommandLine);
      const command = rawCommand ? stripMemoryTags(rawCommand) : '';
      if (command) return `${name}(${command.slice(0, 60)})`;
      return name;
    });
  if (labels.length === 0) return '';
  return `[Session ended mid-task. Last tools used: ${labels.join(', ')}]`;
}

export function lastAntigravityNodeType(
  transcriptPath: string,
  tailOptions?: TranscriptTailOptions
): 'USER_INPUT' | 'PLANNER_RESPONSE' | undefined {
  return scanTranscriptBackward<'USER_INPUT' | 'PLANNER_RESPONSE'>(
    transcriptPath,
    (chunkText) => {
      for (const line of parseJsonlLinesBackward(chunkText)) {
        if (line?.type === 'USER_INPUT' || line?.type === 'PLANNER_RESPONSE') return line.type;
      }
      return undefined;
    },
    tailOptions
  );
}

export function extractLastMessageFromJsonl(
  content: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean
): string {
  return findLastMessageInJsonl(content, role, stripSystemReminders).text;
}

export interface LastMessageHit {
  kind: 'text' | 'synthesized' | 'blank' | 'none';
  text: string;
}

export function findLastMessageInJsonl(
  content: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean
): LastMessageHit {
  return findLastMessageInChunk(content, role, stripSystemReminders, { parts: [] }, true);
}

function findLastMessageInChunk(
  content: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean,
  kimiStep: KimiAssistantStep,
  isFirstChunkOfFile: boolean,
): LastMessageHit {
  let lastEmptyText: string | null = null;
  let lastEmptyKind: 'synthesized' | 'blank' = 'blank';

  const messages = role === 'assistant'
    ? coalesceKimiAssistantSteps(content, kimiStep, isFirstChunkOfFile)
    : parseJsonlLinesBackward(content);
  for (const line of messages) {
    const kimiRole = kimiWireRole(line);
    const antigravityRole = typeof line.type === 'string'
      ? ANTIGRAVITY_TYPE_TO_ROLE[line.type]
      : undefined;
    const copilotRole = typeof line.type === 'string' ? COPILOT_TYPE_TO_ROLE[line.type] : undefined;
    const lineRole = kimiRole ?? antigravityRole ?? copilotRole ?? line.type ?? line.role;
    if (lineRole !== role) continue;

    let text: string;
    let msgContent: unknown;
    if (kimiRole !== undefined) {
      text = kimiWireText(line, role);
    } else if (copilotRole !== undefined) {
      text = typeof line.data?.content === 'string' ? line.data.content : '';
    } else {
      msgContent = antigravityRole !== undefined ? line.content : line.message?.content;
      if (msgContent === undefined || msgContent === null) {
        if (antigravityRole === 'assistant' && lastEmptyText === null && Array.isArray(line.tool_calls)) {
          const toolSummary = synthesizeAntigravityToolDescription(line.tool_calls);
          if (toolSummary) {
            lastEmptyText = toolSummary;
            lastEmptyKind = 'synthesized';
          }
        }
        continue;
      }

      const extracted = contentToText(msgContent);
      if (extracted === null) continue;
      text = extracted;
    }

    if (stripSystemReminders) {
      text = removeSystemReminders(text);
      text = text.replace(/\n{3,}/g, '\n\n').trim();
    }

    if (text && text.trim()) {
      return { kind: 'text', text };
    }
    if (lastEmptyText === null) {
      lastEmptyText = text;
      if (!lastEmptyText.trim() && Array.isArray(msgContent)) {
        const toolSummary = synthesizeToolDescription(msgContent);
        if (toolSummary) {
          lastEmptyText = toolSummary;
          lastEmptyKind = 'synthesized';
        }
      }
    }
  }

  if (lastEmptyText === null) {
    return { kind: 'none', text: '' };
  }
  return { kind: lastEmptyKind, text: lastEmptyText };
}

export function extractLastAssistantModel(
  transcriptPath: string,
  tailOptions?: TranscriptTailOptions
): string | undefined {
  if (!transcriptPath || !existsSync(transcriptPath)) return undefined;
  return scanTranscriptBackward(
    transcriptPath,
    (chunkText) => extractLastAssistantModelFromJsonl(chunkText),
    tailOptions
  );
}

export function extractLastAssistantModelFromJsonl(content: string): string | undefined {
  for (const line of parseJsonlLinesBackward(content)) {
    const antigravityRole = typeof line.type === 'string'
      ? ANTIGRAVITY_TYPE_TO_ROLE[line.type]
      : undefined;
    if (antigravityRole === 'assistant') {
      if (typeof line.model === 'string' && line.model) return line.model;
      continue;
    }
    if ((line.type ?? line.role) !== 'assistant') continue;
    const model = line.message?.model;
    if (typeof model === 'string' && model) return model;
  }
  return undefined;
}
