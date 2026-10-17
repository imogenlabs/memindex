/**
 * Claude Code transcript lines for the Endless Mode tests, shaped like the
 * real JSONL Claude Code writes. Every file goes in a temp dir the test made.
 */
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

export const SESSION_ID = '11111111-2222-4333-8444-555555555555';

let clock = Date.parse('2026-10-17T10:00:00.000Z');
const nextStamp = (): string => {
  clock += 60_000;
  return new Date(clock).toISOString();
};

export function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `memindex-endless-${prefix}-`));
}

export const userPrompt = (text: string, cwd = '/work/app') => ({
  type: 'user', uuid: `u-${clock}`, sessionId: SESSION_ID, cwd, timestamp: nextStamp(), promptSource: 'typed',
  message: { role: 'user', content: text },
});

export const assistantText = (text: string, toolUse?: { id: string; name: string; input: unknown }) => ({
  type: 'assistant', uuid: `a-${clock}`, sessionId: SESSION_ID, timestamp: nextStamp(),
  message: {
    id: `msg-${clock}`, role: 'assistant', model: 'claude-test',
    content: [
      { type: 'thinking', thinking: 'THINKING-NEVER-RENDERED' },
      { type: 'text', text },
      ...(toolUse ? [{ type: 'tool_use', ...toolUse }] : []),
    ],
  },
});

export const toolResult = (toolUseId: string, content: string) => ({
  type: 'user', uuid: `r-${clock}`, sessionId: SESSION_ID, timestamp: nextStamp(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] },
  toolUseResult: { stdout: content },
});

export const compactBoundary = () => ({
  type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', timestamp: nextStamp(),
  compactMetadata: { trigger: 'auto', preTokens: 180000 },
});

export const compactSummary = (text: string) => ({
  type: 'user', isCompactSummary: true, uuid: `c-${clock}`, timestamp: nextStamp(),
  message: { role: 'user', content: text },
});

export function writeTranscript(path: string, lines: unknown[], tornTail?: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  if (tornTail !== undefined) appendFileSync(path, tornTail);
  return path;
}

/**
 * A session compacted in the middle of a turn: the last assistant entry has
 * text and a tool call that never got its result.
 */
export function midTurnCompactedSession(): unknown[] {
  return [
    userPrompt('Refactor the parser into two modules'),
    assistantText('I will start by reading parser.ts.', { id: 'toolu_1', name: 'Read', input: { file_path: '/work/app/parser.ts' } }),
    toolResult('toolu_1', 'TOOL-OUTPUT-NEVER-RENDERED export function parse() {}'),
    assistantText('The parser has two concerns: tokenizing and building the tree. Step one is done.'),
    userPrompt('Good. Now move the tokenizer into tokenizer.ts'),
    assistantText('Moving the tokenizer now — creating tokenizer.ts with the scan loop.', {
      id: 'toolu_2', name: 'Write', input: { file_path: '/work/app/tokenizer.ts', content: 'x' },
    }),
    compactBoundary(),
    compactSummary('COMPACT-SUMMARY-NEVER-RENDERED This session is being continued from a previous conversation.'),
  ];
}
